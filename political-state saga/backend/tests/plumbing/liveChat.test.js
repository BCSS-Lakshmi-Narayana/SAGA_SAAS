/**
 * YouTube Live chat — relevance gate, tenant isolation, and the poller contract.
 *
 * Three sections carry more weight than the rest:
 *
 *   · SECTION C — THE POLLER RE-ENTERS ITS TENANT CONTEXT. A poller is a
 *     `setTimeout` loop, and a timer callback has no AsyncLocalStorage store: it
 *     fires outside the context that created it. Under per-tenant databases
 *     `tenantModel` throws in exactly that situation — which is how the boot-time
 *     cache warm-up failed. These tests drive the real timer with mock clocks and
 *     assert the tenant id visible to the model layer on each tick.
 *
 *   · SECTION D — PER-TENANT POLLER REGISTRY. The clone keyed pollers by
 *     `stream_id` alone. Two tenants watching the same channel collide there, and
 *     one tenant's stop() deregisters the other's live poller — which then runs
 *     invisibly while the watcher starts a second one for it.
 *
 *   · SECTION A — the two-signal rule. Every soft signal must need a second,
 *     INDEPENDENT one. A gate that fires on a topic word alone is the difference
 *     between a feed and a spam column, and the failure is silent.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

const { runWithTenant, getTenantId } = require('../../src/config/tenantContext');

/* ───────────────────────── fakes, installed before the service loads ───────── */

/** Calls recorded as `{ op, tenantSeen, filter, docs }` so a test can assert scope. */
const calls = [];

const recorder = (name) => {
  const rec = (op) => (...args) => {
    calls.push({ model: name, op, tenantSeen: getTenantId() || null, args });
    return undefined;
  };
  return rec;
};

/**
 * A model stub that records the tenant in scope at call time. Deliberately NOT a
 * mongoose mock — what these tests check is WHOSE tenant id reached the query
 * layer, which is a property of the caller, not of mongoose.
 */
const fakeModel = (name, behaviour = {}) => {
  const log = (op, args, ret) => {
    calls.push({ model: name, op, tenantSeen: getTenantId() || null, args });
    return ret;
  };
  const chain = (rows) => {
    const q = {
      sort: () => q, limit: () => q, skip: () => q,
      lean: async () => rows, then: undefined,
    };
    return q;
  };
  return {
    find: (filter) => log('find', [filter], chain(behaviour.find ? behaviour.find(filter) : [])),
    findOne: async (filter) => log('findOne', [filter], behaviour.findOne ? behaviour.findOne(filter) : null),
    updateOne: async (filter, update) => log('updateOne', [filter, update], { acknowledged: true }),
    insertMany: async (docs) => log('insertMany', [docs], behaviour.insertMany ? behaviour.insertMany(docs) : docs),
    create: async (doc) => log('create', [doc], doc),
    findOneAndUpdate: async (filter, update) => log('findOneAndUpdate', [filter, update], behaviour.findOneAndUpdate ? behaviour.findOneAndUpdate(filter, update) : null),
    countDocuments: async (filter) => log('countDocuments', [filter], 0),
    aggregate: async (p) => log('aggregate', [p], []),
    _recorder: recorder(name),
  };
};

/** Replace a module in the require cache before the subject loads it. */
const inject = (relPath, exports) => {
  const resolved = require.resolve(relPath);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
  return resolved;
};

/* The chat reader: scripted, so no test ever reaches the network. */
const readerState = {
  chunks: [],            // queued fetchChunk results
  fetchTenants: [],      // tenant id visible on each fetchChunk call
  liveVideos: [],
};

const fakeReader = {
  listLiveVideos: async () => readerState.liveVideos,
  resolveLiveVideo: async () => null,
  getChatContext: async (videoId) => ({ videoId, apiKey: 'k', clientVersion: '1', continuations: ['c0'], continuation: 'c0' }),
  pickLiveContinuation: async () => ({ continuation: 'c0', primed: null }),
  fetchChunk: async () => {
    // THE ASSERTION THIS FAKE EXISTS FOR: what tenant is in scope when the
    // timer-driven tick reaches the outside world?
    readerState.fetchTenants.push(getTenantId() || null);
    return readerState.chunks.shift() || { messages: [], nextContinuation: 'cN', timeoutMs: 2000, ended: false };
  },
  normalizeChannelRef: (r) => r,
};

const LiveStreamStub = fakeModel('LiveStream', {
  findOne: (filter) => ({ id: filter.id || 's1', video_id: 'vid00000001', tenant_id: filter.tenant_id }),
});
const LiveChatMessageStub = fakeModel('LiveChatMessage');
const SettingsStub = fakeModel('YouTubeLiveSettings');
const SourceStub = fakeModel('Source');

inject('../../src/services/youtubeLiveChatReader', fakeReader);
inject('../../src/models/LiveStream', LiveStreamStub);
inject('../../src/models/LiveChatMessage', LiveChatMessageStub);
inject('../../src/models/YouTubeLiveSettings', SettingsStub);
inject('../../src/models/Source', SourceStub);
// Never schedule anything real from a unit test.
inject('../../src/services/pipeline/tenantScheduler', {
  scheduleTenantPipeline: () => ({ name: 'ytlive', stop: () => {}, triggerNow: async () => {} }),
  getActiveTenants: async () => [],
});
inject('../../src/config/tenantConnections', {
  forTenant: (t) => ({ db: { name: `saga_tenant_${t.id}` } }),
  forDbName: () => ({}), dbNameFor: (t) => `saga_tenant_${t}`, isPerTenant: () => false,
  sanitize: (s) => s, stats: () => ({}), MODE: 'single',
});
// No roster in a unit test — the service must fail SOFT to an alias-list context.
inject('../../src/services/stance/tenantEngineContext', {
  getEngine: async () => { throw new Error('no roster in this test. '); },
  getEngineFor: async () => { throw new Error('no roster in this test. '); },
  invalidate: () => {}, stats: () => ({}), currentTenant: () => null, TTL_MS: 0,
});

const lexicon = require('../../src/services/liveChat/lexicon');
const liveService = require('../../src/services/youtubeLiveService');

const asTenant = (id, fn) => runWithTenant(
  { tenant: { id }, tenantId: id, connection: { db: { name: `saga_tenant_${id}` } } },
  fn,
);

/** Let queued promise callbacks run between mock-timer ticks. */
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/* ═══════════════════════ A. the relevance gate (noise filter) ═══════════════ */

test('A. the two-signal rule', async (t) => {
  const check = (text, ctx = {}) => lexicon.analyzeFast(text, ctx).is_political;
  const ENTITY = { mentioned_entities: [{ key: 'leader-a' }] };
  const CIVIC = { has_civic_signal: true };

  await t.test('A1 ordinary chat is noise', () => {
    for (const s of ['first', 'hi anna', 'super anna', '❤️❤️❤️', 'good morning', 'nice song']) {
      assert.equal(check(s), false, `"${s}" must not be political`);
    }
  });

  await t.test('A2 governance vocabulary is political with no named entity', () => {
    // The whole point of the context tier: "what is the government even doing"
    // carries no name at all and is unambiguously political.
    assert.equal(check('prabhutvam em chestundi'), true, 'romanised Telugu');
    assert.equal(check('ప్రభుత్వం ఏమి చేస్తుంది'), true, 'Telugu script');
    assert.equal(check('the minister should resign'), true, 'English');
    assert.equal(check('सरकार कुछ नहीं कर रही'), true, 'Hindi');
  });

  await t.test('A3 a topic word ALONE is not enough', () => {
    // This is the regression that matters most: a bare topic word passing on its
    // own turns the feed into a spam column, and nothing about the output looks
    // wrong when it happens.
    assert.equal(check('this shop increased the price'), false, 'price, no second signal');
    assert.equal(check('i need a job'), false, 'job, no second signal');
    assert.equal(check('my trip budget is high'), false, 'budget needs a named entity');
  });

  await t.test('A4 a topic word plus an INDEPENDENT second signal passes', () => {
    assert.equal(check('why no job notification'), true, 'topic + question');
    assert.equal(check('government announced jobs'), true, 'topic + action');
    assert.equal(check('job scam'), true, 'topic + criticism');
  });

  await t.test('A5 civic signal needs confirming, and the confirmation must be independent', () => {
    // A civic noun can ALSO be a topic word, so has_civic_signal must not be
    // allowed to confirm a topic hit that the same word produced.
    assert.equal(check('pension ivvaledu', CIVIC), true, 'civic + non-delivery marker');
    assert.equal(check('water problem', CIVIC), true, 'civic + criticism');
    assert.equal(check('eppudu వస్తుంది', CIVIC), true, 'civic + question');
  });

  await t.test('A6 "cm" is Chief Minister, except after a number', () => {
    assert.equal(check('cm should answer'), true, 'the office');
    assert.equal(check('30 cm rain yesterday'), false, 'centimetres');
    assert.equal(check('rainfall was 2.5 cm'), false, 'decimal centimetres');
  });

  await t.test('A7 a named entity is necessary but never sufficient', () => {
    assert.equal(check('leader-a', ENTITY), false, 'bare mention is fan noise');
    assert.equal(check('leader-a avineeti chesadu', ENTITY), true, 'entity + criticism');
    assert.equal(check('jai leader-a zindabad', ENTITY), true, 'entity + slogan');
    assert.equal(check('leader-a reservation policy', ENTITY), true, 'entity + qualified topic');
  });

  await t.test('A8 both camps in one message is a comparison', () => {
    assert.equal(
      check('compare them', { ...ENTITY, has_ally_mention: true, has_opposition_mention: true }),
      true,
      'ally + opposition named together is inherently political',
    );
  });

  await t.test('A9 reads has_target_mention, NOT the clone\'s has_bsk_mention', () => {
    // The clone hardcoded its own party as `has_bsk_mention`. If the port had kept
    // that field name it would read undefined forever here and silently lose the
    // ally/opposition comparison branch for every tenant.
    const viaTarget = check('compare', { ...ENTITY, has_target_mention: true, has_opposition_mention: true });
    const viaClone = check('compare', { ...ENTITY, has_bsk_mention: true, has_opposition_mention: true });
    assert.equal(viaTarget, true, 'has_target_mention is the field this saga produces');
    assert.equal(viaClone, false, 'the clone\'s field name must not be what we depend on');
  });

  await t.test('A10 empty and whitespace text is never political', () => {
    for (const s of ['', '   ', null, undefined]) assert.equal(check(s), false);
  });
});

/* ═══════════════════════ B. sentiment is tone, not stance ═══════════════════ */

test('B. lexicon sentiment', async (t) => {
  await t.test('B1 direction follows the net of positive and negative hits', () => {
    assert.equal(lexicon.lexiconSentiment('corruption and fraud').sentiment, 'negative');
    assert.equal(lexicon.lexiconSentiment('excellent development').sentiment, 'positive');
    assert.equal(lexicon.lexiconSentiment('the sky is blue').sentiment, 'neutral');
  });

  await t.test('B2 a mixed message is neutral, not whichever term came first', () => {
    const r = lexicon.lexiconSentiment('good scheme but corruption');
    assert.equal(r.sentiment, 'neutral');
    assert.equal(r.score, 0);
  });

  await t.test('B3 score is bounded and scaled by total hits', () => {
    const one = lexicon.lexiconSentiment('corrupt');
    const many = lexicon.lexiconSentiment('corrupt fraud scam liar thief');
    assert.ok(one.score >= -1 && one.score <= 1, 'bounded');
    assert.equal(many.score, -1, 'all-negative saturates at -1');
  });

  await t.test('B4 Telugu, Hindi and romanised forms all score', () => {
    assert.equal(lexicon.lexiconSentiment('అవినీతి').sentiment, 'negative', 'Telugu script');
    assert.equal(lexicon.lexiconSentiment('avineeti').sentiment, 'negative', 'romanised Telugu');
    assert.equal(lexicon.lexiconSentiment('भ्रष्टाचार').sentiment, 'negative', 'Hindi');
    assert.equal(lexicon.lexiconSentiment('ధన్యవాదాలు').sentiment, 'positive', 'Telugu positive');
  });

  await t.test('B5 analyzeFast never reports stance — that is the LLM\'s field', () => {
    // THE ONE RULE: stored sentiment is client-relative, and this layer cannot
    // compute that. It must not emit a stance it did not derive.
    const out = lexicon.analyzeFast('leader-a is corrupt', { mentioned_entities: [{ key: 'leader-a' }] });
    assert.equal(out.analysis_provider, 'lexicon');
    assert.equal(out.stance, undefined, 'lexicon output carries no stance key at all');
  });

  await t.test('B6 relevance score is 0 for anything the gate rejected', () => {
    assert.equal(lexicon.analyzeFast('first', {}).political_relevance, 0);
    assert.ok(lexicon.analyzeFast('the minister resigned', {}).political_relevance > 0);
  });
});

/* ═══════════════════════ C. the poller re-enters its tenant context ════════ */

test('C. a timer-driven poll runs inside the right tenant', async (t) => {
  t.beforeEach(() => {
    calls.length = 0;
    readerState.chunks.length = 0;
    readerState.fetchTenants.length = 0;
    liveService.stopAllPollers();
  });
  t.afterEach(() => {
    liveService.stopAllPollers();
    mock.timers.reset();
  });

  await t.test('C1 the tick sees the tenant that started the poller', async () => {
    // This is the CacheWarmup failure class. A setTimeout callback inherits no
    // AsyncLocalStorage store, so without an explicit runWithTenant on every tick
    // the model layer would see no tenant at all and tenantModel would throw.
    mock.timers.enable({ apis: ['setTimeout'] });

    await asTenant('tenant-alpha', () => liveService.startPoller({ id: 's1', video_id: 'vid00000001' }));
    assert.deepEqual(readerState.fetchTenants, [], 'nothing fetched before the first tick');

    mock.timers.tick(2500);
    await flush(12);

    assert.ok(readerState.fetchTenants.length >= 1, 'the timer fired a poll');
    assert.equal(
      readerState.fetchTenants[0], 'tenant-alpha',
      'the poll must run inside the tenant that started it, not outside any context',
    );
    assert.ok(
      !readerState.fetchTenants.includes(null),
      'no tick may run with an empty tenant context',
    );
  });

  await t.test('C2 every DB write from a tick is tenant-scoped', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    readerState.chunks.push({
      messages: [{
        message_id: 'm1', text: 'the minister should resign', author_name: 'A',
        published_at: new Date(), is_superchat: false, superchat_amount: null,
        is_moderator: false, is_member: false, is_owner: false, display_parts: [],
      }],
      nextContinuation: 'c1', timeoutMs: 2000, ended: false,
    });

    await asTenant('tenant-beta', () => liveService.startPoller({ id: 's9', video_id: 'vid00000009' }));
    mock.timers.tick(2500);
    await flush(14);

    const writes = calls.filter((c) => ['insertMany', 'updateOne'].includes(c.op));
    assert.ok(writes.length > 0, 'the tick wrote something');
    for (const w of writes) {
      assert.equal(w.tenantSeen, 'tenant-beta', `${w.model}.${w.op} ran outside the tenant context`);
    }

    const insert = calls.find((c) => c.op === 'insertMany');
    assert.ok(insert, 'messages were inserted');
    for (const doc of insert.args[0]) {
      assert.equal(doc.tenant_id, 'tenant-beta', 'every stored message carries its tenant');
    }
  });

  await t.test('C3 a tenant with no roster still ingests (fails soft, not closed)', async () => {
    // tenantEngineContext is stubbed to throw here. A half-configured tenant must
    // still get lexicon analysis — failing closed would silently stop ingesting
    // chat and look identical to "nobody is chatting".
    mock.timers.enable({ apis: ['setTimeout'] });
    readerState.chunks.push({
      messages: [{
        message_id: 'm2', text: 'sarkar is corrupt', author_name: 'B',
        published_at: new Date(), display_parts: [],
      }],
      nextContinuation: 'c2', timeoutMs: 2000, ended: false,
    });

    await asTenant('tenant-noroster', () => liveService.startPoller({ id: 's2', video_id: 'vid00000002' }));
    mock.timers.tick(2500);
    await flush(14);

    const insert = calls.find((c) => c.op === 'insertMany');
    assert.ok(insert, 'ingestion continued without a roster');
    assert.equal(insert.args[0][0].is_political, true, 'governance vocabulary still resolves');
  });
});

/* ═══════════════════════ D. per-tenant poller registry ═════════════════════ */

test('D. two tenants watching the same channel do not collide', async (t) => {
  t.beforeEach(() => { liveService.stopAllPollers(); readerState.fetchTenants.length = 0; });
  t.afterEach(() => { liveService.stopAllPollers(); mock.timers.reset(); });

  await t.test('D1 the registry key includes the tenant', () => {
    assert.notEqual(
      liveService.pollerKey('tenant-alpha', 's1'),
      liveService.pollerKey('tenant-beta', 's1'),
      'a stream_id-only key lets one tenant evict another',
    );
  });

  await t.test('D2 one tenant\'s stop() leaves the other\'s poller running', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });

    await asTenant('tenant-alpha', () => liveService.startPoller({ id: 's1', video_id: 'vid00000001' }));
    await asTenant('tenant-beta', () => liveService.startPoller({ id: 's1', video_id: 'vid00000001' }));

    assert.equal(liveService.pollers.size, 2, 'the same stream id for two tenants is two pollers');

    const stopped = liveService.stopPoller('tenant-alpha', 's1');
    assert.equal(stopped, true, 'alpha had a poller to stop');
    assert.equal(liveService.pollers.size, 1, 'beta\'s poller survived');
    assert.ok(
      liveService.pollers.has(liveService.pollerKey('tenant-beta', 's1')),
      'the surviving poller is beta\'s — a live poller must never be silently orphaned',
    );
  });

  await t.test('D3 starting twice for the same tenant is idempotent', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    await asTenant('tenant-alpha', () => liveService.startPoller({ id: 's3', video_id: 'vid00000003' }));
    await asTenant('tenant-alpha', () => liveService.startPoller({ id: 's3', video_id: 'vid00000003' }));
    assert.equal(liveService.pollers.size, 1, 'the watcher must not be able to double-start a stream');
  });

  await t.test('D4 stopping an unknown poller is a no-op, not a throw', () => {
    assert.equal(liveService.stopPoller('tenant-ghost', 'nope'), false);
  });

  await t.test('D5 runtime stats are per tenant', async () => {
    const a = liveService.getRuntimeStats('tenant-alpha');
    const b = liveService.getRuntimeStats('tenant-beta');
    assert.notEqual(a, b, 'two tenants must not share one counter object');
    assert.equal(typeof a.polls, 'number');
    assert.equal(a.llm_enabled, false, 'the LLM path is off unless explicitly enabled');
  });
});

/* ═══════════════════════ E. noise is stored, not discarded ═════════════════ */

test('E. the noise filter hides without destroying', async (t) => {
  t.beforeEach(() => { calls.length = 0; });

  await t.test('E1 a non-political message is still written', async () => {
    await asTenant('tenant-alpha', () => liveService.persistChunk(
      { id: 's1', video_id: 'v1' },
      [{ message_id: 'n1', text: 'first', author_name: 'A', published_at: new Date(), display_parts: [] }],
      null,
      null,
    ));

    const insert = calls.find((c) => c.op === 'insertMany');
    assert.ok(insert, 'noise reaches the database — the clone dropped it here');
    assert.equal(insert.args[0][0].is_political, false, 'and is flagged, not filtered out');
  });

  await t.test('E2 noise carries an expiry; political rows do not', async () => {
    await asTenant('tenant-alpha', () => liveService.persistChunk(
      { id: 's1', video_id: 'v1' },
      [
        { message_id: 'n2', text: 'hi anna', author_name: 'A', published_at: new Date(), display_parts: [] },
        { message_id: 'p2', text: 'the minister must resign', author_name: 'B', published_at: new Date(), display_parts: [] },
      ],
      null,
      null,
    ));

    const docs = calls.find((c) => c.op === 'insertMany').args[0];
    const noise = docs.find((d) => d.message_id === 'n2');
    const political = docs.find((d) => d.message_id === 'p2');

    assert.equal(political.is_political, true);
    assert.equal(political.expires_at, null, 'signal is kept indefinitely');
    assert.equal(noise.is_political, false);
    assert.ok(noise.expires_at instanceof Date, 'noise ages out so storage stays bounded');
    assert.ok(noise.expires_at > new Date(), 'and the deadline is in the future');
  });

  await t.test('E3 with the LLM off, a political row is already complete', async () => {
    assert.equal(liveService.llmEnabled(), false, 'default must be off');
    await asTenant('tenant-alpha', () => liveService.persistChunk(
      { id: 's1', video_id: 'v1' },
      [{ message_id: 'p3', text: 'the minister must resign', author_name: 'B', published_at: new Date(), display_parts: [] }],
      null, null,
    ));
    const doc = calls.find((c) => c.op === 'insertMany').args[0][0];
    assert.equal(doc.analysis_status, 'complete', 'nothing is left pending on a queue that is not running');
    assert.equal(doc.analysis_queued_at, null);
  });

  await t.test('E4 LLM-only fields stay null under the lexicon path', async () => {
    // RULE 2: a missing value is not good news. These must be null so the UI
    // renders '—' rather than a confident-looking default.
    await asTenant('tenant-alpha', () => liveService.persistChunk(
      { id: 's1', video_id: 'v1' },
      [{ message_id: 'p4', text: 'the minister must resign', author_name: 'B', published_at: new Date(), display_parts: [] }],
      null, null,
    ));
    const doc = calls.find((c) => c.op === 'insertMany').args[0][0];
    for (const f of ['stance', 'tone', 'target_entity', 'risk_level']) {
      assert.ok(doc[f] === undefined || doc[f] === null, `${f} must not be invented by the lexicon`);
    }
  });

  await t.test('E5 an empty chunk writes nothing at all', async () => {
    const r = await asTenant('tenant-alpha', () => liveService.persistChunk({ id: 's1' }, [], null, null));
    assert.deepEqual(r, { inserted: [], political: 0, noise: 0 });
    assert.equal(calls.filter((c) => c.op === 'insertMany').length, 0);
  });

  await t.test('E6 duplicate inserts are absorbed, not thrown', async () => {
    // Chat chunks overlap on reconnect; the unique (tenant_id, message_id) index
    // rejecting the repeats is NORMAL and must not abort the chunk.
    const dupErr = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const original = LiveChatMessageStub.insertMany;
    LiveChatMessageStub.insertMany = async () => { throw dupErr; };
    try {
      const r = await asTenant('tenant-alpha', () => liveService.persistChunk(
        { id: 's1', video_id: 'v1' },
        [{ message_id: 'dup', text: 'first', author_name: 'A', published_at: new Date(), display_parts: [] }],
        null, null,
      ));
      assert.deepEqual(r, { inserted: [], political: 0, noise: 0 }, 'a fully-duplicate chunk is a no-op');
    } finally {
      LiveChatMessageStub.insertMany = original;
    }
  });
});

/* ═══════════════════════ F. tenant scoping of every read ══════════════════ */

test('F. nothing is read or written unscoped', async (t) => {
  t.beforeEach(() => { calls.length = 0; });

  await t.test('F1 the watcher only ever sees its own tenant\'s channels', async () => {
    await asTenant('tenant-alpha', () => liveService.watchTenant());
    const read = calls.find((c) => c.model === 'LiveStream' && c.op === 'find');
    assert.ok(read, 'channels were read');
    assert.equal(read.args[0].tenant_id, 'tenant-alpha', 'the channel read is tenant-scoped');
    assert.equal(read.args[0].is_active, true, 'and paused channels are skipped');
  });

  await t.test('F2 with no tenant in scope, reads fail CLOSED', async () => {
    // political-state's withTenant/withTenantId return a sentinel that cannot
    // match, rather than the police saga's unscoped filter. Verified here because
    // the two sagas differ and parity must never be assumed.
    const { withTenantId } = require('../../src/utils/tenantFilter');
    assert.equal(withTenantId(null, {}).tenant_id, '__NO_TENANT__');
    assert.equal(withTenantId(undefined, { a: 1 }).tenant_id, '__NO_TENANT__');
  });

  await t.test('F3 startPoller refuses to run without a tenant', async () => {
    await assert.rejects(
      () => liveService.startPoller({ id: 'sX', video_id: 'vid00000001' }),
      /requires a tenant context/,
      'a poller with no tenant would write into whichever database opened first',
    );
  });

  await t.test('F4 settings are per tenant', async () => {
    await asTenant('tenant-alpha', () => liveService.getSettings());
    const read = calls.find((c) => c.model === 'YouTubeLiveSettings' && c.op === 'findOne');
    assert.ok(read);
    assert.equal(read.args[0].tenant_id, 'tenant-alpha');
  });
});

/* ═══════════════════════ G. the chat reader's parsing ═════════════════════ */

test('G. InnerTube message parsing', async (t) => {
  // requireFresh (bottom of file) loads the REAL reader: the service tests above
  // have the scripted fake installed in require.cache, and section G must not get it.

  await t.test('G1 standard emoji use the character, not the :shortcut:', () => {
    // emojiId IS the character for standard emoji; preferring shortcuts[0] would
    // store ":sweat_smile:" where the user typed 😅.
    const mod = requireFresh('../../src/services/youtubeLiveChatReader');
    const out = mod.parseMessageRuns([
      { text: 'ok ' },
      { emoji: { emojiId: '😅', shortcuts: [':sweat_smile:'], isCustomEmoji: false } },
    ]);
    assert.equal(out.text, 'ok 😅');
    assert.deepEqual(out.displayParts, [], 'standard emoji need no positional parts');
  });

  await t.test('G2 custom emoji produce ordered display parts', () => {
    const mod = requireFresh('../../src/services/youtubeLiveChatReader');
    const out = mod.parseMessageRuns([
      { text: 'hi ' },
      {
        emoji: {
          isCustomEmoji: true, emojiId: 'UC123/abc', shortcuts: [':party:'],
          image: { thumbnails: [{ url: 'https://img/1.png' }], accessibility: { accessibilityData: { label: 'party' } } },
        },
      },
      { text: ' bye' },
    ]);
    assert.equal(out.text, 'hi :party: bye', 'text keeps a readable stand-in');
    assert.equal(out.displayParts.length, 3);
    assert.deepEqual(out.displayParts.map((p) => p.part_type), ['text', 'custom_emoji', 'text']);
    assert.equal(out.displayParts[1].image_url, 'https://img/1.png');
    assert.equal(out.displayParts[1].emoji_id, 'UC123/abc', 'durable id kept alongside the CDN url');
  });

  await t.test('G3 edge whitespace is trimmed without leaving an empty part', () => {
    const mod = requireFresh('../../src/services/youtubeLiveChatReader');
    const out = mod.parseMessageRuns([
      { text: '  ' },
      { emoji: { isCustomEmoji: true, emojiId: 'x/y', shortcuts: [':a:'], image: { thumbnails: [{ url: 'u' }] } } },
      { text: '  ' },
    ]);
    assert.equal(out.displayParts.length, 1, 'the blank text parts are dropped, not stored empty');
    assert.equal(out.displayParts[0].part_type, 'custom_emoji');
  });

  await t.test('G4 channel references normalise to handle or id', () => {
    const mod = requireFresh('../../src/services/youtubeLiveChatReader');
    assert.equal(mod.normalizeChannelRef('ABCnews'), '@ABCnews', 'bare handle gets @');
    assert.equal(mod.normalizeChannelRef('@ABCnews'), '@ABCnews');
    assert.equal(mod.normalizeChannelRef('UCabcdefghijklmnopqrstuv'), 'UCabcdefghijklmnopqrstuv');
    assert.equal(
      mod.normalizeChannelRef('https://youtube.com/channel/UCabcdefghijklmnopqrstuv'),
      'UCabcdefghijklmnopqrstuv',
      'a pasted URL is the commonest operator input',
    );
    assert.equal(mod.normalizeChannelRef(''), null);
  });
});

/**
 * Load the REAL module for a path the service tests have stubbed in require.cache.
 * Section G tests the reader itself, so it must not get the scripted fake.
 */
function requireFresh(relPath) {
  const resolved = require.resolve(relPath);
  const stashed = require.cache[resolved];
  delete require.cache[resolved];
  try {
    return require(relPath);
  } finally {
    // Put the stub back so later service tests keep their scripted reader.
    if (stashed) require.cache[resolved] = stashed;
  }
}
