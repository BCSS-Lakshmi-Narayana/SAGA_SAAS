/**
 * labels — the supportive/opposing/neutral mapping.
 *
 * RULE 1 (one read order) and RULE 2 (a missing value is not good news) are both encoded
 * here as tests, because both were production bugs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const L = require('../../src/services/stance/labels');

test('MT vocabulary maps to the three words', () => {
  assert.equal(L.resolveStance('pro_client').label, 'supportive');
  assert.equal(L.resolveStance('pro_client_indirect').label, 'supportive');
  assert.equal(L.resolveStance('anti_client').label, 'opposing');
  assert.equal(L.resolveStance('anti_client_indirect').label, 'opposing');
  assert.equal(L.resolveStance('neutral').label, 'neutral');
  assert.equal(L.resolveStance('unrelated').label, 'unrelated');
});

test('clone vocabulary still reads, so ported history is not relabelled', () => {
  assert.equal(L.resolveStance('pro_target').label, 'supportive');
  assert.equal(L.resolveStance('anti_target_indirect').label, 'opposing');
});

test('tone accompanies the label and never contradicts it', () => {
  assert.equal(L.resolveStance('pro_client').tone, 'positive');
  assert.equal(L.resolveStance('anti_client').tone, 'negative');
  assert.equal(L.resolveStance('unrelated').tone, 'neutral');
});

test('indirect verdicts are flagged, so the UI can say WHY it is good news', () => {
  assert.equal(L.resolveStance('pro_client_indirect').indirect, true);
  assert.equal(L.resolveStance('pro_client').indirect, false);
});

test('RULE 2 — a missing value is NOT good news', async (t) => {
  await t.test('no stance and no sentiment → neutral, never positive', () => {
    const r = L.resolveStance(undefined);
    assert.equal(r.label, 'neutral');
    assert.equal(r.tone, 'neutral');
    assert.equal(r.inferred, true);
  });

  await t.test('an unrecognised stance string → neutral', () => {
    assert.equal(L.resolveStance('pro_bananas').label, 'neutral');
  });

  await t.test('an unanalysed alert (velocity spike) is neutral, not green', () => {
    // This is the exact record shape that used to be painted "POSITIVE".
    const alert = { alert_type: 'velocity', analysis: {} };
    const r = L.getAlertStance(alert);
    assert.equal(r.label, 'neutral');
    assert.equal(r.inferred, true);
  });

  await t.test('a fallback from sentiment is marked INFERRED, not asserted', () => {
    const r = L.resolveStance(null, 'positive');
    assert.equal(r.label, 'supportive');
    assert.equal(r.inferred, true);
    assert.equal(r.stance, null, 'no stance may be invented');
  });
});

test('RULE 1 — one read order per record type', async (t) => {
  await t.test('Grievance reads analysis.stance first', () => {
    const g = { analysis: { stance: 'anti_client', client_sentiment: 'positive' } };
    assert.equal(L.getGrievanceStance(g).label, 'opposing', 'stance wins over the sentiment field');
    assert.equal(L.getGrievanceStance(g).inferred, false);
  });

  await t.test('generic_sentiment is NEVER consulted — reading it is THE ONE RULE broken', () => {
    const g = { analysis: { generic_sentiment: 'positive' } };
    assert.equal(L.getGrievanceStance(g).label, 'neutral');
  });

  await t.test('Content reads the political mirror', () => {
    assert.equal(L.getContentStance({ political: { stance: 'pro_client' } }).label, 'supportive');
  });

  await t.test('all three readers agree on the same verdict', () => {
    const a = L.getGrievanceStance({ analysis: { stance: 'anti_client' } });
    const b = L.getContentStance({ political: { stance: 'anti_client' } });
    const c = L.getAlertStance({ analysis: { stance: 'anti_client' } });
    assert.equal(a.label, b.label);
    assert.equal(b.label, c.label);
  });

  await t.test('missing or malformed records do not throw', () => {
    for (const r of [undefined, null, {}, { analysis: null }, { political: null }]) {
      assert.equal(L.getGrievanceStance(r).label, 'neutral');
      assert.equal(L.getContentStance(r).label, 'neutral');
      assert.equal(L.getAlertStance(r).label, 'neutral');
    }
  });
});

test('normalizeSentiment absorbs every legacy spelling', () => {
  assert.equal(L.normalizeSentiment('moderate'), 'neutral', 'retired name');
  // These leaked in from a risk-level field being read as a sentiment.
  assert.equal(L.normalizeSentiment('high'), 'negative');
  assert.equal(L.normalizeSentiment('medium'), 'negative');
  assert.equal(L.normalizeSentiment('low'), 'positive');
  assert.equal(L.normalizeSentiment('POSITIVE'), 'positive');
  assert.equal(L.normalizeSentiment('gibberish'), null);
});

test('tallyByLabel counts unanalysed records as neutral and reports how many were inferred', () => {
  const rows = [
    { analysis: { stance: 'pro_client' } },
    { analysis: { stance: 'pro_client_indirect' } },
    { analysis: { stance: 'anti_client' } },
    { analysis: {} },                       // unanalysed
    { analysis: { stance: 'unrelated' } },
  ];
  const t = L.tallyByLabel(rows);
  assert.equal(t.supportive, 2);
  assert.equal(t.opposing, 1);
  assert.equal(t.neutral, 1, 'the unanalysed row lands here, not in supportive');
  assert.equal(t.unrelated, 1);
  assert.equal(t.inferred, 1, 'the count of rows with no stored verdict is visible');
});
