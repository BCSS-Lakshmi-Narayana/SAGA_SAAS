/**
 * entityResolver — raw extractor strings → roster entities, per tenant.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { resolve, resolveOne } = require('../../src/services/stance/entityResolver');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const inc = buildEngine(KARNATAKA_INC);
const bjp = buildEngine(KARNATAKA_BJP);

const one = (engine, text, ctx = {}) => resolve(engine, [{ text }], ctx)[0];

test('path 1 — Stage 2 pre-scan is the highest-confidence route', () => {
  const ctx = { mentioned_entities: [{ key: 'dk-shivakumar', canonical: 'D. K. Shivakumar', alignment: 'ally' }] };
  const r = one(inc, 'D. K. Shivakumar', ctx);
  assert.equal(r.key, 'dk-shivakumar');
  assert.equal(r.affiliation, 'ally');
  assert.equal(r.confidence, 0.9);
});

test('path 2 — full-roster alias lookup on the TRANSLATED text', () => {
  // The case that matters most in practice: Stage 2 saw Kannada, the LLM returned English.
  const r = one(inc, 'DKS');
  assert.equal(r.key, 'dk-shivakumar');
  assert.equal(r.affiliation, 'ally');
  assert.equal(r.confidence, 0.85);
});

test('path 2 — native script resolves without any curated English alias', () => {
  const r = one(inc, 'ಡಿಕೆ ಶಿವಕುಮಾರ್');
  assert.equal(r.key, 'dk-shivakumar');
});

test('an ambiguous alias carries REDUCED confidence so the gate can route it to review', () => {
  const amb = buildEngine({
    tenantId: 't',
    config: KARNATAKA_INC.config,
    entities: [
      { key: 'a', canonical: 'Bhupesh Baghel', alignment: 'ally', priority: 70, aliases: ['Baghel'], active: true },
      { key: 'b', canonical: 'Vijay Baghel', alignment: 'opposition', priority: 40, aliases: ['Baghel'], active: true },
    ],
  });
  const r = one(amb, 'Baghel');
  assert.equal(r.confidence, 0.65, 'ambiguous matches must score below the clean 0.85');
  assert.equal(r.key, 'a', 'highest priority claimant wins');
});

test('fromMentioned settles a bare surname using who the post names outright', () => {
  const amb = buildEngine({
    tenantId: 't',
    config: KARNATAKA_INC.config,
    entities: [
      { key: 'a', canonical: 'Bhupesh Baghel', alignment: 'ally', priority: 70, aliases: ['Baghel'], active: true },
      { key: 'b', canonical: 'Vijay Baghel', alignment: 'opposition', priority: 40, aliases: ['Baghel'], active: true },
    ],
  });
  // Only Vijay is named outright, so "Baghel" is Vijay — not the higher-priority Bhupesh.
  const ctx = { mentioned_entities: [{ key: 'b', canonical: 'Vijay Baghel', alignment: 'opposition' }] };
  const r = one(amb, 'Baghel', ctx);
  assert.equal(r.key, 'b');
  assert.equal(r.confidence, 0.8);
});

test('path 3 — per-tenant operator overrides', async (t) => {
  const withOverride = buildEngine({
    tenantId: 't',
    config: { ...KARNATAKA_INC.config, actor_overrides: { 'some district functionary': 'opposition' } },
    entities: KARNATAKA_INC.entities,
  });

  await t.test('an override places a name the roster does not carry', () => {
    const r = one(withOverride, 'Some District Functionary');
    assert.equal(r.affiliation, 'opposition');
    assert.equal(r.confidence, 0.8);
  });

  await t.test('overrides are per tenant — the other engine does not see them', () => {
    assert.equal(one(inc, 'Some District Functionary').affiliation, null);
  });

  await t.test('an invalid override value is discarded, not trusted', () => {
    const e = buildEngine({ tenantId: 't', config: { ...KARNATAKA_INC.config, actor_overrides: { x: 'friendly' } }, entities: [] });
    assert.deepEqual(e.actorOverrides, {});
  });
});

test('path 4 — "the government" resolves to the tenant\'s own state government', async (t) => {
  await t.test('incumbent client → ally', () => {
    const r = one(inc, 'the state government');
    assert.equal(r.affiliation, 'ally');
    assert.equal(r.canonical, 'Government of Karnataka');
  });

  await t.test('non-incumbent client → opposition (the clone hardcoded ally here)', () => {
    const r = one(bjp, 'the state government');
    assert.equal(r.affiliation, 'opposition');
  });

  await t.test('the central government is NOT matched', () => {
    assert.equal(one(inc, 'the central government').canonical, null);
  });
});

test('NO short-name heuristic: an unknown string stays unresolved', () => {
  // An earlier design accepted any <=6-char string as its own entity, which manufactured
  // pseudo-entities for "govt" and "cm" that then blocked the real entity behind them.
  const r = one(inc, 'xyz');
  assert.equal(r.canonical, null);
  assert.equal(r.affiliation, null);
  assert.equal(r.confidence, 0.25, 'unresolved must be visible to the confidence gate');
});

test('unresolved candidates are RETURNED, not dropped', () => {
  const rs = resolve(inc, [{ text: 'DKS' }, { text: 'nobody at all' }]);
  assert.equal(rs.length, 2, 'the engine must be able to see that something failed to place');
});

test('blank candidates are skipped', () => {
  assert.equal(resolve(inc, [{ text: '' }, { text: '   ' }, { text: null }]).length, 0);
});

test('resolveOne returns null rather than an unresolved shell', () => {
  assert.equal(resolveOne(inc, 'nobody at all'), null);
  assert.equal(resolveOne(inc, 'DKS').key, 'dk-shivakumar');
});

test('resolve() refuses to run without an engine', () => {
  assert.throws(() => resolve(null, [{ text: 'DKS' }]), /without a tenant engine/);
});

test('NO `vertical` branch survives the port', () => {
  // The clone had `if (ctx.vertical === 'mh') { … }`, row-level isolation that fails OPEN.
  // Passing a vertical must change nothing at all here.
  const plain = one(inc, 'the state government', {});
  const withVertical = one(inc, 'the state government', { vertical: 'mh' });
  assert.deepEqual(plain, withVertical);
});
