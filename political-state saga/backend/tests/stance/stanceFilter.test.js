/**
 * stanceFilter.test.js
 *
 * This module decides what a user sees when they click a "For you" / "Against you" /
 * "Not analysed" chip. Every failure mode here is SILENT — a dropped token produces an
 * unfiltered list, a bad token produces an empty one, and neither raises an error. So
 * the tests below are mostly about the quiet wrong answers.
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  LABEL_TO_STANCES,
  ALL_STANCES,
  UNSCORED,
  UNSCORED_VALUES,
  expandStances,
  buildStanceFilter,
} = require('../../src/utils/stanceFilter');

// ───────────────────────────── no params = no filter ─────────────────────────────

test('no stance params yields {} so callers can spread it unconditionally', () => {
  assert.deepStrictEqual(buildStanceFilter({}), {});
  assert.deepStrictEqual(buildStanceFilter(), {});
});

test('empty-string params are ignored, not treated as a filter', () => {
  // A cleared dropdown sends ''. Treating that as a value would filter on nothing
  // and return an empty list for no visible reason.
  assert.deepStrictEqual(buildStanceFilter({ stance: '' }), {});
  assert.deepStrictEqual(buildStanceFilter({ indirect: '' }), {});
  assert.deepStrictEqual(buildStanceFilter({ needs_review: '' }), {});
  assert.deepStrictEqual(buildStanceFilter({ reviewed: '' }), {});
  assert.deepStrictEqual(buildStanceFilter({ min_client_relevance: '' }), {});
});

// ───────────────────────────── label expansion ───────────────────────────────────

test('a label expands to every stored value that displays as it', () => {
  const out = expandStances('supportive');
  for (const v of LABEL_TO_STANCES.supportive) assert.ok(out.includes(v), `missing ${v}`);
});

test('legacy pro_target/anti_target records stay reachable through the new labels', () => {
  // Rows written before the rename still carry the old vocabulary. If the filter
  // dropped them, a chip would show a count that the list could never produce.
  assert.ok(expandStances('supportive').includes('pro_target'));
  assert.ok(expandStances('opposing').includes('anti_target'));
});

test('an unknown token is dropped rather than passed into $in', () => {
  // Passing it through would match nothing, which reads as "no results" instead of
  // "you sent a bad filter".
  assert.deepStrictEqual(expandStances('nonsense'), []);
  assert.deepStrictEqual(buildStanceFilter({ stance: 'nonsense' }), {});
});

test('a bad token alongside a good one keeps the good one', () => {
  const out = expandStances('nonsense,supportive');
  assert.deepStrictEqual(out.sort(), [...LABEL_TO_STANCES.supportive].sort());
});

test('raw stored values are accepted directly, not only labels', () => {
  assert.deepStrictEqual(expandStances('pro_client'), ['pro_client']);
});

test('tokens are case- and whitespace-insensitive', () => {
  assert.deepStrictEqual(expandStances('  SUPPORTIVE  ').sort(),
    [...LABEL_TO_STANCES.supportive].sort());
});

test('an array of tokens works as well as a comma string', () => {
  assert.deepStrictEqual(
    expandStances(['supportive']).sort(),
    expandStances('supportive').sort(),
  );
});

test('duplicate tokens do not duplicate values', () => {
  const out = expandStances('supportive,supportive,pro_client');
  assert.strictEqual(new Set(out).size, out.length);
});

// ───────────────────────── the unscored coverage bucket ──────────────────────────

test('unscored expands to the values an un-analysed record actually holds', () => {
  // In Mongo, $in: [null, ''] also matches documents where the field is ABSENT,
  // which is what a record the pipeline never touched looks like.
  assert.deepStrictEqual(expandStances(UNSCORED), UNSCORED_VALUES);
});

test('unscored builds a real filter — the chip cannot silently return everything', () => {
  // This is the bug the chip would have had: `unscored` is not a stored stance, so
  // without explicit support expandStances would drop it, buildStanceFilter would
  // return {}, and clicking "Not analysed" would show the ENTIRE list.
  const f = buildStanceFilter({ stance: 'unscored' }, 'political');
  assert.ok(f['political.stance'], 'unscored must produce a filter');
  assert.deepStrictEqual(f['political.stance'].$in, [null, '']);
});

test('unscored is NOT a stored stance value', () => {
  // If it leaked into ALL_STANCES it could be written to a record as a verdict.
  assert.ok(!ALL_STANCES.includes('unscored'));
  assert.ok(!Object.keys(LABEL_TO_STANCES).includes('unscored'));
});

test('unscored combines with a real label rather than replacing it', () => {
  const out = expandStances('unscored,supportive');
  assert.ok(out.includes(null));
  assert.ok(out.includes(''));
  for (const v of LABEL_TO_STANCES.supportive) assert.ok(out.includes(v));
});

// ───────────────────────────────── prefixes ──────────────────────────────────────

test('the political prefix is used for Alerts and Content, analysis for Grievances', () => {
  assert.ok('analysis.stance' in buildStanceFilter({ stance: 'supportive' }));
  assert.ok('political.stance' in buildStanceFilter({ stance: 'supportive' }, 'political'));
});

// ───────────────────────────── indirect intersection ────────────────────────────

test('indirect=true narrows an existing stance filter instead of overwriting it', () => {
  // ?stance=supportive&indirect=true must mean "supportive AND indirect".
  const f = buildStanceFilter({ stance: 'supportive', indirect: 'true' });
  const got = f['analysis.stance'].$in;
  assert.ok(got.length > 0);
  for (const v of got) {
    assert.ok(v.endsWith('_indirect'), `${v} is not indirect`);
    assert.ok(LABEL_TO_STANCES.supportive.includes(v), `${v} is not supportive`);
  }
});

test('indirect=false narrows to the direct family only', () => {
  const f = buildStanceFilter({ stance: 'supportive', indirect: 'false' });
  for (const v of f['analysis.stance'].$in) {
    assert.ok(!v.endsWith('_indirect'), `${v} should have been excluded`);
  }
});

test('indirect alone filters by family with no stance selected', () => {
  const f = buildStanceFilter({ indirect: 'true' });
  assert.ok(f['analysis.stance'].$in.every((v) => v.endsWith('_indirect')));
});

test('an impossible combination yields an empty $in, not a missing filter', () => {
  // unscored AND indirect cannot both hold. The result must match nothing rather
  // than quietly dropping the constraint and matching everything.
  const f = buildStanceFilter({ stance: 'unscored', indirect: 'true' });
  assert.deepStrictEqual(f['analysis.stance'].$in, []);
});

// ───────────────────────────── review-queue flags ───────────────────────────────

test('needs_review=true excludes items a human already ruled on', () => {
  const f = buildStanceFilter({ needs_review: 'true' });
  assert.strictEqual(f['analysis.needs_review'], true);
  assert.deepStrictEqual(f['analysis.manual_override'], { $ne: true });
});

test('needs_review=false uses $ne rather than false, so unset records still match', () => {
  // Most records never had the flag written. Matching `false` literally would hide
  // them all from the "not in the queue" view.
  const f = buildStanceFilter({ needs_review: 'false' });
  assert.deepStrictEqual(f['analysis.needs_review'], { $ne: true });
});

test('reviewed=true / false map to manual_override', () => {
  assert.strictEqual(buildStanceFilter({ reviewed: 'true' })['analysis.manual_override'], true);
  assert.deepStrictEqual(
    buildStanceFilter({ reviewed: 'false' })['analysis.manual_override'], { $ne: true },
  );
});

// ───────────────────────────── stance_source + relevance ────────────────────────

test('stance_source accepts only known provenance values', () => {
  const f = buildStanceFilter({ stance_source: 'roster_matrix,bogus' });
  assert.deepStrictEqual(f['analysis.stance_source'].$in, ['roster_matrix']);
  assert.deepStrictEqual(buildStanceFilter({ stance_source: 'bogus' }), {});
});

test('min_client_relevance becomes a $gte and rejects non-numbers', () => {
  assert.deepStrictEqual(
    buildStanceFilter({ min_client_relevance: '0.4' })['analysis.client_relevance'],
    { $gte: 0.4 },
  );
  assert.deepStrictEqual(buildStanceFilter({ min_client_relevance: 'abc' }), {});
});

test('min_client_relevance=0 is honoured, not treated as absent', () => {
  // A falsy-but-valid value must survive; `0` means "include everything scored".
  assert.deepStrictEqual(
    buildStanceFilter({ min_client_relevance: '0' })['analysis.client_relevance'],
    { $gte: 0 },
  );
});

// ───────────────────── the UI contract: chips must be filterable ────────────────

test('every chip the UI offers maps to a filter that actually constrains', () => {
  // These are the exact ids in the Client Impact chip rows (Alerts.js and the news
  // tab in Grievances.js). If any of them stopped producing a filter, that chip
  // would silently show the unfiltered list.
  const CHIPS = ['supportive', 'opposing', 'neutral', 'unrelated', 'unscored'];
  for (const chip of CHIPS) {
    const f = buildStanceFilter({ stance: chip }, 'political');
    assert.ok(f['political.stance'], `chip "${chip}" produced no filter`);
    assert.ok(Array.isArray(f['political.stance'].$in), `chip "${chip}" produced no $in`);
    assert.ok(f['political.stance'].$in.length > 0, `chip "${chip}" produced an empty $in`);
  }
});

test('the chip labels and LABEL_TO_STANCES have not drifted apart', () => {
  // The UI hardcodes these four verdict labels; a rename on either side should fail
  // here rather than show a chip that returns nothing.
  assert.deepStrictEqual(
    Object.keys(LABEL_TO_STANCES).sort(),
    ['neutral', 'opposing', 'supportive', 'unrelated'],
  );
});
