/**
 * Analysis input translation + location ambiguity rules.
 *
 * Synthetic names only (Alpha/Beta seats, "Rivertown"): the rules are about the
 * tenant's configuration, not any real place or party.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { prepareAnalysisText } = require('../../src/services/analysisTranslation');
const { __private } = require('../../src/services/grievanceService');
const { indexLocationConfig, matchConstituencyInText } = __private;

const langs = (codes) => async () => ({ codes });
const okTranslate = (out) => async () => out;
const withFlag = async (value, fn) => {
  const prev = process.env.ANALYSIS_TRANSLATE_ENABLED;
  process.env.ANALYSIS_TRANSLATE_ENABLED = value;
  try { return await fn(); } finally {
    if (prev === undefined) delete process.env.ANALYSIS_TRANSLATE_ENABLED; else process.env.ANALYSIS_TRANSLATE_ENABLED = prev;
  }
};
const TELUGU = 'పార్టీ నాయకుడు అభివృద్ధి పనులపై సమీక్ష నిర్వహించారు';

/* ── translation ─────────────────────────────────────────────────────────────── */

test('T1: off unless ANALYSIS_TRANSLATE_ENABLED=true', () => withFlag('false', async () => {
  const r = await prepareAnalysisText(TELUGU, 't1', { resolveTenantLanguages: langs(['en', 'te']), translate: okTranslate('x'.repeat(40)) });
  assert.equal(r.translated, false);
  assert.equal(r.text, TELUGU);
}));

test('T2: text in a language the tenant monitors is read in English', () => withFlag('true', async () => {
  const english = 'The party leader reviewed the development works';
  const r = await prepareAnalysisText(TELUGU, 't1', { resolveTenantLanguages: langs(['en', 'te']), translate: okTranslate(english) });
  assert.equal(r.translated, true);
  assert.equal(r.language, 'te');
  assert.equal(r.text, english);
}));

test('T3: a script the tenant does NOT monitor is left as it is', () => withFlag('true', async () => {
  let called = false;
  const r = await prepareAnalysisText(TELUGU, 't1', {
    resolveTenantLanguages: langs(['en', 'hi']),
    translate: async () => { called = true; return 'x'; },
  });
  assert.equal(r.translated, false);
  assert.equal(called, false, 'no request is made for an unmonitored script');
}));

test('T4: English and romanised text are never sent', () => withFlag('true', async () => {
  let called = false;
  const deps = { resolveTenantLanguages: langs(['en', 'te']), translate: async () => { called = true; return 'x'; } };
  for (const t of ['The leader visited the seat today', 'mana leader super ga chesaru']) {
    const r = await prepareAnalysisText(t, 't1', deps);
    assert.equal(r.translated, false);
  }
  assert.equal(called, false);
}));

test('T5: a failed or fragmentary translation falls back to the original', () => withFlag('true', async () => {
  const base = { resolveTenantLanguages: langs(['en', 'te']) };
  const failed = await prepareAnalysisText(TELUGU, 't1', { ...base, translate: async () => { throw new Error('cooldown'); } });
  assert.equal(failed.translated, false);
  assert.equal(failed.text, TELUGU);
  const fragment = await prepareAnalysisText(TELUGU, 't1', { ...base, translate: okTranslate('- News') });
  assert.equal(fragment.translated, false, 'a reply far shorter than the source is not a translation');
  const empty = await prepareAnalysisText(TELUGU, 't1', { ...base, translate: okTranslate('  ') });
  assert.equal(empty.translated, false);
}));

test('T6: no tenant in scope means no translation', () => withFlag('true', async () => {
  const r = await prepareAnalysisText(TELUGU, null, { resolveTenantLanguages: langs(['te']), translate: okTranslate('x'.repeat(40)) });
  assert.equal(r.translated, false);
}));

/* ── location ambiguity ──────────────────────────────────────────────────────── */

const MAP = {
  districts: ['RIVERTOWN', 'HILLS'],
  assembly_segments: [
    { name: 'Rivertown City', district: 'RIVERTOWN', villages: ['Damsite'] },
    { name: 'Alpha', district: 'HILLS', villages: ['Rivertown', 'Beta', 'Lakeside', 'Kestrel'] },
    { name: 'Beta', district: 'RIVERTOWN', villages: ['Lakeside'] },
  ],
};

test('L1: a village that shares a district name elsewhere does not place a text', () => {
  const cfg = indexLocationConfig(MAP);
  assert.equal(cfg.villageIndex.has('rivertown'), false);
  const hit = matchConstituencyInText('Tension in Rivertown as police stop a strike', cfg);
  assert.notEqual(hit && hit.constituency, 'Alpha');
});

test('L2: a village named like another seat resolves to that seat, not the village', () => {
  const cfg = indexLocationConfig(MAP);
  assert.equal(cfg.villageIndex.has('beta'), false);
  const hit = matchConstituencyInText('Rally held in Beta today', cfg);
  assert.equal(hit.constituency, 'Beta');
  assert.equal(hit.source, 'ac_match');
});

test('L3: a village listed under two seats is dropped; a unique one still matches', () => {
  const cfg = indexLocationConfig(MAP);
  assert.equal(cfg.villageIndex.has('lakeside'), false);
  const hit = matchConstituencyInText('Water released from Damsite', cfg);
  assert.equal(hit.constituency, 'Rivertown City');
  assert.equal(hit.source, 'village_match');
});

test('L4: when the text names a district, a village hit must lie in it', () => {
  const cfg = indexLocationConfig(MAP);
  // "Kestrel" is a unique village in Alpha (HILLS) but here it is a person's surname.
  const hit = matchConstituencyInText("Police at Kestrel's house in Rivertown before the protest", cfg);
  assert.notEqual(hit && hit.constituency, 'Alpha');
  const plain = matchConstituencyInText('Road repairs in Kestrel village', cfg);
  assert.equal(plain.constituency, 'Alpha', 'no district named: the village still places the text');
});

test('L5: a village that is a word of a roster person\'s name does not place a text', () => {
  const cfg = indexLocationConfig(MAP, ['Kestrel Ramana', 'K. Ramana']);
  assert.equal(cfg.villageIndex.has('kestrel'), false);
  const hit = matchConstituencyInText('Kestrel Ramana addressed the cadre', cfg);
  assert.equal(hit, null);
  assert.equal(indexLocationConfig(MAP).villageIndex.has('kestrel'), true, 'without the roster the village stays');
});

test('L6: a seat name inside a person\'s alias is still a place', () => {
  const cfg = indexLocationConfig(MAP, ['Kestrel Ramana', 'Damsite Rivertown City MLA']);
  const hit = matchConstituencyInText('Review of works in Rivertown City', cfg);
  assert.equal(hit.constituency, 'Rivertown City');
});
