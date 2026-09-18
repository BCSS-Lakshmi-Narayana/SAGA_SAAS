/**
 * The fetch-and-persist layer: what gets written, under which tenant, and
 * whether a repeat pull updates rather than duplicates.
 *
 * Run with the repo's existing runner: `npm test` (node --test).
 *
 * Both axios and the Mongoose models are stubbed through require.cache before
 * the ingest modules load, so nothing here touches the Unified API or a
 * database. The assertions are about the operations that WOULD be issued —
 * which is where a tenant leak or a broken upsert key would actually originate.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const TENANT = 'tenant-a-uuid';
const OTHER_TENANT = 'tenant-b-uuid';

// ── axios stub ────────────────────────────────────────────────────────────────
const calls = [];
// Queue of responses keyed by a substring of the request URL, so one ingestion
// making several different upstream calls can be scripted precisely.
let routes = [];
const respondWith = (list) => { routes = list; };

const fakeAxios = {
  create(config = {}) {
    const record = (method) => async (url, a, b) => {
      const isBody = ['post', 'put', 'patch'].includes(method);
      calls.push({ method, url, body: isBody ? a : undefined, config: isBody ? b : a });
      const route = routes.find((r) => url.includes(r.match));
      if (route?.error) throw route.error;
      return { status: 200, data: route ? route.data : [], headers: {} };
    };
    return {
      defaults: { ...config },
      get: record('get'),
      post: record('post'),
      put: record('put'),
      patch: record('patch'),
      delete: record('delete'),
    };
  },
};

const axiosPath = require.resolve('axios');
require.cache[axiosPath] = new Module(axiosPath, null);
require.cache[axiosPath].exports = fakeAxios;
require.cache[axiosPath].loaded = true;

// ── model stubs ───────────────────────────────────────────────────────────────
// Records every operation instead of performing it.
function makeFakeModel(name) {
  const ops = { bulkWrite: [], created: [], updated: [] };
  return {
    __name: name,
    __ops: ops,
    async bulkWrite(operations, options) {
      ops.bulkWrite.push({ operations, options });
      const upserts = operations.filter((o) => o.updateOne?.upsert).length;
      return { upsertedCount: upserts, matchedCount: 0, modifiedCount: 0 };
    },
    async create(doc) {
      ops.created.push(doc);
      return { _id: `run-${ops.created.length}`, ...doc };
    },
    async updateOne(filter, update) {
      ops.updated.push({ filter, update });
      return { matchedCount: 1 };
    },
    findOne() { return { sort: () => ({ lean: async () => null }) }; },
    reset() { ops.bulkWrite.length = 0; ops.created.length = 0; ops.updated.length = 0; },
  };
}

const MODELS = {
  '../../models/BluwebDocument': makeFakeModel('BluwebDocument'),
  '../../models/OsintFinding': makeFakeModel('OsintFinding'),
  '../../models/RedditContent': makeFakeModel('RedditContent'),
  '../../models/TelegramMessage': makeFakeModel('TelegramMessage'),
  '../../models/UnifiedIngestionRun': makeFakeModel('UnifiedIngestionRun'),
};

const MODELS_DIR = path.join(__dirname, '..', 'models');
for (const [rel, stub] of Object.entries(MODELS)) {
  const abs = path.join(MODELS_DIR, `${rel.split('/').pop()}.js`);
  require.cache[abs] = new Module(abs, null);
  require.cache[abs].exports = stub;
  require.cache[abs].loaded = true;
}

const M = (n) => MODELS[`../../models/${n}`];

// Load fresh so the stubs above are what they bind to.
const load = (rel) => {
  const p = path.join(__dirname, rel);
  delete require.cache[require.resolve(p)];
  return require(p);
};

const { upsertMany, runIngestion, mergeSummaries } = load('unifiedIngest/ingestRunner.js');
const bluwebIngest = load('unifiedIngest/bluwebIngest.js');
const telegramIngest = load('unifiedIngest/telegramIngest.js');
const redditIngest = load('unifiedIngest/redditIngest.js');
const osintIngest = load('unifiedIngest/osintIngest.js');

const req = (over = {}) => ({
  tenantId: TENANT,
  user: { role: 'admin', email: 'tester@local' },
  ...over,
});

function reset() {
  calls.length = 0;
  routes = [];
  Object.values(MODELS).forEach((m) => m.reset());
}

/** The $set payloads a bulkWrite would have applied. */
const writtenDocs = (model) =>
  (model.__ops.bulkWrite[0]?.operations || []).map((o) => o.updateOne.update.$set);

/** The filters a bulkWrite would have matched on. */
const writtenFilters = (model) =>
  (model.__ops.bulkWrite[0]?.operations || []).map((o) => o.updateOne.filter);

// ── upsertMany: tenant isolation ──────────────────────────────────────────────

test('every stored record is stamped with the tenant that fetched it', async () => {
  reset();
  const model = M('BluwebDocument');
  await upsertMany(model, TENANT, [
    { document_id: 'd1', title: 'one' },
    { document_id: 'd2', title: 'two' },
  ], ['document_id']);

  for (const doc of writtenDocs(model)) {
    assert.strictEqual(doc.tenant_id, TENANT);
  }
});

test('a record carrying another tenant id cannot override the caller tenant', async () => {
  // Defence in depth: even if an upstream payload contained a tenant_id, the
  // authenticated tenant is what gets written.
  reset();
  const model = M('BluwebDocument');
  await upsertMany(model, TENANT, [
    { document_id: 'd1', tenant_id: OTHER_TENANT, title: 'smuggled' },
  ], ['document_id']);

  assert.strictEqual(writtenDocs(model)[0].tenant_id, TENANT);
});

test('the match filter is always scoped to the tenant', async () => {
  // Without this an upsert could update a different tenant's row that happened
  // to share a natural key — two tenants crawling the same site, for instance.
  reset();
  const model = M('BluwebDocument');
  await upsertMany(model, TENANT, [{ document_id: 'shared-id' }], ['document_id']);

  assert.deepStrictEqual(writtenFilters(model)[0], { tenant_id: TENANT, document_id: 'shared-id' });
});

test('a compound natural key is matched on in full', async () => {
  reset();
  const model = M('TelegramMessage');
  await upsertMany(model, TENANT, [
    { channel_id: 'c1', telegram_message_id: 42, text: 'hi' },
  ], ['channel_id', 'telegram_message_id']);

  assert.deepStrictEqual(writtenFilters(model)[0], {
    tenant_id: TENANT, channel_id: 'c1', telegram_message_id: 42,
  });
});

// ── upsertMany: idempotency and robustness ────────────────────────────────────

test('records are upserted, so a repeat pull updates rather than duplicates', async () => {
  reset();
  const model = M('BluwebDocument');
  await upsertMany(model, TENANT, [{ document_id: 'd1' }], ['document_id']);

  const op = model.__ops.bulkWrite[0].operations[0].updateOne;
  assert.strictEqual(op.upsert, true);
});

test('the batch is unordered so one bad record cannot abandon the rest', async () => {
  reset();
  const model = M('BluwebDocument');
  await upsertMany(model, TENANT, [{ document_id: 'd1' }, { document_id: 'd2' }], ['document_id']);

  assert.strictEqual(model.__ops.bulkWrite[0].options.ordered, false);
});

test('a record missing part of its key is skipped, not written under a partial key', async () => {
  // Writing it anyway would defeat the unique index and duplicate on every
  // subsequent run.
  reset();
  const model = M('TelegramMessage');
  const summary = await upsertMany(model, TENANT, [
    { channel_id: 'c1', telegram_message_id: 1 },
    { channel_id: 'c1' },                          // no message id
    { telegram_message_id: 3 },                    // no channel
    { channel_id: '', telegram_message_id: 4 },    // empty is not a key
  ], ['channel_id', 'telegram_message_id']);

  assert.strictEqual(summary.fetched, 4);
  assert.strictEqual(summary.skipped, 3);
  assert.strictEqual(model.__ops.bulkWrite[0].operations.length, 1);
});

test('an empty batch issues no write at all', async () => {
  reset();
  const model = M('BluwebDocument');
  const summary = await upsertMany(model, TENANT, [], ['document_id']);

  assert.deepStrictEqual(summary, { fetched: 0, inserted: 0, updated: 0, skipped: 0 });
  assert.strictEqual(model.__ops.bulkWrite.length, 0);
});

test('mergeSummaries adds several batches into one total', () => {
  const merged = mergeSummaries(
    { fetched: 2, inserted: 2, updated: 0, skipped: 0 },
    { fetched: 3, inserted: 1, updated: 2, skipped: 1 },
    null,
  );
  assert.deepStrictEqual(merged, { fetched: 5, inserted: 3, updated: 2, skipped: 1 });
});

// ── runIngestion: the audit trail ─────────────────────────────────────────────

test('an ingestion opens a run scoped to the tenant and closes it with counts', async () => {
  reset();
  const runs = M('UnifiedIngestionRun');

  const result = await runIngestion({
    req: req(), service: 'bluweb', operation: 'documents', params: { domain: 'example.com' },
    fetch: async () => ({ fetched: 5, inserted: 4, updated: 1, skipped: 0 }),
  });

  const opened = runs.__ops.created[0];
  assert.strictEqual(opened.tenant_id, TENANT);
  assert.strictEqual(opened.service, 'bluweb');
  assert.strictEqual(opened.status, 'running');
  assert.strictEqual(opened.triggered_by, 'tester@local');

  const closed = runs.__ops.updated[0].update.$set;
  assert.strictEqual(closed.status, 'completed');
  assert.strictEqual(closed.inserted, 4);
  assert.strictEqual(result.status, 'completed');
  assert.strictEqual(result.inserted, 4);
});

test('a failed ingestion is recorded as failed and the error still reaches the caller', async () => {
  // Swallowing it would report a success carrying zero counts, which reads as
  // "there was nothing to fetch" — the opposite of what happened.
  reset();
  const runs = M('UnifiedIngestionRun');
  const boom = new Error('upstream exploded');

  await assert.rejects(
    () => runIngestion({
      req: req(), service: 'reddit', operation: 'rss_monitor', params: {},
      fetch: async () => { throw boom; },
    }),
    /upstream exploded/,
  );

  const closed = runs.__ops.updated[0].update.$set;
  assert.strictEqual(closed.status, 'failed');
  assert.strictEqual(closed.error, 'upstream exploded');
});

test('a failed run records the upstream reason rather than the generic axios message', async () => {
  reset();
  const runs = M('UnifiedIngestionRun');

  await assert.rejects(() => runIngestion({
    req: req(), service: 'telegram', operation: 'global_search', params: {},
    fetch: async () => {
      const err = new Error('Request failed with status code 429');
      err.response = { status: 429, data: { detail: 'Daily quota exhausted' } };
      throw err;
    },
  }));

  assert.strictEqual(runs.__ops.updated[0].update.$set.error, 'Daily quota exhausted');
});

// ── Bluweb normalisation ──────────────────────────────────────────────────────

test('Bluweb documents are stored with their text, entities and story resolved', async () => {
  reset();
  respondWith([
    { match: '/api/v1/documents/d1/versions/3', data: { content: 'the page body', content_hash: 'h1' } },
    { match: '/api/v1/documents', data: [{
      document_id: 'd1', url: 'https://example.com/a', domain: 'example.com', title: 'A',
      current_version: 3, entity_ids: ['e1'], story_id: 's1', story_match_confidence: 'high',
      published_at: '2026-01-01T00:00:00Z',
    }] },
    { match: '/api/v1/entities', data: [{ entity_id: 'e1', canonical_name: 'Jane Roe', entity_type: 'PERSON' }] },
    { match: '/api/v1/stories', data: [{ story_id: 's1', canonical_title: 'A developing story' }] },
  ]);

  await bluwebIngest.ingestDocuments(req(), { max_documents: 10 });

  const doc = writtenDocs(M('BluwebDocument'))[0];
  assert.strictEqual(doc.tenant_id, TENANT);
  assert.strictEqual(doc.content, 'the page body', 'the extracted text must be fetched, not left empty');
  assert.deepStrictEqual(doc.entities, [{ entity_id: 'e1', name: 'Jane Roe', entity_type: 'PERSON' }]);
  assert.strictEqual(doc.story.title, 'A developing story');
  assert.strictEqual(doc.story.match_confidence, 'high');
  assert.ok(doc.published_at instanceof Date, 'dates must be stored as dates, not strings');
});

test('Bluweb ingestion reports when it stopped short of what was available', async () => {
  reset();
  const many = Array.from({ length: 5 }, (_, i) => ({ document_id: `d${i}`, url: `https://x/${i}` }));
  respondWith([
    { match: '/api/v1/documents', data: many },
    { match: '/api/v1/entities', data: [] },
    { match: '/api/v1/stories', data: [] },
  ]);

  const summary = await bluwebIngest.ingestDocuments(req(), { max_documents: 2 });
  assert.strictEqual(summary.fetched, 2);
  assert.match(summary.notes, /returned 5 documents/, 'a truncated pull must say so');
});

test('a document whose text cannot be fetched is still stored', async () => {
  reset();
  respondWith([
    { match: '/versions/', error: new Error('version gone') },
    { match: '/api/v1/documents', data: [{ document_id: 'd1', url: 'https://x', current_version: 2 }] },
    { match: '/api/v1/entities', data: [] },
    { match: '/api/v1/stories', data: [] },
  ]);

  const summary = await bluwebIngest.ingestDocuments(req(), {});
  assert.strictEqual(summary.fetched, 1, 'losing the body must not lose the document');
});

// ── Telegram normalisation ────────────────────────────────────────────────────

test('Telegram messages resolve their channel from the source listing', async () => {
  reset();
  respondWith([
    { match: '/api/sources', data: [{ id: 7, telegram_entity_id: '-100123', username: 'somechan', title: 'Some Channel' }] },
    { match: '/api/messages', data: [{
      telegram_message_id: 4821, source_id: 7, text: 'hello', message_date: '2026-01-01T10:00:00Z',
    }] },
  ]);

  await telegramIngest.ingestAllStoredMessages(req(), { limit: 10 });

  const msg = writtenDocs(M('TelegramMessage'))[0];
  assert.strictEqual(msg.channel_id, '-100123', 'the channel is what makes the message id unique');
  assert.strictEqual(msg.channel_title, 'Some Channel');
  assert.strictEqual(msg.origin, 'monitor');
  assert.strictEqual(msg.tenant_id, TENANT);
});

test('a message whose source no longer exists is still storable', async () => {
  // Dropping it would silently lose collected evidence because a source row was
  // deleted upstream.
  reset();
  respondWith([
    { match: '/api/sources', data: [] },
    { match: '/api/messages', data: [{ telegram_message_id: 1, source_id: 99, text: 'orphan' }] },
  ]);

  await telegramIngest.ingestAllStoredMessages(req(), {});
  assert.strictEqual(writtenDocs(M('TelegramMessage'))[0].channel_id, 'source:99');
});

test('live search hits are marked as such and keep their quota reading', async () => {
  reset();
  respondWith([{ match: '/search/global', data: {
    results: [{ message_id: '55', channel: { id: 'c9', title: 'T', username: 'u' }, text: 'hit', date: '2026-01-02T00:00:00Z' }],
    quota: { remaining: 90 },
    method_used: 'channels.searchPosts',
  } }]);

  const summary = await telegramIngest.ingestGlobalSearch(req(), { q: 'x' });
  const msg = writtenDocs(M('TelegramMessage'))[0];

  assert.strictEqual(msg.origin, 'live_search');
  assert.strictEqual(msg.telegram_message_id, 55, 'the upstream id is a string and must be coerced');
  assert.strictEqual(msg.query_context.query, 'x');
  assert.deepStrictEqual(summary.quota, { remaining: 90 });
});

// ── Reddit normalisation ──────────────────────────────────────────────────────

test('RSS posts are keyed by their link when Reddit gives no id', async () => {
  reset();
  respondWith([{ match: '/rss/monitor', data: {
    posts: [{ title: 'No id here', link: 'https://reddit.com/r/news/comments/abc' }],
    authenticated: false,
  } }]);

  await redditIngest.ingestRssMonitor(req(), { keywords: ['police'] });

  const post = writtenDocs(M('RedditContent'))[0];
  assert.strictEqual(post.content_id, 'https://reddit.com/r/news/comments/abc');
  assert.strictEqual(post.transport, 'rss', 'the transport must be recorded — RSS carries less detail');
  assert.strictEqual(post.kind, 'post');
});

test('a user ingestion stores the profile alongside the posts and comments', async () => {
  reset();
  respondWith([
    { match: '/api/reddit/user/posts', data: { items: [{ id: 't3_1', title: 'P' }] } },
    { match: '/api/reddit/user/comments', data: { items: [{ id: 't1_1', text: 'C' }] } },
    { match: '/api/reddit/user', data: { username: 'someone', link_karma: 5 } },
  ]);

  await redditIngest.ingestUserActivity(req(), { username: 'someone' });

  const kinds = writtenDocs(M('RedditContent')).map((d) => d.kind).sort();
  assert.deepStrictEqual(kinds, ['comment', 'post', 'user']);
});

test('post and comment ids cannot collide because the kind is part of the key', async () => {
  reset();
  const model = M('RedditContent');
  await upsertMany(model, TENANT, [
    { kind: 'post', content_id: 'same' },
    { kind: 'comment', content_id: 'same' },
  ], ['kind', 'content_id']);

  const filters = writtenFilters(model);
  assert.notDeepStrictEqual(filters[0], filters[1]);
});

// ── OSINT normalisation ───────────────────────────────────────────────────────

test('an OSINT lookup stores the full investigation, not just the lookup response', async () => {
  reset();
  respondWith([
    { match: '/investigations/inv-1/graph', data: { nodes: [] } },
    { match: '/investigations/inv-1/timeline', data: [] },
    { match: '/investigations/inv-1/report', data: { summary: 'r' } },
    { match: '/investigations/inv-1', data: {
      id: 'inv-1', input_identifier: 'a@b.c', identifier_type: 'email', status: 'completed',
      entities: [{ value: 'a@b.c' }, { name: 'Jane' }], relationships: [{ a: 1 }], pivots: [],
    } },
    { match: '/email/lookup', data: { investigation_id: 'inv-1' } },
  ]);

  await osintIngest.ingestLookup(req(), 'email', 'a@b.c');

  const finding = writtenDocs(M('OsintFinding'))[0];
  assert.strictEqual(finding.tenant_id, TENANT);
  assert.strictEqual(finding.investigation_id, 'inv-1');
  assert.deepStrictEqual(finding.relationships, [{ a: 1 }],
    'relationships only appear on the full record, not the lookup response');
  assert.deepStrictEqual(finding.entity_values.sort(), ['Jane', 'a@b.c'],
    'entity values must be flattened for searching');
  assert.ok(finding.graph, 'the derived views are pulled alongside');
});

test('an unknown OSINT lookup type is rejected rather than guessed at', async () => {
  reset();
  await assert.rejects(() => osintIngest.ingestLookup(req(), 'passport', 'x'), /Unknown OSINT lookup type/);
  assert.strictEqual(calls.length, 0);
});
