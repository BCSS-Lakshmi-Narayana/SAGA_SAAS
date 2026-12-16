/**
 * YouTube Live chat end-to-end, against a real MongoDB.
 *
 *     npm run test:e2e        (needs mongod on 127.0.0.1:27017)
 *
 * Drives the real route handlers and the real ingest path. Nothing here is
 * asserted from a recorded query filter — a handler can build a perfectly scoped
 * filter and still read the wrong collection, and only a real database shows it.
 *
 * TWO TENANTS THROUGHOUT, with DELIBERATELY IDENTICAL DATA: same channel, same
 * stream id, same message ids, same text. The property under test is not "does a
 * read succeed" but "can tenant A ever see tenant B's chat", and a single-tenant
 * fixture cannot fail that. Both tenants live in ONE database here, separated only
 * by `tenant_id` — a stricter test than per-tenant databases, where the connection
 * would isolate them even if a filter were missing.
 *
 * Indexes are built explicitly (`syncIndexes`) rather than trusted: the unique
 * dedupe key and the noise TTL are declarations until Mongo has actually created
 * them, and asserting on a declaration proves nothing.
 *
 * The chat reader is stubbed, so no request leaves the machine.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_ytlive_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const SRC = path.join(__dirname, '..', '..', 'src');
const R = (p) => require.resolve(path.join(SRC, p));

/* ─── the chat reader, scripted: nothing reaches YouTube ─── */
const readerScript = { chunks: [], liveVideos: [] };
require.cache[R('services/youtubeLiveChatReader.js')] = {
  id: 'reader', filename: 'reader', loaded: true, children: [], paths: [],
  exports: {
    listLiveVideos: async () => readerScript.liveVideos,
    resolveLiveVideo: async () => null,
    getChatContext: async (videoId) => ({ videoId, apiKey: 'k', clientVersion: '1', continuations: ['c0'], continuation: 'c0' }),
    pickLiveContinuation: async () => ({ continuation: 'c0', primed: null }),
    fetchChunk: async () => readerScript.chunks.shift() || { messages: [], nextContinuation: 'cN', timeoutMs: 2000, ended: false },
    // The REAL normaliser: '@x', 'UC…' and a pasted URL must collapse to one
    // channel, and a stubbed identity function would hide it if they did not.
    normalizeChannelRef: require(path.join(SRC, 'services/youtubeLiveChatReader.js')).normalizeChannelRef,
  },
};

// No roster in this fixture: ingest must still work (fail soft, not closed).
require.cache[R('services/stance/tenantEngineContext.js')] = {
  id: 'tec', filename: 'tec', loaded: true, children: [], paths: [],
  exports: {
    getEngine: async () => { throw new Error('no roster in this fixture. '); },
    getEngineFor: async () => { throw new Error('no roster in this fixture. '); },
    invalidate: () => {}, stats: () => ({}), currentTenant: () => null, TTL_MS: 0,
  },
};

const A = 'tenant-alpha';
const B = 'tenant-beta';
const STREAM = 'stream-shared-id';   // the SAME id for both tenants, on purpose

const res = () => {
  const r = {
    statusCode: 200,
    body: null,
    status(c) { r.statusCode = c; return r; },
    json(b) { r.body = b; return r; },
  };
  return r;
};

/** Call a real route handler by method + path, bypassing only the auth middleware. */
const handlerFor = (router, method, routePath) => {
  const layer = router.stack.find((l) => l.route
    && l.route.path === routePath
    && l.route.methods[method.toLowerCase()]);
  assert.ok(layer, `no ${method} ${routePath} route is mounted`);
  // The last handler in a route's stack is the route's own function.
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

const call = async (handler, req) => {
  const r = res();
  await handler({ user: { id: 'u1', email: 'u@test' }, query: {}, params: {}, body: {}, ...req }, r);
  return r;
};

const msg = (id, text, at) => ({
  message_id: id,
  text,
  author_channel_id: `ch-${id}`,
  author_name: `author-${id}`,
  author_photo: null,
  is_moderator: false,
  is_member: false,
  is_owner: false,
  badges: [],
  display_parts: [],
  is_superchat: false,
  superchat_amount: null,
  published_at: at || new Date(),
});

test('YouTube Live end-to-end', async (t) => {
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });

  // Teardown is registered BEFORE the first assertion that can fail: a refusal
  // below would otherwise leave mongoose connected and `node --test` would hang
  // on the open handle. The guard is the DATABASE NAME, not its emptiness — a
  // part-way failure leaves rows behind, and an emptiness guard would then
  // refuse every later run.
  t.after(async () => {
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === SCRATCH_DB) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  assert.equal(mongoose.connection.name, SCRATCH_DB,
    'refusing to run: this suite drops its database, so it only runs against the scratch one');
  await mongoose.connection.dropDatabase();

  const { runWithTenant } = require(R('config/tenantContext.js'));
  const LiveStream = require(R('models/LiveStream.js'));
  const LiveChatMessage = require(R('models/LiveChatMessage.js'));
  const liveService = require(R('services/youtubeLiveService.js'));
  const router = require(R('routes/youtubeLiveRoutes.js'));

  // Build the indexes for real — the unique dedupe key and the TTL are only
  // declarations until Mongo has created them.
  await LiveChatMessage.syncIndexes();
  await LiveStream.syncIndexes();

  const asTenant = (id, fn) => runWithTenant({ tenant: { id }, tenantId: id, connection: mongoose.connection }, fn);

  /* ═══════════ 1. the router is actually protected ═══════════ */

  await t.test('1. auth and RBAC are mounted on the router, not per route', () => {
    // Every handler below is called directly, so nothing in this file would fail
    // if `protect` were deleted. Assert the middleware is present structurally,
    // or this whole suite would keep passing on an open API.
    const middleware = router.stack.filter((l) => !l.route);
    assert.ok(middleware.length >= 1, 'router-level middleware must exist');
    const names = middleware.map((l) => l.handle.name).join(',');
    assert.ok(/protect/.test(names), `expected 'protect' among router middleware, got: ${names}`);
  });

  await t.test('1b. there is no SSE endpoint and no token-in-query route', () => {
    // Risk R15 was closed by DELETING this, not by patching it. If a /stream
    // route ever comes back, the query-string JWT comes back with it.
    const paths = router.stack.filter((l) => l.route).map((l) => l.route.path);
    assert.ok(!paths.includes('/stream'), `SSE route must not exist; found: ${paths.join(' ')}`);
  });

  await t.test('1c. channel CRUD is exposed, as in the clone', () => {
    const routes = router.stack.filter((l) => l.route)
      .map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    assert.ok(routes.includes('post /channels'), 'a channel can be added from the tab');
    assert.ok(routes.includes('delete /channels/:id'), 'and removed');
  });

  /* ═══════════ 2. channels, per tenant ═══════════ */

  await t.test('2. the SAME channel tracked by two tenants is two separate rows', async () => {
    // A real situation — two parties watch the same news channel — and the one
    // that breaks a registry keyed on channel_ref alone, as the clone's was.
    for (const tid of [A, B]) {
      await asTenant(tid, () => liveService.createChannel({ channel: '@sharednews' }));
    }

    const rows = await LiveStream.find({}).lean();
    assert.equal(rows.length, 2, 'one row each, not one overwritten row');
    assert.deepEqual([...new Set(rows.map((r) => r.tenant_id))].sort(), [A, B]);
    assert.deepEqual([...new Set(rows.map((r) => r.channel_ref))], ['@sharednews']);
  });

  await t.test('2b. the same tenant cannot add the same channel twice', async () => {
    await assert.rejects(
      () => asTenant(A, () => liveService.createChannel({ channel: '@sharednews' })),
      /already tracked/,
      'a duplicate add must be refused, not silently create a second poller',
    );
  });

  await t.test('2c. a bare handle, an id and a URL all normalise to one channel', async () => {
    await assert.rejects(
      () => asTenant(A, () => liveService.createChannel({ channel: 'https://youtube.com/@sharednews' })),
      /already tracked/,
      'a pasted URL must resolve to the handle already tracked',
    );
  });

  /* ═══════════ 3. ingest, with identical data for both tenants ═══════════ */

  const t0 = new Date('2026-12-11T10:00:00.000Z');
  const t1 = new Date('2026-12-11T10:00:05.000Z');

  await t.test('3. both tenants ingest the SAME message ids without colliding', async () => {
    const batch = [
      msg('dup-001', 'the minister must resign', t0),      // political
      msg('dup-002', 'first', t0),                          // noise
      msg('dup-003', 'avineeti prabhutvam', t1),            // political
      msg('dup-004', 'hi anna super', t1),                  // noise
    ];

    for (const tid of [A, B]) {
      await asTenant(tid, () => liveService.persistChunk(
        { id: STREAM, video_id: 'vid00000001' }, batch, null, { id: tid },
      ));
    }

    const all = await LiveChatMessage.find({}).lean();
    assert.equal(all.length, 8, 'four messages for each of two tenants — the dedupe key is tenant-scoped');

    for (const tid of [A, B]) {
      const mine = all.filter((m) => m.tenant_id === tid);
      assert.equal(mine.length, 4, `${tid} stored all four`);
      assert.equal(mine.filter((m) => m.is_political).length, 2, `${tid}: two political`);
      assert.equal(mine.filter((m) => !m.is_political).length, 2, `${tid}: two noise, STORED not dropped`);
    }
  });

  await t.test('3b. a repeat chunk is absorbed by the unique index', async () => {
    // Chat chunks overlap on reconnect. This must be a no-op, not an error and
    // not a second copy.
    const before = await LiveChatMessage.countDocuments({ tenant_id: A });
    const out = await asTenant(A, () => liveService.persistChunk(
      { id: STREAM, video_id: 'vid00000001' },
      [msg('dup-001', 'the minister must resign', t0)],
      null, { id: A },
    ));
    const after = await LiveChatMessage.countDocuments({ tenant_id: A });
    assert.equal(after, before, 'no duplicate row');
    assert.deepEqual(out, { inserted: [], political: 0, noise: 0 }, 'and it reports nothing new');
  });

  await t.test('3c. noise carries a real TTL deadline; political rows do not', async () => {
    const noise = await LiveChatMessage.findOne({ tenant_id: A, message_id: 'dup-002' }).lean();
    const political = await LiveChatMessage.findOne({ tenant_id: A, message_id: 'dup-001' }).lean();

    assert.equal(noise.is_political, false);
    assert.ok(noise.expires_at instanceof Date, 'noise expires');
    assert.ok(noise.expires_at > new Date(), 'and not in the past');
    assert.equal(political.expires_at, null, 'signal is kept indefinitely');
  });

  await t.test('3d. the TTL index exists in Mongo, not just in the schema', async () => {
    const idx = await LiveChatMessage.collection.indexes();
    const ttl = idx.find((i) => i.key && i.key.expires_at === 1);
    assert.ok(ttl, 'expires_at index was not created');
    assert.equal(ttl.expireAfterSeconds, 0, 'expireAfterSeconds:0 means the row carries its own deadline');

    const uniq = idx.find((i) => i.unique && i.key && i.key.tenant_id === 1 && i.key.message_id === 1);
    assert.ok(uniq, 'the tenant-scoped dedupe key was not created — duplicates would pile up silently');
  });

  /* ═══════════ 4. the feed, through the real handlers ═══════════ */

  const messages = handlerFor(router, 'GET', '/messages');
  const stats = handlerFor(router, 'GET', '/stats');
  const channels = handlerFor(router, 'GET', '/channels');
  const topAuthors = handlerFor(router, 'GET', '/top-authors');

  await t.test('4. GET /messages returns only the calling tenant\'s chat', async () => {
    const rA = await call(messages, { tenantId: A, query: { stream_id: STREAM } });
    assert.equal(rA.statusCode, 200);
    assert.equal(rA.body.messages.length, 4);
    assert.ok(
      rA.body.messages.every((m) => m.tenant_id === A),
      'a single row from the other tenant here is a cross-tenant leak',
    );
  });

  await t.test('4b. with no tenant resolved it returns NOTHING, not everything', async () => {
    // political-state's withTenant fails CLOSED (a sentinel tenant id that cannot
    // match). The police saga returns an unscoped filter instead, so parity must
    // never be assumed — this pins the behaviour.
    const r = await call(messages, { query: { stream_id: STREAM } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.messages.length, 0, 'a wiring bug must leak nothing, not every tenant');
  });

  await t.test('4c. ?political=true hides the noise that IS stored', async () => {
    const all = await call(messages, { tenantId: A, query: { stream_id: STREAM } });
    const pol = await call(messages, { tenantId: A, query: { stream_id: STREAM, political: 'true' } });

    assert.equal(all.body.messages.length, 4, 'everything is retrievable');
    assert.equal(pol.body.messages.length, 2, 'the filter hides half of it');
    assert.ok(pol.body.messages.every((m) => m.is_political));
    // The point of storing noise: the hidden rows still exist and can be shown.
    assert.ok(all.body.messages.some((m) => !m.is_political), 'the noise was not destroyed at ingest');
  });

  await t.test('4d. the ?after cursor returns only newer rows, and never paginates past them', async () => {
    const first = await call(messages, { tenantId: A, query: { stream_id: STREAM } });
    const cursor = first.body.cursor;
    assert.ok(cursor, 'a cursor is returned for the client to poll with');

    // Nothing newer yet.
    const empty = await call(messages, { tenantId: A, query: { stream_id: STREAM, after: cursor } });
    assert.equal(empty.body.messages.length, 0);
    assert.equal(empty.body.pagination, null, 'a cursor poll must not report page counts it did not compute');

    // One new message arrives.
    await asTenant(A, () => liveService.persistChunk(
      { id: STREAM, video_id: 'vid00000001' },
      [msg('new-001', 'sarkar is corrupt', new Date())],
      null, { id: A },
    ));

    const delta = await call(messages, { tenantId: A, query: { stream_id: STREAM, after: cursor } });
    assert.equal(delta.body.messages.length, 1, 'only the new row comes back');
    assert.equal(delta.body.messages[0].message_id, 'new-001');
  });

  await t.test('4e. a bad cursor is rejected, not silently ignored', async () => {
    const r = await call(messages, { tenantId: A, query: { stream_id: STREAM, after: 'not-a-date' } });
    assert.equal(r.statusCode, 400, 'silently dropping the cursor would replay the whole feed every poll');
  });

  await t.test('4f. a regex in the search box is treated as text', async () => {
    // An operator pasting a chat message containing regex characters must not
    // error or trigger a pathological scan.
    const r = await call(messages, { tenantId: A, query: { stream_id: STREAM, search: 'resign((((' } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.messages.length, 0, 'the literal string matches nothing, and nothing throws');

    const hit = await call(messages, { tenantId: A, query: { stream_id: STREAM, search: 'resign' } });
    assert.ok(hit.body.messages.length >= 1, 'a plain search still works');
  });

  /* ═══════════ 5. stats ═══════════ */

  await t.test('5. /stats counts only the calling tenant, and reports what is hidden', async () => {
    const rA = await call(stats, { tenantId: A, query: { stream_id: STREAM } });
    assert.equal(rA.body.total, 5, 'alpha: four original plus one new');
    assert.equal(rA.body.political, 3);
    assert.equal(rA.body.hidden, 2, 'hidden is a real count because noise is stored');
    assert.equal(rA.body.hidden, rA.body.total - rA.body.political, 'hidden must reconcile');

    const rB = await call(stats, { tenantId: B, query: { stream_id: STREAM } });
    assert.equal(rB.body.total, 4, 'beta never saw alpha\'s extra message');
  });

  await t.test('5b. /top-authors ranks political messages only, per tenant', async () => {
    const r = await call(topAuthors, { tenantId: A, query: { stream_id: STREAM } });
    assert.equal(r.statusCode, 200);
    const total = r.body.authors.reduce((n, a) => n + a.messages, 0);
    assert.equal(total, 3, 'ranking noise would make the leaderboard meaningless');
  });

  /* ═══════════ 6. channels endpoint ═══════════ */

  await t.test('6. /channels is tenant-scoped and reports runtime state', async () => {
    const rA = await call(channels, { tenantId: A });
    assert.equal(rA.statusCode, 200);
    assert.equal(rA.body.channels.length, 1);
    assert.equal(rA.body.channels[0].tenant_id, A);
    assert.equal(rA.body.runtime.llm_enabled, false, 'the LLM path is off by default');
  });

  await t.test('6b. PATCH validates before writing', async () => {
    const patch = handlerFor(router, 'PATCH', '/channels/:id');
    const row = await LiveStream.findOne({ tenant_id: A }).lean();

    const bad = await call(patch, { tenantId: A, params: { id: row.id }, body: { alignment: 'friendly' } });
    assert.equal(bad.statusCode, 400, 'an unknown alignment must be refused, not stored');

    const ok = await call(patch, { tenantId: A, params: { id: row.id }, body: { alignment: 'opposition' } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.alignment, 'opposition');
  });

  await t.test('6c. one tenant cannot patch another\'s channel', async () => {
    const patch = handlerFor(router, 'PATCH', '/channels/:id');
    const bRow = await LiveStream.findOne({ tenant_id: B }).lean();

    const r = await call(patch, { tenantId: A, params: { id: bRow.id }, body: { is_active: false } });
    assert.equal(r.statusCode, 404, 'beta\'s channel must not be reachable as alpha');

    const after = await LiveStream.findOne({ tenant_id: B, id: bRow.id }).lean();
    assert.equal(after.is_active, true, 'and it must be unchanged');
  });

  /* ═══════════ 7. settings ═══════════ */

  await t.test('7. settings are created per tenant on first read', async () => {
    const get = handlerFor(router, 'GET', '/settings');
    const put = handlerFor(router, 'PUT', '/settings');

    const rA = await call(get, { tenantId: A });
    assert.equal(rA.body.tenant_id, A);
    assert.equal(rA.body.watch_interval_sec, 180);
    assert.equal(rA.body.hide_noise_by_default, true, 'noise is hidden by default');

    const bad = await call(put, { tenantId: A, body: { watch_interval_sec: 5 } });
    assert.equal(bad.statusCode, 400, 'a 5-second watch interval would hammer YouTube');

    const ok = await call(put, { tenantId: A, body: { watch_interval_sec: 600 } });
    assert.equal(ok.body.watch_interval_sec, 600);

    const rB = await call(get, { tenantId: B });
    assert.equal(rB.body.watch_interval_sec, 180, 'beta keeps its own interval');
  });

  /* ═══════════ 8. the watcher pass, end to end ═══════════ */

  await t.test('8. a watcher pass starts a poller and ingests, scoped to the tenant', async () => {
    readerScript.liveVideos = [
      { videoId: 'vidLIVE0001', title: 'Rally live', viewers: 5000, thumbnail: null },
    ];
    readerScript.chunks = [{
      messages: [msg('watch-001', 'the minister announced jobs', new Date())],
      nextContinuation: 'c1', timeoutMs: 2000, ended: false,
    }];

    const results = await asTenant(A, () => liveService.watchTenant());
    assert.equal(results.length, 1);
    assert.equal(results[0].status, 'live');
    assert.equal(results[0].video_id, 'vidLIVE0001');

    const row = await LiveStream.findOne({ tenant_id: A }).lean();
    assert.equal(row.status, 'live');
    assert.equal(row.video_id, 'vidLIVE0001');
    assert.equal(row.available_streams.length, 1);

    liveService.stopAllPollers();

    // Nothing was written for beta by alpha's pass.
    const bCount = await LiveChatMessage.countDocuments({ tenant_id: B });
    assert.equal(bCount, 4, 'alpha\'s watcher pass must not touch beta\'s data');
  });

  await t.test('8b. a channel that is no longer live is retired, not errored', async () => {
    readerScript.liveVideos = [];
    const results = await asTenant(A, () => liveService.watchTenant());
    assert.equal(results[0].status, 'idle');

    const row = await LiveStream.findOne({ tenant_id: A }).lean();
    assert.equal(row.status, 'ended', 'a finished broadcast is "ended", never "error"');
    assert.equal(row.continuation, null, 'and the cursor is cleared');
    liveService.stopAllPollers();
  });

  await t.test('8c. a consent/bot-check page is surfaced as an error, not as "not live"', async () => {
    // These look identical from the outside — an empty result — but one is fixed
    // by waiting and the other never is. Collapsing them would quietly retire a
    // healthy channel.
    const reader = require(R('services/youtubeLiveChatReader.js'));
    const original = reader.listLiveVideos;
    reader.listLiveVideos = async () => { throw Object.assign(new Error('consent page'), { code: 'CHALLENGED' }); };
    try {
      const results = await asTenant(A, () => liveService.watchTenant());
      assert.equal(results[0].status, 'error');
      assert.equal(results[0].reason, 'CHALLENGED');

      const row = await LiveStream.findOne({ tenant_id: A }).lean();
      assert.match(row.last_error, /CHALLENGED/, 'the operator must be able to see the real cause');
    } finally {
      reader.listLiveVideos = original;
      liveService.stopAllPollers();
    }
  });
});
