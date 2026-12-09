/**
 * brief.test.js — the Intelligence Brief's frontend contracts.
 *
 * WHAT IS COVERED AND WHAT IS NOT
 * ────────────────────────────────
 * `lib/politicalReports.js` and the pure helpers in `lib/briefReport.js` are covered
 * here. They are where this feature can be silently wrong: a report builder that drops a
 * caveat, escapes nothing, or prints a missing figure as zero produces a document that
 * looks finished and says something untrue — and it gets forwarded to people who cannot
 * ask how the number was made.
 *
 * The React components (IntelligenceBrief.jsx, BriefExportDialog.jsx) are NOT covered.
 * This app has no jest/jsdom suite, and standing one up for two screens is a bigger
 * change than the feature. They are exercised by hand.
 *
 * Run with:  npm run test:brief
 *
 * Same loader as tests/sentimentLabels.test.js: the module under test is ESM, so it is
 * transpiled with the @babel/core already in node_modules and run under `node --test`.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

/** Transpile and load one ESM module from src/, with `stubs` standing in for its imports. */
const load = (relative, stubs = {}) => {
  const babel = require('@babel/core');
  const file = path.resolve(__dirname, '../src', relative);
  const code = babel.transformSync(fs.readFileSync(file, 'utf8'), {
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
    configFile: false,
    babelrc: false,
  }).code;
  const m = new Module(file);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));

  /**
   * Stub by intercepting require on this module only. `lib/briefReport.js` imports a
   * configured axios client; loading it for a test of `safeFilename` would build an HTTP
   * client against an env var that is not set here, and the test would be about axios.
   */
  const realRequire = m.require.bind(m);
  m.require = (request) => (
    Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : realRequire(request)
  );
  m._compile(code, file);
  return m.exports;
};

const R = load('lib/politicalReports.js');

/** A recorder for the api calls briefReport would make. */
const makeApiStub = () => {
  const calls = [];
  return {
    calls,
    stub: {
      /**
       * Babel compiles `import api from './api'` to an interop call that unwraps
       * `.default` only when `__esModule` is set. Without it the stub gets wrapped a
       * second time and every call lands on `_api.default.default`.
       */
      __esModule: true,
      default: {
        get: async (url, cfg) => { calls.push(['get', url, cfg]); return { data: { ok: true } }; },
        post: async (url, body, cfg) => { calls.push(['post', url, body, cfg]); return { data: {} }; },
      },
    },
  };
};

/* ════════════════════════════════════════════════════════════════════════════════════
   a payload shaped like the real one
   ════════════════════════════════════════════════════════════════════════════════════ */

const tally = (o = {}) => ({
  total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0, inferred: 0,
  net: null, took_side: 0, measured: 0, ...o,
});

const basePayload = (over = {}) => ({
  report: 'leader',
  generated_at: '2026-12-09T00:00:00.000Z',
  window: { days: 30, from: '2026-11-09T18:30:00.000Z', to: '2026-12-09T18:29:59.999Z', custom: false },
  principal: {
    name: 'A Leader', title: 'Party President', party: 'Example Party',
    state: 'Telangana', in_power: false, entity_key: 'leader',
  },
  subject: { kind: 'all', name: 'A Leader' },
  scope: { kind: 'state' },
  voice: {
    counts: { organic: 400, ours: 20, opposition: 10, news: 5 },
    organic_share: 92,
    registry: { handles: 12, names: 20, entities_with_handles: 8, client_in_power: false, usable: true },
  },
  headline: {
    total_items: 500, mentions: 435, articles: 60, alerts: 5,
    public: tally({ total: 400, supportive: 120, opposing: 180, neutral: 90, unrelated: 10, net: -20, took_side: 300, measured: 400 }),
    press: tally({ total: 60, supportive: 20, opposing: 25, neutral: 15, net: -11, took_side: 45, measured: 60 }),
    analysed_share: 100, confident: true, min_confident: 40,
  },
  trend: {
    net: { current: -20, previous: -5, delta: -15, comparable: true, reason: null, floor: 10 },
    volume: { current: 400, previous: 320, change_pct: 25, comparable: true, reason: null, floor: 10 },
    press: { current: -11, previous: -8, delta: -3, comparable: true, reason: null, floor: 10 },
  },
  timeline: [
    { day: '2026-12-01', total: 10, supportive: 4, opposing: 6, neutral: 0, unrelated: 0, net: -20 },
    { day: '2026-12-02', total: 2, supportive: 0, opposing: 0, neutral: 2, unrelated: 0, net: null },
    { day: '2026-12-03', total: 8, supportive: 6, opposing: 2, neutral: 0, unrelated: 0, net: 50 },
  ],
  issues: [
    {
      topic: 'Water supply', total: 90, supportive: 10, opposing: 70, neutral: 10, unrelated: 0,
      prev_total: 60, took_side: 80, net: -75, change_pct: 50,
      prev_net: -20, delta: -55, delta_confident: true,
      our_posts: 2, opposition_posts: 18,
      comparable: true, reason: null, floor: 10,
      top_posts: [{
        url: 'https://example.test/9', platform: 'x', handle: 'citizen',
        text: 'no water for a week', label: 'opposing', inferred: false,
        engagement: 450, district: 'Karimnagar', posted_at: '2026-12-03T06:00:00.000Z',
      }],
    },
  ],
  issue_min: 10,
  districts: [{
    district: 'Karimnagar', news: 20, social: 5, news_adverse: 12, social_adverse: 3,
    news_scored: 17, social_scored: 4, total: 25, adverse: 15, scored: 21, pressure: 71,
  }],
  geo_coverage: { news_with_district: 49, news_total: 60, social_with_district: 132, social_total: 400, news_pct: 82, social_pct: 33, leads: 'news' },
  media: {
    net: -11,
    outlets: [{ outlet: 'Example News', total: 20, supportive: 5, opposing: 12, neutral: 3, unrelated: 0, net: -41 }],
    categories: [{ category: 'Civic', total: 15, supportive: 2, opposing: 10, neutral: 3, unrelated: 0, net: -67 }],
    tally: tally({ total: 60 }),
  },
  /**
   * BOTH names, because both reach the report builders.
   *
   * The dashboard payload calls this `alerts_panel`; both report endpoints rename it to
   * `alerts`. The builders read either, and carrying both here is what proves it — for a
   * while they read only the first and every exported report said "no alert was raised"
   * over a window that had them.
   */
  alerts_panel: {
    total: 5, open: 3, by_risk: { high: 2, medium: 1, low: 1, unset: 1 },
    by_type: [{ type: 'velocity', total: 3 }], stance: tally({ total: 5 }), needs_review: 1,
  },
  alerts: {
    total: 5, open: 3, by_risk: { high: 2, medium: 1, low: 1, unset: 1 },
    by_type: [{ type: 'velocity', total: 3 }], stance: tally({ total: 5 }), needs_review: 1,
  },
  leaders: [
    { name: 'A Leader', entity_key: 'leader', alignment: 'ally', role: 'president', rostered: true, total: 200, supportive: 60, opposing: 120, neutral: 20, unrelated: 0, net: -33, confident: true },
    { name: 'Someone Unrostered', entity_key: null, alignment: null, role: null, rostered: false, total: 12, supportive: 6, opposing: 4, neutral: 2, unrelated: 0, net: 20, confident: true },
  ],
  spreading: [{ url: 'https://example.test/1', platform: 'x', handle: 'citizen', text: 'water has not come for a week', engagement: 450, label: 'opposing', topic: 'Water supply', posted_at: '2026-12-03T06:00:00.000Z' }],
  /**
   * evidence is an OBJECT and action/action_source are always present — this is the shape
   * briefController actually returns, pinned by tests/brief/briefTenancy.test.js on the
   * backend side. An earlier version of this fixture said evidence was a string, both
   * renderers were built to match the fixture, and the page crashed on every real brief.
   * If you change this shape, change it because the backend changed.
   */
  findings: [{
    kind: 'issue',
    key: 'issue:Water supply',
    severity: 'serious',
    impact: 62,
    topic: 'Water supply',
    headline: 'Water supply: 88% of those taking a side are against us',
    metric: '70',
    unit: 'opposing posts',
    detail: '70 opposing against 10 supportive. Recurring in the criticism: tanker, ward.',
    themes: [{ term: 'tanker', posts: 31 }, { term: 'ward', posts: 12 }],
    quotes: ['no water for a week and no tanker either'],
    districts: ['Karimnagar'],
    evidence: {
      topic: 'Water supply', total: 90, opposing: 70, supportive: 10, net: -75,
      reach: 4200, opposition_posts: 18, our_posts: 2,
      // The advice service's own names for the same counts, carried on every row.
      pro: 10, anti: 70, opposition: 18, ours: 2,
    },
    link: { page: 'mentions', topic: 'Water supply', stance: 'opposing' },
    action: 'Read the 70 opposing posts on Water supply and establish whether one department owns the complaint.',
    action_source: 'template',
    action_generatable: true,
  }],
  advice: { requested: false, enabled: false, generated: 0 },
  counts: {
    public: 400, prev_public: 320, public_total: 435, prev_public_total: 350,
    press: 60, prev_press: 48, alerts: 5, earliest_seen: '2026-06-01T00:00:00.000Z',
    comparable: true, reason: null, floor: 10,
  },
  combined: tally({
    total: 465, supportive: 142, opposing: 208, neutral: 105, unrelated: 10,
    net: -19, took_side: 350, measured: 465,
  }),
  by_source: {
    public: { label: 'Public posts', organic_only: true, total: 400, supportive: 120, opposing: 180, neutral: 90, unrelated: 10, inferred: 0, measured: 400, took_side: 300, net: -20, analysed_share: 100 },
    press: { label: 'News articles', total: 60, supportive: 20, opposing: 25, neutral: 15, unrelated: 0, inferred: 0, measured: 60, took_side: 45, net: -11, analysed_share: 100 },
    alerts: { label: 'Alerts', total: 5, supportive: 0, opposing: 4, neutral: 1, unrelated: 0, inferred: 0, measured: 5, took_side: 4, net: -100, analysed_share: 100, risk: { high: 2, medium: 1, low: 1 }, hostile: 3, untriaged: 2 },
  },
  coverage: {
    mentions: 435, articles: 60, alerts: 5,
    public_analysed_pct: 100, press_analysed_pct: 100, topic_pct: 74,
    social_district_pct: 33, news_district_pct: 82, needs_review: 2,
  },
  issue_tracking: [
    {
      topic: 'Water supply', total: 90,
      early_net: -40, late_net: -75, early_scored: 30, late_scored: 50,
      movement: -35, measurable: true, direction: 'worsening',
      our_posts_early: 2, our_posts_late: 0,
      opposition_posts_early: 6, opposition_posts_late: 12, min_per_half: 5,
    },
    {
      topic: 'Roads', total: 40,
      early_net: null, late_net: 20, early_scored: 1, late_scored: 20,
      movement: null, measurable: false, direction: 'unknown',
      our_posts_early: 0, our_posts_late: 1,
      opposition_posts_early: 0, opposition_posts_late: 0, min_per_half: 5,
    },
  ],
  issue_quotes: {
    'Water supply': [{
      url: 'https://example.test/9', platform: 'x', handle: 'citizen',
      text: 'no water for a week and no tanker either', label: 'opposing', inferred: false,
      engagement: 450, district: 'Karimnagar', posted_at: '2026-12-03T06:00:00.000Z',
    }],
  },
  topic_timeline: {
    'Water supply': [
      { day: '2026-12-01', total: 6, supportive: 1, opposing: 5, neutral: 0, unrelated: 0, net: -67 },
      { day: '2026-12-02', total: 2, supportive: 0, opposing: 0, neutral: 2, unrelated: 0, net: null },
      { day: '2026-12-03', total: 8, supportive: 1, opposing: 7, neutral: 0, unrelated: 0, net: -75 },
    ],
  },
  narrative: {
    press: { label: 'News articles', total: 60, supportive: 20, opposing: 25, neutral: 15, unrelated: 0, inferred: 0, measured: 60, took_side: 45, net: -11, analysed_share: 100 },
    public: { label: 'Public posts', organic_only: true, total: 400, supportive: 120, opposing: 180, neutral: 90, unrelated: 10, inferred: 0, measured: 400, took_side: 300, net: -20, analysed_share: 100 },
    gap: 9, comparable: true, direction: 'aligned',
    outlets: [{ outlet: 'Example News', total: 20, supportive: 5, opposing: 12, neutral: 3, unrelated: 0, net: -41 }],
    categories: [{ category: 'Civic', total: 15, supportive: 2, opposing: 10, neutral: 3, unrelated: 0, net: -67 }],
  },
  threats: {
    total: 5, hostile: 3, high_risk: 2, legal_ready: 1, policy_ready: 1, untriaged: 2,
    by_risk: { critical: 0, high: 2, medium: 1, low: 1, neutral: 0, unset: 1 },
    by_intent: [{ intent: 'incitement', total: 2 }, { intent: 'defamation', total: 1 }],
  },
  principal_sentiment: {
    name: 'A Leader', found: true, entity_key: 'leader', alignment: 'ally',
    role: 'president', rostered: true, is_party: false, entity_type: 'person',
    total: 200, supportive: 60, opposing: 120, neutral: 20, unrelated: 0,
    net: -33, took_side: 180, prev_total: 150, prev_net: -10, net_change: -23,
    confident: true,
    topics: [{ topic: 'Water supply', total: 90, supportive: 10, opposing: 70, net: -75 }],
  },
  ministers: [{
    name: 'A Colleague', entity_key: 'deputy', alignment: 'ally', role: 'deputy',
    rostered: true, is_party: false, entity_type: 'person',
    total: 40, supportive: 8, opposing: 24, neutral: 8, unrelated: 0,
    net: -50, took_side: 32, prev_total: 30, prev_net: -20, net_change: -30, confident: true,
  }],
  opposition_leaders: [{
    name: 'A Rival', entity_key: 'rival', alignment: 'opposition', role: 'president',
    rostered: true, is_party: false, entity_type: 'person',
    total: 30, supportive: 4, opposing: 20, neutral: 6, unrelated: 0,
    net: -67, took_side: 24, prev_total: 0, prev_net: null, net_change: null, confident: true,
  }],
  party: {
    name: 'Example Party', found: true, entity_key: 'ourparty', alignment: 'ally',
    role: null, rostered: true, is_party: true, entity_type: 'party',
    total: 25, supportive: 10, opposing: 12, neutral: 3, unrelated: 0,
    net: -9, took_side: 22, prev_total: 20, prev_net: 0, net_change: -9, confident: true,
    rivals: [{
      name: 'Rival Party', entity_key: 'rivalparty', alignment: 'opposition',
      rostered: true, is_party: true, entity_type: 'party',
      total: 18, supportive: 2, opposing: 14, neutral: 2, unrelated: 0,
      net: -75, took_side: 16, prev_total: 0, prev_net: null, net_change: null, confident: true,
    }],
  },
  leader_profile: null,
  modules: [
    { label: 'Events', available: true, configured: true, total: 40, in_window: 6 },
    { label: 'Campaign suggestions', available: false, configured: true, total: 0, in_window: 0, error: 'collection missing' },
  ],
  recent_mentions: [{ url: 'https://example.test/2', platform: 'x', handle: 'citizen2', display_name: 'C2', voice: 'organic', text: 'a recent post', label: 'opposing', inferred: true, needs_review: true, topic: 'Water supply', district: 'Karimnagar', engagement: 3, posted_at: '2026-12-08T06:00:00.000Z' }],
  recent_news: [{ url: 'https://example.test/3', title: 'Headline', outlet: 'Example News', label: 'neutral', inferred: false, needs_review: false, category: 'Civic', district: null, published_at: '2026-12-08T06:00:00.000Z' }],
  min_confident: 40,
  evidence: {
    organic_total: 400,
    quotes: [{
      topic: 'Water supply', total: 90,
      quotes: [{ text: 'no water for a week', handle: 'citizen', label: 'opposing', rationale: 'blames the administration', engagement: 450, district: 'Karimnagar', url: 'https://example.test/1', posted_at: '2026-12-03T06:00:00.000Z' }],
    }],
    drivers: {
      supporting: [{ handle: 'fan', display_name: 'Fan', supportive: 9, opposing: 0, engagement: 120, posts: 9, net: 100 }],
      criticising: [{ handle: 'critic', display_name: 'Critic', supportive: 0, opposing: 14, engagement: 900, posts: 14, net: -100 }],
    },
    emotion: [{ emotion: 'anger', total: 150, share: 38 }],
    languages: [{ language: 'telugu', total: 260 }],
  },
  ...over,
});

/* ════════════════════════════════════════════════════════════════════════════════════
   1. escaping — the one that is a security bug, not a display bug
   ════════════════════════════════════════════════════════════════════════════════════ */

test('escapes markup in scraped text, so a post cannot inject into the document', () => {
  const html = R.buildPerceptionReport(basePayload({
    spreading: [{
      url: 'https://example.test/x', platform: 'x', handle: 'a"b',
      text: '<script>alert(1)</script><img src=x onerror=alert(2)>',
      engagement: 10, label: 'opposing', topic: null, posted_at: '2026-12-03T06:00:00.000Z',
    }],
  }));
  /**
   * What matters is that no TAG survives — `onerror=alert(2)` as escaped text is inert,
   * because the `<img` that would have carried it is now `&lt;img`. Asserting the string
   * is absent entirely would be asserting that esc() deletes content, which it must not.
   */
  assert.ok(!/<script/i.test(html), 'a script tag survived into the document');
  assert.ok(!/<img/i.test(html), 'an img tag survived into the document');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'text was not escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'), 'the tag was not escaped');
  // The handle had a quote in it; it must not be able to close an attribute.
  assert.ok(html.includes('a&quot;b'), 'a quote in a handle was not escaped');
});

test('escapes every field a scraper fills, not just post text', () => {
  const html = R.buildPerceptionReport(basePayload({
    media: {
      net: 0,
      outlets: [{ outlet: '<b>Outlet</b>', total: 1, supportive: 1, opposing: 0, neutral: 0, unrelated: 0, net: 100 }],
      categories: [], tally: tally(),
    },
    districts: [{ district: '<i>Nowhere</i>', news: 1, social: 0, news_adverse: 0, social_adverse: 0, total: 1, adverse: 0 }],
    leaders: [{ name: '<u>Name</u>', rostered: false, alignment: null, total: 5, supportive: 1, opposing: 1, neutral: 3, unrelated: 0, net: 0, confident: false }],
  }));
  for (const raw of ['<b>Outlet</b>', '<i>Nowhere</i>', '<u>Name</u>']) {
    assert.ok(!html.includes(raw), `${raw} was not escaped`);
  }
});

test('the title is escaped too — it comes from tenant config, not from us', () => {
  const html = R.buildPerceptionReport(basePayload({
    principal: { name: '</title><script>x</script>', title: null, party: null, state: null, in_power: true },
  }));
  assert.ok(!html.includes('</title><script>'), 'escaped the <title> element');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   2. a missing figure is never printed as a good one  (RULE 2)
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a null net score says so instead of printing 0', () => {
  const p = basePayload();
  p.headline.public = tally({ total: 30, neutral: 30, net: null, took_side: 0, measured: 30 });
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('no sided posts'), 'a null net was not explained');
});

test('a non-comparable change prints the reason, never a dash or 0%', () => {
  const p = basePayload();
  p.trend.volume = { current: 4, previous: 0, change_pct: null, comparable: false, reason: 'no_previous_data', floor: 10 };
  p.trend.net = { current: -20, previous: null, delta: null, comparable: false, reason: 'low_volume', floor: 10 };
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('nothing in the previous period'), 'no_previous_data was not stated');
  assert.ok(html.includes('too few posts to compare'), 'low_volume was not stated');
  assert.ok(!html.includes('>0%<'), 'a non-comparable change rendered as 0%');
});

test('an issue whose comparison is not meaningful says why', () => {
  const p = basePayload();
  p.issues[0] = { ...p.issues[0], change_pct: null, comparable: false, reason: 'baseline_building' };
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('previous period too thin to compare'));
});

test('an unavailable module is marked, not shown as zero', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('not available'), 'an unavailable module was not called out');
  assert.ok(html.includes('collection missing'), 'the reason was dropped');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   3. the caveats reach the document
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an unusable voice registry is stated at the front of the report', () => {
  const p = basePayload();
  p.voice.registry = { ...p.voice.registry, handles: 2, usable: false };
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('How to read this report'), 'the caveat section is missing');
  assert.ok(html.includes('cannot be reliably separated from the public'));
  // Before the figures, not after them.
  assert.ok(html.indexOf('How to read this report') < html.indexOf('Where things stand'));
});

test('a partly-scored window says what share was actually scored', () => {
  const p = basePayload();
  p.headline.analysed_share = 41;
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('41% of public posts in this window were actually scored'));
});

test('volume below the confidence floor is stated', () => {
  const p = basePayload();
  p.headline.confident = false;
  p.headline.public = tally({ total: 12, supportive: 5, opposing: 7, net: -17, took_side: 12, measured: 12 });
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('below the confidence floor'));
});

test('a clean window gets no caveat box — it is not boilerplate', () => {
  const p = basePayload();
  // geo_coverage always produces a caveat, so drop it to test the empty case.
  p.geo_coverage = null;
  const html = R.buildPerceptionReport(p);
  assert.ok(!html.includes('How to read this report'),
    'a caveat box appeared with nothing to caveat');
});

test('the district map says which source leads it', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('district map is news-led'));
  assert.ok(html.includes('82%') && html.includes('33%'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   3b. findings: the evidence object, and the action line
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an evidence OBJECT is rendered as readable pairs, never as [object Object]', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(!html.includes('[object Object]'),
    'evidence was stringified instead of being formatted');
  assert.ok(html.includes('topic') && html.includes('Water supply'));
  assert.ok(html.includes('opposing') && html.includes('70'));
});

test('every evidence shape the backend produces survives rendering', () => {
  /**
   * The exact objects briefController builds, one per finding key. If any of them can
   * produce "[object Object]" or throw, a tenant whose window happens to trip that
   * finding gets a broken document — and which finding fires is data-dependent, so it
   * would not show up in a single manual check.
   */
  const SHAPES = [
    { key: 'voice_registry_empty', evidence: { handles: 2 } },
    { key: 'mostly_unscored', evidence: { inferred: 40, total: 70 } },
    { key: 'weak_geography', evidence: { news_pct: 12, social_pct: 4 } },
    { key: 'issue:Water', evidence: { topic: 'Water', total: 90, opposing: 70, supportive: 10, net: -75, reach: 4200 } },
    { key: 'coverage:Jobs', evidence: { topic: 'Jobs', opposition_posts: 24, our_posts: 2, net: -5 } },
    { key: 'working:Roads', evidence: { topic: 'Roads', supportive: 40, opposing: 5, net: 78 } },
    { key: 'district:Karimnagar', evidence: { district: 'Karimnagar', adverse: 12, news: 20, social: 5, pressure: 71 } },
    { key: 'press_public_gap', evidence: { public: -20, press: 30, gap: 50 } },
    { key: 'leader:A Leader', evidence: { leader: 'A Leader', total: 200, opposing: 120, net: -33 } },
    { key: 'outlet:Example News', evidence: { outlet: 'Example News', total: 20, opposing: 12, net: -41 } },
    { key: 'velocity:u', evidence: { engagement: 450, url: 'https://example.test/1', handle: 'citizen' } },
    { key: 'threat_actionable', evidence: { total: 5, hostile: 3, legal_ready: 1, policy_ready: 1, untriaged: 2 } },
  ];
  const p = basePayload({
    findings: SHAPES.map((sh, i) => ({
      ...sh, severity: 'warning', impact: 20 - i, headline: `Finding ${i}`, detail: 'detail',
      themes: [], quotes: [],
      action: 'do the thing', action_source: 'template', link: { page: 'mentions' },
    })),
  });
  const html = R.buildPerceptionReport(p);
  assert.ok(!html.includes('[object Object]'));
  /**
   * Compared against the FORMATTED value, because that is what a reader sees. Numbers go
   * through en-IN grouping, so 4200 renders as "4,200" — asserting on the raw digits
   * would pass for small numbers and fail for large ones, which is the worst of both.
   */
  const shown = (v) => (typeof v === 'number' ? v.toLocaleString('en-IN') : String(v));
  // The advice service's aliases for counts already shown under their own names — the
  // document deliberately prints each count once.
  const ALIASES = new Set(['pro', 'anti', 'opposition', 'ours']);
  for (const sh of SHAPES) {
    for (const [k, v] of Object.entries(sh.evidence)) {
      if (k === 'url' || ALIASES.has(k)) continue;
      assert.ok(html.includes(shown(v)),
        `${sh.key}: evidence value ${k}=${v} did not reach the document`);
    }
  }
});

test('an empty evidence object prints nothing rather than an empty row', () => {
  const p = basePayload({
    findings: [{ key: 'no_public_data', severity: 'caveat', headline: 'T', detail: 'D',
      evidence: {}, action: 'check collection', action_source: 'template' }],
  });
  const html = R.buildPerceptionReport(p);
  assert.ok(!html.includes('<div class="e"></div>'));
  assert.ok(html.includes('check collection'));
});

test('the action line is printed and labelled', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('Do this'));
  assert.ok(html.includes('Read the 70 opposing posts'));
});

test('a generated action is marked as generated; a written one is not', () => {
  const written = R.buildPerceptionReport(basePayload());
  assert.ok(!written.includes('written by the assistant'),
    'a template action was labelled as generated');

  const p = basePayload();
  p.findings[0] = { ...p.findings[0], action_source: 'model', action: 'Order a tanker schedule for the two worst wards this week.' };
  const generated = R.buildPerceptionReport(p);
  assert.ok(generated.includes('written by the assistant'),
    'a model-written line was presented as a system conclusion');
  assert.ok(/only[\s\S]{0,40}action sentences are written/.test(generated),
    'the document does not say what was generated and what was measured');
});

test('a finding with no action still renders', () => {
  const p = basePayload();
  p.findings[0] = { ...p.findings[0], action: null, action_source: 'template' };
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('88% of those taking a side are against us'));
  assert.ok(!html.includes('Do this'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   4. the timeline does not invent a trend through a gap
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a day with no sided post breaks the line rather than reading as zero', () => {
  const html = R.buildPerceptionReport(basePayload());
  const polylines = (html.match(/<polyline /g) || []).length;
  assert.strictEqual(polylines, 0,
    'three days with a gap in the middle left no run of two scored days, '
    + 'so there should be no polyline at all');
  assert.ok(html.includes('1 day in this window had no post that took a side'));
});

test('consecutive scored days are joined, and a gap splits the runs', () => {
  const p = basePayload();
  p.timeline = [
    { day: '2026-12-01', net: -20 }, { day: '2026-12-02', net: -10 },
    { day: '2026-12-03', net: null },
    { day: '2026-12-04', net: 10 }, { day: '2026-12-05', net: 20 },
  ];
  const html = R.buildPerceptionReport(p);
  assert.strictEqual((html.match(/<polyline /g) || []).length, 2,
    'the gap should split the line into two runs');
});

test('a one-day window says there is not enough to draw instead of drawing a dot', () => {
  const p = basePayload();
  p.timeline = [{ day: '2026-12-01', net: -20 }];
  const html = R.buildPerceptionReport(p);
  assert.ok(html.includes('Not enough days in this window to draw a trend'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   5. the three documents are actually different
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the executive brief carries no quote appendix', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('What stands out'));
  assert.ok(!html.includes('In their own words'), 'the short report grew a quote section');
  assert.ok(!html.includes('Who is driving it'));
});

test('the perception report carries the evidence', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('In their own words'));
  assert.ok(html.includes('no water for a week'));
  assert.ok(html.includes('blames the administration'), 'the stance rationale was dropped');
  assert.ok(html.includes('Who is driving it'));
  assert.ok(html.includes('@critic'));
});

test('the leader brief benchmarks and the others do not', () => {
  const p = basePayload({
    report: 'politician',
    subject: { kind: 'leader', name: 'A Leader' },
    benchmark: {
      subject: { name: 'A Leader', total: 200, supportive: 60, opposing: 120, neutral: 20, unrelated: 0, net: -33 },
      peers: [
        { name: 'Peer One', total: 80, supportive: 50, opposing: 20, neutral: 10, unrelated: 0, net: 43 },
        { name: 'Peer Two', total: 60, supportive: 20, opposing: 30, neutral: 10, unrelated: 0, net: -20 },
      ],
      peer_count: 2, median_net: -20, comparable: true, reason: null, side: 'ally',
    },
  });
  const politician = R.buildPoliticianReport(p);
  assert.ok(politician.includes('Against peers'));
  assert.ok(politician.includes('Peer One'));
  assert.ok(!R.buildExecutiveReport(p).includes('Against peers'));
});

test('a benchmark with too few peers still prints the subject it is about', () => {
  const p = basePayload({
    report: 'politician',
    subject: { kind: 'leader', name: 'A Leader' },
    benchmark: {
      subject: { name: 'A Leader', total: 200, supportive: 60, opposing: 120, neutral: 20, unrelated: 0, net: -33 },
      peers: [], peer_count: 0, median_net: null, comparable: false,
      reason: 'not enough peers above the volume floor', side: 'ally',
    },
  });
  const html = R.buildPoliticianReport(p);
  assert.ok(html.includes('Not enough comparable peers'));
  assert.ok(html.includes('(subject)'), "the subject's own figure was withheld");
  assert.ok(html.includes('-33'), "the subject's net score was withheld");
});

test('buildReport dispatches on the payload, not on what was asked for', () => {
  const exec = R.buildReport(basePayload({ report: 'executive' }));
  assert.ok(!exec.includes('In their own words'), 'report=executive did not get the short doc');
  const leader = R.buildReport(basePayload({ report: 'leader' }));
  assert.ok(leader.includes('In their own words'));
  // An unrecognised type must still produce a document rather than throwing.
  const unknown = R.buildReport(basePayload({ report: 'something-else' }));
  assert.ok(unknown.startsWith('<!DOCTYPE html>'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   6. the document is self-contained and prints Indic text
   ════════════════════════════════════════════════════════════════════════════════════ */

test('no report fetches anything over the network', () => {
  for (const build of [R.buildPerceptionReport, R.buildExecutiveReport, R.buildPoliticianReport]) {
    const html = build(basePayload());
    assert.ok(!/<script/i.test(html), 'a script tag would not execute and must not be there');
    assert.ok(!/https?:\/\/[^"']*\.(?:css|js|woff2?|ttf)/i.test(html),
      'the document references an external asset the PDF renderer will block');
    assert.ok(!/@import/i.test(html), 'an @import would be blocked and silently drop styling');
  }
});

test('the font stack names the Indic families, not just Inter', () => {
  const html = R.buildPerceptionReport(basePayload());
  for (const family of ['Noto Sans Telugu', 'Noto Sans Kannada', 'Noto Sans Devanagari']) {
    assert.ok(html.includes(family), `${family} is not named, so it would print as boxes`);
  }
});

/**
 * The one cross-boundary guard in this file.
 *
 * The backend embeds the @font-face rules; this document names the families. Each half is
 * individually correct and tested, and the pair can still be broken: a face embedded
 * under a name nothing references prints as boxes while every other test passes. The only
 * way to catch that is to compare the two, so this reaches across to the backend module —
 * which imports nothing but fs and path, so there is no dependency to resolve.
 *
 * Skipped rather than failed when the backend is not beside the frontend, so a frontend-only
 * checkout still runs the rest of the suite.
 */
test('every family the backend embeds is named by the document', (t) => {
  let fontFaceCss;
  try {
    ({ fontFaceCss } = require(path.resolve(__dirname, '../../backend/src/utils/pdfFonts')));
  } catch {
    t.skip('backend/src/utils/pdfFonts.js not reachable from here');
    return;
  }
  const declared = [...new Set(
    [...fontFaceCss().matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1]),
  )];
  assert.ok(declared.length >= 2, 'no font families were declared, so this proves nothing');
  for (const family of declared) {
    assert.ok(R.REPORT_FONT_STACK.includes(family),
      `the backend embeds "${family}" but no report names it, so it will never be used`);
  }
});

test('Telugu text survives into the document unmangled', () => {
  const telugu = 'నీటి సరఫరా లేదు';
  const p = basePayload();
  p.evidence.quotes[0].quotes[0].text = telugu;
  assert.ok(R.buildPerceptionReport(p).includes(telugu));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   7. ONE VERDICT, and the inferred mark
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an inferred verdict is marked where it is shown', () => {
  const html = R.buildPerceptionReport(basePayload());
  // recent_mentions[0] is inferred: true
  assert.ok(html.includes('class="inf"'), 'an inferred verdict was shown as if it were scored');
});

test('each row carries one verdict chip, never a stance and a tone together', () => {
  const p = basePayload();
  p.spreading = [{ url: null, platform: 'x', handle: 'h', text: 'one post', engagement: 11, label: 'opposing', topic: null, posted_at: '2026-12-03T06:00:00.000Z' }];
  const html = R.buildPoliticianReport(p);
  const row = html.slice(html.indexOf('one post') - 400, html.indexOf('one post') + 400);
  assert.strictEqual((row.match(/class="chip"/g) || []).length, 1,
    'a row rendered more than one verdict chip');
});

test('an unrostered leader is not given a side', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('not on roster'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   8. empty states say which kind of empty they are
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an empty window produces a document rather than throwing', () => {
  const empty = {
    report: 'leader',
    window: { days: 7, from: '2026-12-02T18:30:00.000Z', to: '2026-12-09T18:29:59.999Z', custom: false },
    principal: { name: null, title: null, party: null, state: null, in_power: false },
    headline: { total_items: 0, mentions: 0, articles: 0, alerts: 0, public: tally(), press: tally(), analysed_share: null, confident: false, min_confident: 40 },
    trend: {}, timeline: [], issues: [], issue_min: 3, districts: [], media: {},
    alerts_panel: {}, leaders: [], spreading: [], findings: [], modules: [],
    recent_mentions: [], recent_news: [], voice: {},
  };
  const html = R.buildPerceptionReport(empty);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('Subject not configured'), 'an unconfigured principal was not stated');
  assert.ok(html.includes('No issue reached the reporting floor'));
  assert.ok(html.includes('No article in this window'));
});

test('a completely absent payload does not throw', () => {
  assert.ok(R.buildReport(undefined).startsWith('<!DOCTYPE html>'));
  assert.ok(R.buildReport({}).startsWith('<!DOCTYPE html>'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   9. briefReport.js — the pure helpers
   ════════════════════════════════════════════════════════════════════════════════════ */

const B = load('lib/briefReport.js', { './api': makeApiStub().stub });

test('the workbook carries the tables, with the caveats as the first sheet', () => {
  const sheets = B.briefToSheets(basePayload());
  const names = sheets.map((x) => x.name);
  assert.equal(names[0], 'Read me first', 'the caveats must not be the sheet nobody opens');
  for (const expected of ['Findings', 'Issues', 'Districts', 'Outlets', 'Leaders', 'By day']) {
    assert.ok(names.includes(expected), `missing sheet: ${expected}`);
  }
  const issues = sheets.find((x) => x.name === 'Issues').rows;
  assert.equal(issues[0].Issue, 'Water supply');
  assert.equal(issues[0].Net, -75);
});

test('a day with no sided post is blank in the workbook, never 0', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'By day').rows;
  const gap = rows.find((r) => r.Day === '2026-12-02');
  assert.equal(gap.Net, '', 'a null net became 0, which reads as neutral opinion');
});

test('a non-comparable issue carries the reason instead of a number', () => {
  const p = basePayload();
  p.issues[0] = { ...p.issues[0], comparable: false, reason: 'low_volume', change_pct: null };
  const row = B.briefToSheets(p).find((x) => x.name === 'Issues').rows[0];
  assert.equal(row['Change %'], '');
  assert.equal(row['Not comparable because'], 'low_volume');
});

test('the workbook says how much of the window was scored and whether voices separate', () => {
  const p = basePayload();
  p.headline.analysed_share = 41;
  p.voice.registry = { ...p.voice.registry, handles: 2, usable: false };
  const rows = B.briefToSheets(p)[0].rows;
  const find = (item) => rows.find((r) => r.Item === item)?.Value;
  assert.equal(find('Share of window actually scored'), '41%');
  assert.match(String(find('Own accounts separable from the public')), /^NO/);
});

test('an evidence object reaches the workbook readable, not as [object Object]', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Findings').rows;
  assert.ok(!JSON.stringify(rows).includes('[object Object]'));
  assert.match(rows[0].Evidence, /topic Water supply/);
  assert.equal(rows[0]['Action written by'], 'template');
});

test('briefToSheets survives an empty or absent payload', () => {
  for (const input of [undefined, {}, { findings: [], issues: [] }]) {
    const sheets = B.briefToSheets(input);
    assert.ok(Array.isArray(sheets));
    assert.equal(sheets[0].name, 'Read me first');
  }
});

test('safeFilename strips what a filesystem would reject', () => {
  assert.strictEqual(B.safeFilename('brief/leader: A Name'), 'brief-leader-A-Name');
  assert.strictEqual(B.safeFilename('../../etc/passwd'), 'etc-passwd');
  assert.strictEqual(B.safeFilename(''), 'report');
  assert.strictEqual(B.safeFilename(null), 'report');
  assert.strictEqual(B.safeFilename('---'), 'report');
  assert.ok(B.safeFilename('x'.repeat(400)).length <= 120);
});

test('safeFilename keeps a path separator out of the download name', () => {
  for (const bad of ['a/b', 'a\\b', 'a:b', 'a\u0000b']) {
    const out = B.safeFilename(bad);
    assert.ok(!/[/\\:\u0000]/.test(out), `${JSON.stringify(bad)} produced ${out}`);
  }
});

test('eachDay covers an inclusive range and refuses to run away', () => {
  assert.deepStrictEqual(B.eachDay('2026-12-01', '2026-12-03'),
    ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepStrictEqual(B.eachDay('2026-12-01', '2026-12-01'), ['2026-12-01']);
  // Backwards range yields nothing rather than looping forever.
  assert.deepStrictEqual(B.eachDay('2026-12-03', '2026-12-01'), []);
  assert.strictEqual(B.eachDay('2020-01-01', '2026-12-01').length, 62, 'the cap did not hold');
});

test('eachDay crosses a month and a year boundary', () => {
  assert.deepStrictEqual(B.eachDay('2026-12-30', '2027-01-02'),
    ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});

test('fetchReportData sends the type for the political endpoint only', async () => {
  const a = makeApiStub();
  const Bi = load('lib/briefReport.js', { './api': a.stub });
  await Bi.fetchReportData('leader', { days: 30, leader: 'X' });
  await Bi.fetchReportData('executive', { days: 30 });
  assert.strictEqual(a.calls[0][1], '/brief/leader-report');
  assert.deepStrictEqual(a.calls[0][2].params, { days: 30, leader: 'X' });
  assert.strictEqual(a.calls[1][1], '/brief/political-report');
  assert.strictEqual(a.calls[1][2].params.type, 'executive');
});

test('a PDF request that comes back as JSON is reported, not saved as a .pdf', async () => {
  const failing = {
    __esModule: true,
    default: {
      get: async () => ({ data: {} }),
      post: async () => ({
        data: { type: 'application/json', text: async () => JSON.stringify({ message: 'render failed: no chrome' }) },
      }),
    },
  };
  const Bi = load('lib/briefReport.js', { './api': failing });
  await assert.rejects(
    () => Bi.downloadBriefPdf('<html></html>', 'x'),
    /render failed: no chrome/,
    'an error payload would have been downloaded with a .pdf extension',
  );
});

test('a PDF error blob that is not JSON still raises rather than downloading', async () => {
  const failing = {
    __esModule: true,
    default: {
      get: async () => ({ data: {} }),
      post: async () => ({ data: { type: 'application/json', text: async () => 'not json at all' } }),
    },
  };
  const Bi = load('lib/briefReport.js', { './api': failing });
  await assert.rejects(() => Bi.downloadBriefPdf('<html></html>', 'x'), /PDF render failed/);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   THE FIXTURE AGAINST THE REAL PAYLOAD
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * The backend's actual buildBrief output, captured from its two-tenant test harness.
 *
 * This file's `basePayload` is hand-written, which is convenient for testing edges and
 * is exactly how `evidence` came to be described as a string while the backend returned
 * an object — both renderers were then built to match the fixture, and the page crashed
 * on every real brief. The two tests below make that drift a failure instead of a
 * surprise.
 */
const CAPTURED = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'fixtures/briefPayload.json'), 'utf8'),
);

test('the hand-written fixture carries every section the backend returns', () => {
  const mine = basePayload();
  /**
   * Fields this fixture deliberately leaves out, with the reason.
   *
   *   · the first group  — added or renamed by the report endpoints, so a dashboard
   *                        payload does not have them
   *   · the second group — request echoes and selector options: they populate the export
   *                        DIALOG, never the export, so no report builder reads them
   */
  const NOT_DESCRIBED = new Set([
    'report', 'generated_at', 'subject', 'evidence', 'alerts', 'benchmark',
    'leader', 'handle', 'available_leaders', 'available_handles',
  ]);
  const missing = Object.keys(CAPTURED).filter((k) => !(k in mine) && !NOT_DESCRIBED.has(k));
  assert.deepEqual(missing, [],
    `the backend returns these and the fixture does not describe them: ${missing.join(', ')}`);
});

test('the fixture describes findings with the backend\'s own field names', () => {
  const f = CAPTURED.findings[0];
  assert.ok(f, 'the captured payload should carry at least one finding');
  const mine = basePayload().findings[0];
  for (const key of ['kind', 'key', 'severity', 'impact', 'headline', 'detail', 'metric',
    'unit', 'themes', 'quotes', 'evidence', 'link', 'action', 'action_source',
    'action_generatable']) {
    assert.ok(key in f, `the backend no longer returns finding.${key}`);
    assert.ok(key in mine, `the fixture does not describe finding.${key}`);
  }
  assert.equal(typeof f.evidence, 'object', 'evidence is an OBJECT — see the note above');
  assert.ok(Array.isArray(f.themes));
  assert.ok(Array.isArray(f.quotes));
});

test('every report builds from the real captured payload without throwing', () => {
  // The hand-written fixture is a description of the contract; this is the contract.
  for (const [name, build] of Object.entries(R.BUILDERS)) {
    const html = build({ ...CAPTURED, report: name });
    assert.ok(html.startsWith('<!DOCTYPE html>'), `${name} did not produce a document`);
    assert.ok(!html.includes('[object Object]'), `${name} printed [object Object]`);
    assert.ok(!html.includes('undefined'), `${name} printed the word "undefined"`);
    assert.ok(!html.includes('NaN'), `${name} printed NaN`);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   THE SECTIONS PORTED FOR CLONE PARITY
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the alerts section reports the alerts under either field name', () => {
  /**
   * The bug this pins: the builders read `d.alerts_panel`, every report endpoint renames
   * it to `alerts`, so every exported report printed "No alert was raised in this window"
   * over a window that had five. A false statement that looks like a quiet week.
   */
  const fromReport = R.buildExecutiveReport({
    ...basePayload(), alerts_panel: undefined,
  });
  assert.ok(!fromReport.includes('No alert was raised'),
    'the report payload names this `alerts` and the section must read it');
  assert.ok(fromReport.includes('Still open'));

  const fromDashboard = R.buildExecutiveReport({ ...basePayload(), alerts: undefined });
  assert.ok(!fromDashboard.includes('No alert was raised'),
    'the dashboard payload names this `alerts_panel` and the section must read that too');
});

test('issue rows carry share of voice, and mark being out-posted', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(/We posted/.test(html));
  assert.ok(/They posted/.test(html));
  // 18 against our 2 — the larger number is emphasised so it is not lost in the row.
  assert.ok(html.includes('<strong>18</strong>'),
    'being out-posted on an issue must be marked, not just printed');
  assert.ok(/one place in this report where our own publishing is counted/.test(html),
    'the report must say why our own posts are counted in this one column');
});

test('issue tracking says "not enough scored" instead of "holding"', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('not enough scored'),
    'an unmeasurable issue must not be reported as steady');
  assert.ok(html.includes('worsening'));
  // The share-of-voice arrows for each half.
  assert.ok(/6\s*&rarr;\s*12|6 → 12/.test(html),
    'the per-half share of voice must reach the document');
});

test('a movement claim with no baseline prints no number', () => {
  const p = basePayload();
  p.issue_tracking = [{
    topic: 'Roads', total: 40, early_net: null, late_net: 20,
    early_scored: 0, late_scored: 20, movement: null, measurable: false,
    direction: 'unknown', our_posts_early: 0, our_posts_late: 0,
    opposition_posts_early: 0, opposition_posts_late: 0, min_per_half: 5,
  }];
  const html = R.buildExecutiveReport(p);
  assert.ok(!/<strong>[+-]?0<\/strong>/.test(html),
    'an unmeasurable movement must not be rendered as zero');
});

test('the streams section labels the roll-up as mixed evidence', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('All three together'));
  assert.ok(html.includes('organic only'), 'the public row must say what it excludes');
  assert.ok(/is NOT the headline figure/.test(html),
    'a roll-up across different kinds of evidence must say so');
});

test('the narrative section explains the gap rather than only printing it', () => {
  const kinder = R.buildPerceptionReport({
    ...basePayload(),
    narrative: { ...basePayload().narrative, direction: 'press_kinder', gap: 40 },
  });
  assert.ok(/kinder to us/.test(kinder));

  const harder = R.buildPerceptionReport({
    ...basePayload(),
    narrative: { ...basePayload().narrative, direction: 'press_harder', gap: -40 },
  });
  assert.ok(/harder on us/.test(harder));

  const unknown = R.buildPerceptionReport({
    ...basePayload(),
    narrative: { ...basePayload().narrative, comparable: false, gap: null, direction: 'unknown' },
  });
  assert.ok(/Not comparable/.test(unknown));
  assert.ok(/Not enough on one side/.test(unknown));
});

test('the threat section keeps intent and risk level apart', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('Hostile intent stated'));
  assert.ok(html.includes('High or critical risk'));
  assert.ok(html.includes('Never triaged'));
  assert.ok(html.includes('incitement'));
  assert.ok(/different findings/.test(html),
    'the report must say why the two are not averaged');
});

test('the roster section names the principal and never lists a party as a colleague', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('the brief&#39;s subject') || html.includes("the brief's subject"));
  assert.ok(html.includes('A Colleague'));
  assert.ok(html.includes('A Rival'));
  assert.ok(html.includes('Example Party'));
  assert.ok(html.includes('Rival Party'));
  assert.ok(/never inferred\s+from a party name/.test(html),
    'the report must state that sides come from the roster');
});

test('a leader with no baseline is shown as having none, not as unchanged', () => {
  const html = R.buildExecutiveReport(basePayload());
  assert.ok(html.includes('no baseline'),
    'a leader absent from the previous period must not read as a flat line');
});

test('a principal the window never mentioned says so', () => {
  const p = basePayload();
  p.principal_sentiment = { ...p.principal_sentiment, found: false };
  const html = R.buildExecutiveReport(p);
  assert.ok(/not the same as nothing\s+adverse being said/.test(html),
    'an absent principal must not read as a clean one');
});

test('the issue quote section carries only criticism', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('The sharpest criticism, by issue'));
  assert.ok(html.includes('no water for a week and no tanker either'));
  assert.ok(/Opposing posts only/.test(html));
});

test('the coverage section closes every report and states the denominators', () => {
  for (const build of [R.buildPerceptionReport, R.buildExecutiveReport, R.buildPoliticianReport]) {
    const html = build(basePayload());
    assert.ok(html.includes('How much of this window we can actually see'),
      'a report without its denominators can be quoted without them');
    assert.ok(html.includes('Public posts carrying a topic'));
  }
});

test('a finding\'s metric, themes and quotes all reach the document', () => {
  const html = R.buildPerceptionReport(basePayload());
  assert.ok(html.includes('opposing posts'), 'the metric unit is missing');
  assert.ok(html.includes('tanker'), 'a recurring theme is missing');
  assert.ok(html.includes('no water for a week and no tanker either'),
    'the quote behind the finding is missing');
});

test('findings are ordered caveat, then by impact, then good', () => {
  const p = basePayload({
    findings: [
      { key: 'g', severity: 'good', impact: 0, headline: 'Good', detail: 'd', evidence: {}, themes: [], quotes: [] },
      { key: 'w', severity: 'warning', impact: 20, headline: 'Warn', detail: 'd', evidence: {}, themes: [], quotes: [] },
      { key: 'c', severity: 'caveat', impact: 0, headline: 'Caveat', detail: 'd', evidence: {}, themes: [], quotes: [] },
      { key: 's', severity: 'critical', impact: 90, headline: 'Crit', detail: 'd', evidence: {}, themes: [], quotes: [] },
    ],
  });
  const html = R.buildPerceptionReport(p);
  const order = ['Caveat', 'Crit', 'Warn', 'Good'].map((t) => html.indexOf(`>${t}`));
  assert.deepEqual(order, [...order].sort((a, b) => a - b),
    'a report that opens on good news reads as a report with no bad news');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   10. the workbook carries the ported sections too
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the workbook carries every section the page shows', () => {
  const names = B.briefToSheets(basePayload()).map((x) => x.name);
  for (const expected of ['Read me first', 'Findings', 'Issues', 'Issue movement',
    'Criticism', 'Sources', 'Roster', 'Threats', 'Districts', 'Outlets', 'Leaders',
    'By day', 'Travelling']) {
    assert.ok(names.includes(expected), `missing sheet: ${expected}`);
  }
});

test('every sheet name fits what Excel accepts', () => {
  /**
   * Excel truncates a sheet name past 31 characters and refuses the characters
   * : \\ / ? * [ ]. A workbook that silently loses a sheet name is a workbook the user
   * opens to find two tabs called the same thing.
   */
  const sheets = B.briefToSheets(basePayload());
  const seen = new Set();
  for (const s of sheets) {
    assert.ok(s.name.length <= 31, `"${s.name}" is ${s.name.length} characters`);
    assert.equal(/[\\/:?*[\]]/.test(s.name), false, `"${s.name}" has a character Excel rejects`);
    assert.equal(seen.has(s.name), false, `duplicate sheet name "${s.name}"`);
    seen.add(s.name);
    assert.ok(Array.isArray(s.rows), `"${s.name}" has no rows array`);
  }
});

test('issue rows carry share of voice and a blank where there is no baseline', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Issues').rows;
  assert.equal(rows[0]['We posted'], 2);
  assert.equal(rows[0]['They posted'], 18);
  assert.equal(rows[0]['Net change'], -55);

  const p = basePayload();
  p.issues[0] = { ...p.issues[0], delta: -55, delta_confident: false };
  const unsure = B.briefToSheets(p).find((x) => x.name === 'Issues').rows[0];
  assert.equal(unsure['Net change'], '',
    'a movement too thinly scored to rely on must not be a sortable number');
});

test('issue movement is blank, not "stable", when the halves cannot be compared', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Issue movement').rows;
  const worse = rows.find((r) => r.Issue === 'Water supply');
  assert.equal(worse.Direction, 'worsening');
  assert.equal(worse.Movement, -35);
  assert.equal(worse['They posted second half'], 12);

  const unknown = rows.find((r) => r.Issue === 'Roads');
  assert.equal(unknown.Direction, '',
    'a filled-in direction gets sorted and charted as though it were measured');
  assert.equal(unknown.Movement, '');
  assert.match(unknown['Not measurable because'], /fewer than 5 scored/);
});

test('the sources sheet labels the roll-up and never presents it as the headline', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Sources').rows;
  assert.equal(rows[0].Source, 'Public posts');
  assert.equal(rows[0]['Organic only'], 'yes');
  const rollup = rows.find((r) => /All three together/.test(r.Source));
  assert.ok(rollup, 'the roll-up row is missing');
  assert.match(rollup.Source, /NOT the headline/);
});

test('the roster sheet groups people and parties and marks which is which', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Roster').rows;
  const groups = rows.map((r) => r.Group);
  assert.ok(groups.includes('Principal'));
  assert.ok(groups.includes('Our side'));
  assert.ok(groups.includes('Opposition'));
  assert.ok(groups.includes('Our party'));
  assert.ok(groups.includes('Rival party'));
  for (const r of rows) {
    assert.ok(['person', 'party'].includes(r.Kind), `"${r.Name}" has Kind "${r.Kind}"`);
  }
  // A party must never be filed under a people group.
  for (const r of rows.filter((x) => x.Group === 'Our side' || x.Group === 'Opposition')) {
    assert.equal(r.Kind, 'person', `${r.Name} is a party filed as a colleague`);
  }
  const noBaseline = rows.find((r) => r.Name === 'A Rival');
  assert.equal(noBaseline['Net change'], '',
    'a leader with no previous period must not read as unchanged');
});

test('the threats sheet keeps intent and risk level as separate rows', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Threats').rows;
  const get = (m) => rows.find((r) => r.Measure === m);
  assert.equal(get('Hostile intent stated').Value, 3);
  assert.equal(get('High or critical risk').Value, 2);
  assert.equal(get('Never triaged').Value, 2);
  assert.ok(rows.some((r) => r.Measure === 'Intent: incitement'));
  assert.match(get('High or critical risk').Note, /different finding from intent/);
});

test('the criticism sheet carries only opposing posts, with the issue beside each', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Criticism').rows;
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.equal(r.Verdict, 'opposing');
    assert.ok(r.Issue, 'a quote without its issue is unusable in a spreadsheet');
  }
});

test('finding rows carry the metric, the recurring words and the quotes', () => {
  const rows = B.briefToSheets(basePayload()).find((x) => x.name === 'Findings').rows;
  assert.equal(rows[0].Finding, 'Water supply: 88% of those taking a side are against us');
  assert.equal(rows[0].Metric, '70 opposing posts');
  assert.match(rows[0]['Recurring words'], /tanker \(31\)/);
  assert.match(rows[0].Quotes, /no water for a week/);
  assert.equal(rows[0].Kind, 'issue');
  assert.equal(rows[0].Impact, 62);
  // The advice service's aliases duplicate counts already present — printing both would
  // show the same two numbers twice under four labels.
  assert.equal(/\bpro 10\b/.test(rows[0].Evidence), false);
  assert.equal(/\banti 70\b/.test(rows[0].Evidence), false);
  assert.match(rows[0].Evidence, /opposing 70/);
});

test('the read-me sheet states the new denominators too', () => {
  const rows = B.briefToSheets(basePayload())[0].rows;
  const find = (item) => String(rows.find((r) => r.Item === item)?.Value ?? '');
  assert.match(find('Public posts carrying a topic'), /^74%/);
  assert.match(find('Oldest post held for this tenant'), /2026-06-01/);
  assert.equal(find('Items still flagged for review'), '2');
});

test('the workbook builds from the real captured payload', () => {
  // The same contract check the report builders get: the hand-written fixture describes
  // the payload, the captured one IS the payload.
  const sheets = B.briefToSheets(CAPTURED);
  assert.ok(!JSON.stringify(sheets).includes('[object Object]'));
  for (const s of sheets) {
    assert.ok(s.name.length <= 31);
    assert.ok(Array.isArray(s.rows));
  }
});
