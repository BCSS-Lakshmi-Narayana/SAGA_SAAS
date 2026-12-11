/**
 * boothVoterAccess.test.js — the two booth endpoints that were missing, and the
 * seat-scope guard that was dead (Section D / T2.4).
 *
 * WHY THIS EXISTS
 * ───────────────
 * `req.scope` was read in 10 places across `voterProfileController` (4) and
 * `leaderPopularityController` (6) and was **assigned nowhere in the codebase**.
 * Both controllers treat a falsy scope as unrestricted, so every one of those
 * guards passed unconditionally. Tenant isolation was never affected —
 * `withTenant` is independent and still fails closed — but the per-user layer on
 * top of it did nothing, and these routes serve individual electors' names,
 * relations, house numbers and ages.
 *
 * It went unnoticed because both live tenants hold admins only, who are
 * unrestricted anyway. The first seat login the Section E screen provisions
 * would have read every seat in the tenant.
 *
 * WHAT IS SPECIFIC TO THESE ENDPOINTS
 * ───────────────────────────────────
 *   A — the scope is attached, and attaching it FAILS CLOSED.
 *   B — a booth request must not guess which seat it means. Part 42 exists in
 *       every constituency, so falling back to `seats[0]` would answer with a
 *       different seat's booth and look entirely plausible.
 *   C — booth sentiment must say WHICH question it answered. There is no booth
 *       id on a grievance, so a seat-wide figure presented as a booth figure is
 *       a confident wrong answer and the two are indistinguishable without it.
 *   D — the voter list must stay cheap: indexed search, capped page size.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

/* ── A. the dead guard is alive ─────────────────────────────────────────────── */

test('A1: req.scope is actually assigned now', () => {
  const mw = read('middleware/scopeMiddleware.js');
  assert.match(mw, /const loadSeatScope = async/);
  assert.match(mw, /req\.scope = \{/);
  // In the shape its 10 readers expect, or the guards stay dead in a new way.
  assert.match(mw, /canSeeAll: userScope\.unrestricted/);
  assert.match(mw, /constituencyKeys: userScope\.keys \|\| new Set\(\)/);
  assert.match(mw, /module\.exports = \{ loadGeoScope, loadSeatScope \}/);
});

test('A2: the scope comes from constituencyScopeFor, not a second definition', () => {
  // A reimplementation of "assigned a seat" that is 99% right is worse than an
  // import — userScopeService and loadGeoScope already answer this question.
  const mw = read('middleware/scopeMiddleware.js');
  // From the declaration, NOT from the doc comment above it: that comment names
  // the very fields this asserts are absent, so including it tests the prose.
  const i = mw.indexOf('const loadSeatScope = async');
  const fn = mw.slice(i, mw.indexOf('module.exports', i));
  assert.match(fn, /await constituencyScopeFor\(req\)/);
  assert.ok(!/scope\.allowed_constituencies|scope\.allowAllConstituencies|req\.user\.allow/.test(fn),
    'loadSeatScope must not resolve the User fields itself');
});

test('A3: loadSeatScope FAILS CLOSED, unlike loadGeoScope', () => {
  // An unresolvable scope must not become "see everything" on routes that serve
  // electors' names and addresses. Refusing is recoverable; widening is not.
  const mw = read('middleware/scopeMiddleware.js');
  const i = mw.indexOf('const loadSeatScope');
  const fn = mw.slice(i, mw.indexOf('module.exports', i));
  assert.match(fn, /res\.status\(500\)/);
  assert.ok(!/next\(\)/.test(fn.slice(fn.indexOf('catch'))),
    'the catch block must refuse the request, never call next()');
});

test('A4: both affected route files attach it', () => {
  const vp = read('routes/voterProfileRoutes.js');
  // Every route in this file, not only the new ones: all four of the
  // controller's isInScope() checks were dead, including the ones on endpoints
  // that shipped months ago.
  assert.match(vp, /router\.use\(protect, loadSeatScope\)/);

  const ci = read('routes/constituencyIntelligenceRoutes.js');
  assert.equal((ci.match(/loadSeatScope,/g) || []).length, 2,
    'both leader-popularity routes must attach it');
});

test('A5: leaderPopularityController still reads it the same way', () => {
  // If its readers are ever renamed, the middleware above silently stops
  // mattering again — which is exactly how this got missed the first time.
  const src = read('controllers/leaderPopularityController.js');
  assert.match(src, /req\.scope && !req\.scope\.canSeeAll/);
  assert.match(src, /req\.scope\.constituencyKeys/);
});

/* ── B. a booth request names one seat ──────────────────────────────────────── */

test('B1: both endpoints exist and are exported', () => {
  const src = read('controllers/voterProfileController.js');
  assert.match(src, /const getBoothVoters = async \(req, res\)/);
  assert.match(src, /const getBoothSentiment = async \(req, res\)/);
  const exp = src.slice(src.lastIndexOf('module.exports'));
  for (const f of ['getBoothVoters', 'getBoothSentiment']) {
    assert.match(exp, new RegExp(f), `${f} must be exported`);
  }
});

test('B2: an AREA request REFUSES rather than picking a seat', () => {
  // getBoothLevelData falls back to seats[0] and tells the UI to show a picker.
  // A booth request cannot: part 42 exists in every seat.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const resolveBoothRequest');
  const fn = src.slice(i, src.indexOf('const GENDER_FILTER'));
  assert.match(fn, /code: 'AC_REQUIRED'/);
  assert.match(fn, /status: 400/);
  // And it lists what the caller could have asked for.
  assert.match(fn, /constituencies: seats\.map/);
  assert.ok(!/seats\[0\]/.test(fn), 'must not fall back to the first seat');
});

test('B3: a named seat outside the caller\'s scope is forbidden', () => {
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const resolveBoothRequest');
  const fn = src.slice(i, src.indexOf('const GENDER_FILTER'));
  assert.match(fn, /CONSTITUENCY_FORBIDDEN/);
  assert.match(fn, /status: 403/);
  assert.match(fn, /resolveRequestedSeats\(req, decoded\)/);
});

test('B4: the booth and its voters come from ONE roll', () => {
  // committedRollsFor honours ?year. Reading the booth summary from one year
  // and its electors from another would show a 2024 elector count beside a 2025
  // roster and look like a data-quality problem in the roll.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const resolveBoothRequest');
  const fn = src.slice(i, src.indexOf('const GENDER_FILTER'));
  assert.match(fn, /committedRollsFor\(req, \[seat\], req\.query\.year\)/);
});

test('B5: every new query is tenant-scoped', () => {
  const src = read('controllers/voterProfileController.js');
  const from = src.indexOf('const getBoothVoters');
  const body = src.slice(from);
  // Booth.findOne x2, Voter.countDocuments/find (one shared filter), Grievance base.
  for (const call of ['Booth.findOne(withTenant(req,', 'withTenant(req, { constituency_key: seat.constituency_key']) {
    assert.ok(body.includes(call), `expected a tenant-scoped call: ${call}`);
  }
  assert.ok(!/Booth\.findOne\(\{/.test(body), 'no unscoped Booth.findOne in the new handlers');
  assert.ok(!/Voter\.find\(\{/.test(body), 'no unscoped Voter.find in the new handlers');
});

/* ── C. booth sentiment says what it measured ──────────────────────────────── */

test('C1: the response reports which scope answered', () => {
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothSentiment');
  const fn = src.slice(i, src.lastIndexOf('module.exports'));
  assert.match(fn, /scope = 'locality'/);
  assert.match(fn, /scope = 'constituency'/);
  assert.match(fn, /let scope = 'none'/);
  assert.match(fn, /matched_on: matchedOn/);
});

test('C2: short locality tokens are rejected', () => {
  // 'KR' or 'New' would match posts from across the state and present them as
  // this booth's.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothSentiment');
  const fn = src.slice(i, src.lastIndexOf('module.exports'));
  assert.match(fn, /\.filter\(\(t\) => t\.length >= 4\)/);
  // Bracketed qualifiers like "(U)" are stripped, not tokenised.
  assert.match(fn, /replace\(\/\\\(\[\^\)\]\*\\\)\/g, ' '\)/);
});

test('C3: the sentiment vocabulary MATCHES the seat aggregation exactly', () => {
  // A booth sits inside a seat. If these counted sentiment differently, the
  // booth figures would contradict the seat figures shown directly above them.
  const booth = read('controllers/voterProfileController.js');
  const seat = read('controllers/constituencyIntelligenceController.js');
  const clause = "$in: ['$analysis.sentiment', ['neutral', 'moderate']]";
  assert.ok(booth.includes(clause), 'booth sentiment must union neutral+moderate');
  assert.ok(seat.includes(clause), 'the seat aggregation must still do the same');
  for (const tone of ['positive', 'negative']) {
    const c = `$eq: ['$analysis.sentiment', '${tone}']`;
    assert.ok(booth.includes(c) && seat.includes(c), `${tone} must be counted identically`);
  }
});

test('C4: a sentiment read never touches the voter roll', () => {
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothSentiment');
  const fn = src.slice(i, src.lastIndexOf('module.exports'));
  assert.ok(!/Voter\./.test(fn), 'booth sentiment must not query ~250k voter rows');
});

/* ── D. the voter list stays cheap ─────────────────────────────────────────── */

test('D1: search uses the indexed _lc twins, not $toLower', () => {
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothVoters');
  const fn = src.slice(i, src.indexOf('const aggregateBoothSentiment'));
  for (const f of ['name_lc', 'relation_lc', 'house_no_lc']) {
    assert.match(fn, new RegExp(f), `search must use ${f}`);
  }
  assert.ok(!/\$toLower/.test(fn), '$toLower cannot use an index and would scan the booth');
});

test('D2: pageSize is capped', () => {
  // A booth is ~900 electors; uncapped, one request could pull a whole seat.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothVoters');
  const fn = src.slice(i, src.indexOf('const aggregateBoothSentiment'));
  assert.match(fn, /Math\.min\(200, Math\.max\(1, Number\(req\.query\.pageSize\) \|\| 50\)\)/);
  assert.match(fn, /Math\.max\(1, Number\(req\.query\.page\) \|\| 1\)/);
});

test('D3: both the filtered and unfiltered totals are returned', () => {
  // One number labelled 'total' under an active search reads as the booth
  // shrinking rather than as the filter matching fewer rows.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothVoters');
  const fn = src.slice(i, src.indexOf('const aggregateBoothSentiment'));
  assert.match(fn, /total_unfiltered: unfiltered \|\| 0/);
  assert.match(fn, /\n\s+total,/);
});

test('D4: gender buckets partition the roll, blanks included', () => {
  // The ECI export leaves gender blank on real rows. A voter who matches none
  // of the four filters would vanish from all of them.
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const GENDER_FILTER');
  const block = src.slice(i, i + 260);
  assert.match(block, /other: \['Other', 'Unknown'\]/);
});

test('D5: booth metrics are read, never recomputed', () => {
  const src = read('controllers/voterProfileController.js');
  const i = src.indexOf('const getBoothVoters');
  const fn = src.slice(i, src.indexOf('const aggregateBoothSentiment'));
  assert.match(fn, /metrics: metrics \|\| null/);
  assert.ok(!/computeBoothMetrics/.test(fn), 'metrics are precomputed at import');
});

test('D6: the routes are mounted, most specific first', () => {
  const src = read('routes/voterProfileRoutes.js');
  const order = ['/:constituency/booths/:part/voters', '/:constituency/booths/:part/sentiment',
    '/:constituency/booths/compare', '/:constituency/booths', '/:constituency'];
  let last = -1;
  for (const r of order) {
    // Anchored on the router.get call. A bare `'/:constituency'` search also
    // hits the file's header comment, which explains this very ordering rule.
    const at = src.indexOf(`router.get('${r}'`);
    assert.ok(at > 0, `${r} must be mounted`);
    assert.ok(at > last, `${r} is declared out of order — Express would capture it earlier`);
    last = at;
  }
});
