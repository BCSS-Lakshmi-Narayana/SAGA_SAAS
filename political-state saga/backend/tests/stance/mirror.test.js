/**
 * mirror — the single writer (tracker D2).
 *
 * The DB-touching paths (writeVerdict / auditMirror) are covered by
 * scripts/acceptance-stance-tenancy.js against real tenant databases. These tests cover the
 * PURE payload shaping, which is where the drift risk actually lives: if the mirror payload
 * ever carries a field the master does not, the two can disagree.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { analyze } = require('../../src/services/stance/stancePipeline');
const m = require('../../src/services/stance/mirror');
const { KARNATAKA_INC } = require('./fixtures/rosters');

const engine = buildEngine(KARNATAKA_INC);
const analysis = analyze(engine, {
  candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS',
  target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.9,
}, { mode: 'about_target', mentioned_entities: [] });

test('exactly four fields are mirrored', () => {
  // Keep this short. Every field added here is another field that can drift.
  assert.deepEqual(m.MIRROR_FIELDS, ['stance', 'beneficiary', 'client_sentiment', 'relevance_score']);
});

test('the mirror payload is a strict SUBSET of the master', () => {
  const master = m.buildMasterPayload(analysis);
  const mirror = m.buildMirrorPayload(analysis);
  for (const [k, v] of Object.entries(mirror)) {
    assert.ok(k in master, `${k} is mirrored but not in the master — guaranteed drift`);
    assert.deepEqual(v, master[k], `${k} differs between master and mirror`);
  }
});

test('the master strips the private display keys', () => {
  // _label and _tone are derived from `stance`. Storing them would make a second source of
  // truth for the label, which labels.js RULE 1 forbids.
  const master = m.buildMasterPayload(analysis);
  assert.equal('_label' in master, false);
  assert.equal('_tone' in master, false);
  assert.ok('stance' in master);
});

test('the master always carries analyzed_at', () => {
  const at = new Date('2026-01-01T00:00:00Z');
  assert.deepEqual(m.buildMasterPayload(analysis, { analyzedAt: at }).analyzed_at, at);
  assert.ok(m.buildMasterPayload(analysis).analyzed_at instanceof Date);
});

test('the mirror $set is DOTTED, so sibling political.* fields survive', () => {
  // A whole-object $set on `political` would wipe classified_at, language_detected and the
  // rest of the block.
  const set = m.buildMirrorSet(analysis);
  for (const k of Object.keys(set)) {
    assert.ok(k.startsWith('political.'), `${k} is not dotted — it would replace the subdocument`);
  }
  assert.equal(set['political.stance'], analysis.stance);
  assert.ok(set['political.classified_at'] instanceof Date);
});

test('an empty analysis produces an empty mirror rather than nulling the fields out', () => {
  assert.deepEqual(m.buildMirrorPayload({}), {});
  assert.deepEqual(m.buildMirrorSet({}), {});
  assert.deepEqual(m.buildMirrorPayload(null), {});
});

test('undefined fields are omitted, not written as undefined', () => {
  const partial = m.buildMirrorPayload({ stance: 'pro_client' });
  assert.deepEqual(Object.keys(partial), ['stance']);
});

test('writeVerdict refuses to run without a tenant context', async () => {
  await assert.rejects(
    () => m.writeVerdict({ analysis, grievanceId: 'x' }),
    /outside a tenant context/,
  );
});

test('auditMirror refuses to run without a tenant context', async () => {
  await assert.rejects(() => m.auditMirror(), /outside a tenant context/);
});

test('writeVerdict requires an analysis payload', async () => {
  const { runWithTenant } = require('../../src/config/tenantContext');
  await assert.rejects(
    () => runWithTenant({ tenantId: 't' }, () => m.writeVerdict({ grievanceId: 'x' })),
    /requires an analysis payload/,
  );
});
