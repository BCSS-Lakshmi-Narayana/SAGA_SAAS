/**
 * liveChatAnalyzer — the LLM pass for YouTube live chat.
 *
 * A political message queued by the lexicon goes through the SAME analyzeContent()
 * engine as mentions and posts, and only a complete result is stored. The model and
 * the engine are stubbed; the store is in memory.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.TENANT_DB_MODE = process.env.TENANT_DB_MODE || 'shared';

/* ── an in-memory LiveChatMessage ── */
const rows = new Map();
const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => {
  if (k === 'tenant_id') return doc.tenant_id === v;
  if (v && typeof v === 'object' && '$lt' in v) return doc[k] && doc[k] < v.$lt;
  return doc[k] === v;
});
const apply = (doc, update) => {
  Object.assign(doc, update.$set || {});
  for (const [k, n] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + n;
};
const fakeModel = {
  updateMany: async (filter, update) => { for (const d of rows.values()) if (matches(d, filter)) apply(d, update); },
  updateOne: async (filter, update) => {
    const d = [...rows.values()].find((r) => matches(r, filter));
    if (!d) return { modifiedCount: 0 };
    apply(d, update);
    return { modifiedCount: 1 };
  },
  find(filter) {
    const out = [...rows.values()].filter((r) => matches(r, filter))
      .sort((a, b) => a.analysis_queued_at - b.analysis_queued_at);
    const chain = { sort: () => chain, limit: () => chain, select: () => chain, lean: async () => out.map((r) => ({ ...r })) };
    return chain;
  },
};
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../src', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('models/LiveChatMessage.js', fakeModel);
stub('services/pipeline/tenantContextService.js', {
  getContext: async () => ({ slug: 'jsp', aiContext: { party_name: 'Jana Sena Party' } }),
});

const { runWithTenant } = require('../../src/config/tenantContext');
const { analyzePending, pickFair, buildUpdate, MAX_ATTEMPTS } = require('../../src/services/liveChat/liveChatAnalyzer');

const T = 'tenant-a';
const asTenant = (fn) => runWithTenant({ tenant: { id: T }, tenantId: T, connection: null }, fn);
const seed = (list) => {
  rows.clear();
  list.forEach((r, i) => rows.set(r.id, {
    tenant_id: T, analysis_status: 'pending', analysis_attempts: 0, analysis_queued_at: new Date(1000 + i), is_political: true, ...r,
  }));
};
const complete = (over = {}) => ({
  analysis_complete: true, sentiment: 'negative', stance: 'anti_client', risk_level: 'high',
  needs_review: false, target_tone: 'negative', target_entity_canonical: 'Pawan Kalyan',
  mentioned_entities: [{ canonical: 'Pawan Kalyan' }], political_reasoning: 'attacks PK', ...over,
});

test('pickFair takes messages round-robin across streams', () => {
  const list = [
    { id: 'a1', stream_id: 'A' }, { id: 'a2', stream_id: 'A' }, { id: 'a3', stream_id: 'A' },
    { id: 'b1', stream_id: 'B' },
  ];
  assert.deepEqual(pickFair(list, 3).map((r) => r.id), ['a1', 'b1', 'a2']);
});

test('a complete verdict is stored with the client-axis fields', async () => {
  seed([{ id: 'm1', stream_id: 'S', text: 'PK is a fraud' }]);
  let seenOpts = null;
  const res = await asTenant(() => analyzePending({ analyze: async (text, opts) => { seenOpts = opts; return complete(); } }));
  assert.deepEqual(res, { picked: 1, done: 1, failed: 0 });
  const m = rows.get('m1');
  assert.equal(m.analysis_status, 'complete');
  assert.equal(m.stance, 'anti_client');
  assert.equal(m.sentiment, 'negative');
  assert.equal(m.risk_level, 'high');
  assert.equal(m.target_entity, 'Pawan Kalyan');
  assert.deepEqual(m.matched_entities, ['Pawan Kalyan']);
  assert.equal(m.analysis_provider, 'llm');
  // Same engine options as the other background paths: client profile, tenant, bulk lane.
  assert.equal(seenOpts.tenantContext.party_name, 'Jana Sena Party');
  assert.equal(seenOpts.tenantId, T);
  assert.equal(seenOpts.priority, 'bulk');
});

test('an incomplete result is retried, then marked failed — never a guessed verdict', async () => {
  seed([{ id: 'm1', stream_id: 'S', text: 'x' }]);
  const incomplete = async () => ({ analysis_complete: false, stance: 'neutral', sentiment: 'neutral', risk_level: 'low' });
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    await asTenant(() => analyzePending({ analyze: incomplete }));
    assert.equal(rows.get('m1').analysis_status, 'pending', `attempt ${i}`);
    assert.equal(rows.get('m1').stance, undefined);
  }
  await asTenant(() => analyzePending({ analyze: incomplete }));
  assert.equal(rows.get('m1').analysis_status, 'failed');
  assert.equal(rows.get('m1').stance, undefined);
});

test('an engine error is retried like an incomplete result', async () => {
  seed([{ id: 'm1', stream_id: 'S', text: 'x' }]);
  const res = await asTenant(() => analyzePending({ analyze: async () => { throw new Error('ollama down'); } }));
  assert.equal(res.failed, 1);
  assert.equal(rows.get('m1').analysis_status, 'pending');
});

test('a message orphaned in analyzing by a restart goes back to the queue', async () => {
  seed([{ id: 'm1', stream_id: 'S', text: 'x', analysis_status: 'analyzing', analysis_started_at: new Date(Date.now() - 11 * 60 * 1000) }]);
  await asTenant(() => analyzePending({ analyze: async () => complete() }));
  assert.equal(rows.get('m1').analysis_status, 'complete');
});

test('only this tenant\'s messages are read', async () => {
  seed([{ id: 'm1', stream_id: 'S', text: 'x' }]);
  rows.set('other', { id: 'other', tenant_id: 'tenant-b', stream_id: 'S', text: 'y', analysis_status: 'pending', analysis_queued_at: new Date(1) });
  await asTenant(() => analyzePending({ analyze: async () => complete() }));
  assert.equal(rows.get('other').analysis_status, 'pending');
});

test('buildUpdate keeps the review flag and reason', () => {
  const u = buildUpdate(complete({ needs_review: true, review_reason: 'attack check' }));
  assert.equal(u.needs_review, true);
  assert.equal(u.review_reason, 'attack check');
});

test('an entity-only candidate the model finds political joins the feed and is kept', async () => {
  seed([{ id: 'c1', stream_id: 'S', text: 'public lost trust on the party', is_political: false, expires_at: new Date(5) }]);
  await asTenant(() => analyzePending({ analyze: async () => complete({ stance: 'anti_client_indirect' }) }));
  const m = rows.get('c1');
  assert.equal(m.is_political, true);
  assert.equal(m.expires_at, null);
  assert.equal(m.stance, 'anti_client_indirect');
});

test('an entity-only candidate the model calls unrelated stays noise', async () => {
  const expiry = new Date(5);
  seed([{ id: 'c2', stream_id: 'S', text: 'party song super', is_political: false, expires_at: expiry, sentiment: 'positive' }]);
  await asTenant(() => analyzePending({ analyze: async () => complete({ stance: 'unrelated', sentiment: 'neutral' }) }));
  const m = rows.get('c2');
  assert.equal(m.is_political, false);
  assert.equal(m.expires_at, expiry, 'still ages out');
  assert.equal(m.analysis_status, 'complete');
  assert.equal(m.sentiment, 'positive', 'lexicon tone kept; no client verdict written');
});

test('lexicon: a party name with no second signal is a candidate, not political', () => {
  const { analyzeFast } = require('../../src/services/liveChat/lexicon');
  const ctx = { mentioned_entities: [{ key: 'party_x', canonical: 'Party X' }] };
  const named = analyzeFast('Party X is back', ctx);
  assert.equal(named.is_political, false);
  assert.equal(named.entity_candidate, true);
  const plain = analyzeFast('hello from hyderabad', {});
  assert.equal(plain.entity_candidate, false);
});
