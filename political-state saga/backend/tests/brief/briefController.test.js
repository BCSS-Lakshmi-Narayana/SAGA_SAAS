/**
 * briefController — the window maths and the honesty guards.
 *
 * The ranked recommendations have their own module and their own suite; see
 * tests/brief/recommendations.test.js.
 *
 * Everything tested here is PURE: no DB, no LLM, no network. That is deliberate — the
 * guards below are the difference between a brief that is trusted and one that flatters,
 * and they must be provable without a database to stand them up.
 *
 *     node --test tests/brief/briefController.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  resolveWindow, netScore, comparability, changePct, tally,
  engagementOf, dayKey, MIN_CONFIDENT, BASELINE_RATIO,
} = require('../../src/controllers/briefController');
const { getGrievanceStance, getNewsStance } = require('../../src/services/stance/labels');

/* ════════════════════════════════════════════════════════════════════════════════════
 * A. THE WINDOW
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('a single-day range covers the whole day, not zero seconds', () => {
  // "1 Oct to 1 Oct" must not come back empty. An empty result reads as a quiet day
  // rather than a bad query, which is the likeliest way a day-by-day export goes wrong.
  const w = resolveWindow({ from: '2026-10-01', to: '2026-10-01' });
  assert.equal(w.custom, true);
  assert.equal(w.from.toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(w.to.toISOString(), '2026-10-01T23:59:59.999Z');
  assert.ok(w.to > w.from);
});

test('the previous window is the same LENGTH, immediately before', () => {
  const w = resolveWindow({ from: '2026-10-10', to: '2026-10-19' });
  const cur = w.to - w.from;
  const prev = w.from - w.prevFrom;
  assert.equal(prev, cur, 'a comparison must be like-for-like');
  assert.ok(w.prevFrom < w.from);
});

test('a rolling window defaults to 30 days and is clamped', () => {
  assert.equal(resolveWindow({}).days, 30);
  assert.equal(resolveWindow({ days: '7' }).days, 7);
  assert.equal(resolveWindow({ days: '99999' }).days, 365, 'clamped at the top');
  assert.equal(resolveWindow({ days: '0' }).days, 30, 'zero is not a window');
  assert.equal(resolveWindow({ days: '-5' }).days, 30);
  assert.equal(resolveWindow({ days: 'abc' }).days, 30);
});

test('a reversed or half-given range falls back to the rolling window', () => {
  // `to` before `from` is a caller error; honouring it would return nothing at all.
  assert.equal(resolveWindow({ from: '2026-10-10', to: '2026-10-01' }).custom, false);
  assert.equal(resolveWindow({ from: '2026-10-01' }).custom, false);
  assert.equal(resolveWindow({ to: '2026-10-01' }).custom, false);
});

test('dayKey buckets by IST calendar day, matching the evidence links', () => {
  /**
   * IST is UTC+5:30, so an IST day begins at 18:30 UTC the previous day. Getting this
   * wrong makes a figure and the list it links to disagree by a few hours — the figure
   * counts a post the linked list does not show, or the reverse.
   *
   * The boundary is pinned exactly, because "about half past six" is where an
   * off-by-one-day bug hides.
   */
  assert.equal(dayKey('2026-10-01T18:29:59.999Z'), '2026-10-01', 'one ms before IST midnight');
  assert.equal(dayKey('2026-10-01T18:30:00.000Z'), '2026-10-02', 'IST midnight exactly');
  assert.equal(dayKey('2026-10-01T18:45:00.000Z'), '2026-10-02');
  assert.equal(dayKey('2026-10-01T17:00:00.000Z'), '2026-10-01');
  assert.equal(dayKey('not a date'), null);
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * B. NET SCORE — over the rows that took a side
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('net score ignores the neutral pile', () => {
  // The brief reports support against opposition, so a swing in neutral must not move it.
  assert.equal(netScore(7, 3), 40);
  assert.equal(netScore(3, 7), -40);
  assert.equal(netScore(5, 5), 0);
  assert.equal(netScore(10, 0), 100);
  assert.equal(netScore(0, 10), -100);
});

test('net score is null — not zero — when nobody took a side', () => {
  // "no opinion expressed" and "evenly split" are different facts, and 0 states the
  // second. A dashboard printing 0 for an empty window claims a balance it never saw.
  assert.equal(netScore(0, 0), null);
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * C. THE HONESTY GUARDS
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('small samples get no trend', () => {
  const c = comparability(5, 2);
  assert.equal(c.comparable, false);
  assert.equal(c.reason, 'low_volume');
  assert.equal(changePct(5, 2, c), null, 'and no percentage is produced');
});

test('baseline building is reported, not printed as a percentage', () => {
  // The clone's own example: a previous window holding almost nothing yields +2164%,
  // which measures when collection started, not what the public did.
  const c = comparability(100, 2);
  assert.equal(c.comparable, false);
  assert.equal(c.reason, 'baseline_building');
  assert.equal(changePct(100, 2, c), null);
});

test('the baseline threshold is the declared ratio, and either side of it behaves', () => {
  const cur = 100;
  const justUnder = Math.floor(cur * BASELINE_RATIO) - 1;   // ramping up
  const justOver = Math.ceil(cur * BASELINE_RATIO) + 1;     // enough history
  assert.equal(comparability(cur, justUnder).reason, 'baseline_building');
  assert.equal(comparability(cur, justOver).comparable, true);
});

test('a zero previous window is called out rather than treated as a 100% rise', () => {
  const c = comparability(50, 0);
  assert.equal(c.comparable, false);
  assert.equal(c.reason, 'no_previous_data');
  assert.equal(changePct(50, 0, c), null, 'dividing by zero must not reach the page');
});

test('a real comparison produces a real percentage', () => {
  const c = comparability(120, 100);
  assert.equal(c.comparable, true);
  assert.equal(c.reason, null);
  assert.equal(changePct(120, 100, c), 20);
  assert.equal(changePct(80, 100, c), -20);
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * D. TALLY — labels come from labels.js, never re-derived here
 * ════════════════════════════════════════════════════════════════════════════════════ */

const mention = (stance, client) => ({ analysis: { stance, client_sentiment: client } });

test('tally counts by the same labels the screen shows', () => {
  const t = tally([
    mention('pro_client'),
    mention('pro_client_indirect'),
    mention('anti_client'),
    mention('neutral'),
    mention('unrelated'),
  ], getGrievanceStance);

  assert.equal(t.total, 5);
  assert.equal(t.supportive, 2, 'both pro_client forms are supportive');
  assert.equal(t.opposing, 1);
  assert.equal(t.neutral, 1);
  assert.equal(t.unrelated, 1);
  assert.equal(t.took_side, 3);
  assert.equal(t.net, netScore(2, 1));
});

test('tally separates measured from inferred, so a panel can say how much is real', () => {
  const t = tally([
    mention('anti_client'),            // a stored verdict
    mention(null, 'negative'),         // inferred from a client sentiment
    mention(null, null),               // nothing at all
  ], getGrievanceStance);

  assert.equal(t.total, 3);
  assert.equal(t.inferred, 2);
  assert.equal(t.measured, 1);
});

test('an unanalysed row is never counted as supportive', () => {
  // RULE 2. A missing value is not good news, and an empty window must not read green.
  const t = tally([mention(null, null), mention(null, null)], getGrievanceStance);
  assert.equal(t.supportive, 0);
  assert.equal(t.neutral, 2);
  assert.equal(t.net, null);
});

test('tally works for news through its own reader', () => {
  const t = tally([
    { analysis: { stance: 'pro_client' } },
    { analysis: { stance: '' } },      // the stored default for news
  ], getNewsStance);
  assert.equal(t.supportive, 1);
  assert.equal(t.inferred, 1, "news stores '' rather than null and it must still be inferred");
});

test('engagementOf sums the four public signals and tolerates missing ones', () => {
  assert.equal(engagementOf({ likes: 1, retweets: 2, replies: 3, quotes: 4 }), 10);
  assert.equal(engagementOf({ likes: 5 }), 5);
  assert.equal(engagementOf(null), 0);
  assert.equal(engagementOf(undefined), 0);
  // `views` is deliberately excluded: it is orders of magnitude larger than the others
  // and would make every ranking a view count.
  assert.equal(engagementOf({ views: 10000 }), 0);
});

test('MIN_CONFIDENT is exported so the UI states the floor rather than hiding it', () => {
  assert.equal(typeof MIN_CONFIDENT, 'number');
  assert.ok(MIN_CONFIDENT > 0);
});
