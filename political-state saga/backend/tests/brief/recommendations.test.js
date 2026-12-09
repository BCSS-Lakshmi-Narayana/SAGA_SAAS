/**
 * recommendations — the scanning engine behind the brief's ranked findings.
 *
 * Everything here is PURE: no DB, no LLM, no network. The engine was written that way on
 * purpose, because the properties below are the difference between a brief that is
 * trusted and one that flatters, and they must be provable without standing a database
 * up to do it.
 *
 * What is actually asserted:
 *   · it SCANS — more issues in means more findings out, which a fixed rule list cannot do
 *   · RANKING is computed from the data, not from the order the scanners run in
 *   · caveats lead, good news sinks
 *   · a theme comes from the criticism, in whichever script it was written in
 *   · nothing claims a verdict the row counts do not support
 *
 *     node --test tests/brief/recommendations.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildRecommendations, themesOf, tokenise, impactOf, severityFor, engagementOf,
} = require('../../src/services/brief/recommendations');
const { LABELS } = require('../../src/services/stance/labels');

/* ── fixtures ───────────────────────────────────────────────────────────────────── */

/** One organic post. `n` makes the text unique per post where that matters. */
const post = (over = {}) => ({
  _label: LABELS.OPPOSING,
  _voice: 'organic',
  content: { text: 'the water supply has failed again in our ward' },
  analysis: { topic: 'Water Supply' },
  engagement: { likes: 5, retweets: 2, replies: 1, quotes: 0 },
  detected_location: { district: 'Guntur' },
  ...over,
});

const issue = (over = {}) => ({
  topic: 'Water Supply',
  total: 60, supportive: 6, opposing: 40, neutral: 14, unrelated: 0,
  took_side: 46, net: -74, prev_net: null, delta: null, delta_confident: false,
  our_posts: 0, opposition_posts: 0,
  ...over,
});

const base = (over = {}) => ({
  issues: [],
  issueTracking: [],
  districts: [],
  ourLeaders: [],
  oppositionLeaders: [],
  outlets: [],
  threats: {
    total: 0, hostile: 0, high_risk: 0, legal_ready: 0, policy_ready: 0,
    untriaged: 0, by_risk: {}, by_intent: [],
  },
  spreading: [],
  organic: [],
  pub: {
    total: 200, supportive: 60, opposing: 40, neutral: 100, unrelated: 0,
    inferred: 0, measured: 200, took_side: 100, net: 20,
  },
  press: {
    total: 50, supportive: 10, opposing: 10, neutral: 30, unrelated: 0,
    inferred: 0, measured: 50, took_side: 20, net: 0,
  },
  voiceRegistry: { usable: true, handles: 20 },
  geoCoverage: { news_pct: 80, social_pct: 50 },
  clientInPower: true,
  minConfident: 40,
  ...over,
});

const keys = (rows) => rows.map((r) => r.key);
const kinds = (rows) => rows.map((r) => r.kind);

/* ════════════════════════════════════════════════════════════════════════════════════
 * A. IT SCANS — the property a rule list cannot have
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('every adverse issue produces its own finding, not just the worst one', () => {
  /**
   * THE REASON THIS MODULE EXISTS.
   *
   * The version before it reported ONE issue — whichever scored worst — because it was a
   * single `if`. Three issues the public has turned against us is three things the office
   * has to answer, and a brief that mentions one of them has hidden two.
   */
  const topics = ['Water Supply', 'Roads', 'Power Cuts'];
  const rows = buildRecommendations(base({
    issues: topics.map((t) => issue({ topic: t })),
    organic: topics.flatMap((t) => Array.from({ length: 10 }, () => post({
      analysis: { topic: t },
    }))),
  }));
  const found = rows.filter((r) => r.kind === 'issue').map((r) => r.topic);
  assert.deepEqual([...found].sort(), [...topics].sort());
});

test('more entities in means more findings out, across every scanner', () => {
  const one = buildRecommendations(base({ issues: [issue()] }));
  const many = buildRecommendations(base({
    issues: [issue(), issue({ topic: 'Roads' })],
    districts: [
      { district: 'Guntur', news: 20, social: 10, news_adverse: 12, social_adverse: 6, scored: 20, pressure: 90 },
      { district: 'Krishna', news: 15, social: 5, news_adverse: 8, social_adverse: 2, scored: 14, pressure: 71 },
    ],
    outlets: [{ outlet: 'Daily A', total: 10, supportive: 1, opposing: 8, net: -78 }],
    ourLeaders: [{ name: 'Minister A', total: 30, supportive: 3, opposing: 20, net: -74 }],
  }));
  assert.ok(many.length > one.length + 3, 'each new entity must be able to earn its own row');
  assert.ok(kinds(many).includes('district'));
  assert.ok(kinds(many).includes('outlet'));
  assert.ok(kinds(many).includes('leader'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * B. RANKING IS COMPUTED
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('the issue with more adverse weight outranks the one declared first', () => {
  /**
   * Order must follow the numbers. A rule list ranks by which `if` was written first, so
   * the small issue beats the large one forever and nobody can see why.
   */
  const rows = buildRecommendations(base({
    issues: [
      issue({ topic: 'Small', total: 12, supportive: 2, opposing: 8, took_side: 10, net: -60 }),
      issue({ topic: 'Large', total: 120, supportive: 10, opposing: 90, took_side: 100, net: -80 }),
    ],
  })).filter((r) => r.kind === 'issue');
  assert.equal(rows[0].topic, 'Large');
  assert.ok(rows[0].impact > rows[1].impact);
});

test('reach lifts a finding but is capped, so a viral handful cannot outrank the public', () => {
  const viral = buildRecommendations(base({
    issues: [issue({ topic: 'Viral', total: 12, supportive: 1, opposing: 8, took_side: 9, net: -78 })],
    organic: Array.from({ length: 8 }, () => post({
      analysis: { topic: 'Viral' },
      engagement: { likes: 500000, retweets: 0, replies: 0, quotes: 0 },
    })),
  })).find((r) => r.kind === 'issue');

  const broad = buildRecommendations(base({
    issues: [issue({ topic: 'Broad', total: 300, supportive: 20, opposing: 200, took_side: 220, net: -82 })],
  })).find((r) => r.kind === 'issue');

  assert.ok(broad.impact > viral.impact,
    'half a million engagements on 8 posts must not outweigh 200 people');
});

test('caveats lead and good news sinks, whatever their impact score', () => {
  const rows = buildRecommendations(base({
    voiceRegistry: { usable: false, handles: 1 },
    geoCoverage: { news_pct: 5, social_pct: 3 },
    issues: [
      issue({ topic: 'Bad' }),
      issue({
        topic: 'Welfare', total: 60, supportive: 50, opposing: 4, neutral: 6,
        took_side: 54, net: 85,
      }),
    ],
  }));
  assert.equal(rows[0].severity, 'caveat', 'a caveat qualifies everything under it');
  assert.equal(rows[rows.length - 1].severity, 'good',
    'a brief opening with good news reads as a brief with no bad news');
});

test('severity is derived from impact, with no gaps between the bands', () => {
  assert.equal(severityFor(100), 'critical');
  assert.equal(severityFor(80), 'critical');
  assert.equal(severityFor(79), 'serious');
  assert.equal(severityFor(40), 'serious');
  assert.equal(severityFor(39), 'warning');
  assert.equal(severityFor(15), 'warning');
  assert.equal(severityFor(14), 'info');
  assert.equal(severityFor(0), 'info');
});

test('impact rises with volume, with one-sidedness, and with spread', () => {
  const b = impactOf({ adverse: 20, share: 0.5, reach: 0 });
  assert.ok(impactOf({ adverse: 40, share: 0.5, reach: 0 }) > b, 'more adverse posts');
  assert.ok(impactOf({ adverse: 20, share: 0.9, reach: 0 }) > b, 'more one-sided');
  assert.ok(impactOf({ adverse: 20, share: 0.5, reach: 4000 }) > b, 'travelling further');
  assert.ok(impactOf({ adverse: 20, share: 0.5, reach: 0, rising: true }) > b, 'worsening');
  // The cap, stated as a test so raising it is a deliberate act.
  assert.equal(
    impactOf({ adverse: 0, share: 0, reach: 1e9 }),
    impactOf({ adverse: 0, share: 0, reach: 4200 }),
    'reach stops contributing past the cap',
  );
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * C. HONESTY GUARDS
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('an empty window is reported as empty, and nothing else is reported at all', () => {
  /**
   * RULE 2. No data is not good news. And once the window is empty every other figure
   * is empty too, so returning early is the only honest answer — a district table built
   * from nothing reads as a calm district.
   */
  const rows = buildRecommendations(base({
    pub: {
      total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
      inferred: 0, measured: 0, took_side: 0, net: null,
    },
    issues: [issue()],
    districts: [{ district: 'Guntur', news: 9, social: 9, news_adverse: 9, social_adverse: 0, scored: 9, pressure: 100 }],
  }));
  assert.deepEqual(keys(rows), ['no_public_data']);
  assert.equal(rows[0].severity, 'caveat');
});

test('an empty voice registry is reported first, because every figure depends on it', () => {
  const rows = buildRecommendations(base({
    voiceRegistry: { usable: false, handles: 1 },
    issues: [issue()],
  }));
  assert.equal(rows[0].key, 'voice_registry_empty');
  assert.match(rows[0].detail, /1 handle/);
});

test('a mostly-unscored window says so rather than presenting the split', () => {
  const rows = buildRecommendations(base({
    pub: {
      total: 200, supportive: 10, opposing: 10, neutral: 20, unrelated: 0,
      inferred: 160, measured: 40, took_side: 20, net: 0,
    },
  }));
  const f = rows.find((r) => r.key === 'mostly_unscored');
  assert.ok(f, 'a window that was not analysed must say so');
  assert.match(f.detail, /160 of 200/);
  assert.equal(f.severity, 'caveat');
});

test('an issue nobody took a side on cannot be called a problem', () => {
  // 4 opposing of 400 collected is not an issue; it is four posts.
  const rows = buildRecommendations(base({
    issues: [issue({
      topic: 'Quiet', total: 400, supportive: 2, opposing: 4, neutral: 394,
      took_side: 6, net: -33,
    })],
  }));
  assert.equal(kinds(rows).includes('issue'), false);
});

test('an issue the public is evenly split on is not called adverse', () => {
  const rows = buildRecommendations(base({
    issues: [issue({
      topic: 'Even', total: 60, supportive: 25, opposing: 25, neutral: 10,
      took_side: 50, net: 0,
    })],
  }));
  assert.equal(kinds(rows).includes('issue'), false, '50/50 is not "against us"');
});

test('a press/public gap needs both sides scored before it is a finding', () => {
  const thin = buildRecommendations(base({
    press: {
      total: 4, supportive: 0, opposing: 3, neutral: 1, unrelated: 0,
      inferred: 0, measured: 4, took_side: 3, net: -100,
    },
  }));
  assert.equal(keys(thin).includes('press_public_gap'), false,
    'a 120-point gap drawn from 3 articles is arithmetic, not a narrative');

  const real = buildRecommendations(base({
    press: {
      total: 60, supportive: 4, opposing: 40, neutral: 16, unrelated: 0,
      inferred: 0, measured: 60, took_side: 44, net: -82,
    },
  }));
  const f = real.find((r) => r.key === 'press_public_gap');
  assert.ok(f);
  assert.match(f.headline, /harder on us/, 'the gap must say which way round it is');
});

test('the press/public finding names the kinder side correctly', () => {
  const pressKinder = buildRecommendations(base({
    pub: {
      total: 200, supportive: 10, opposing: 90, neutral: 100, unrelated: 0,
      inferred: 0, measured: 200, took_side: 100, net: -80,
    },
    press: {
      total: 60, supportive: 30, opposing: 14, neutral: 16, unrelated: 0,
      inferred: 0, measured: 60, took_side: 44, net: 36,
    },
  })).find((r) => r.key === 'press_public_gap');
  assert.match(pressKinder.headline, /kinder to us/);
});

test('weak geography is stated rather than left for the reader to infer', () => {
  const weak = buildRecommendations(base({ geoCoverage: { news_pct: 10, social_pct: 5 } }));
  assert.ok(keys(weak).includes('weak_geography'));
  const fine = buildRecommendations(base());
  assert.equal(keys(fine).includes('weak_geography'), false);
});

test('good news needs real supportive volume behind it', () => {
  const thin = buildRecommendations(base({
    issues: [issue({
      topic: 'Welfare', total: 8, supportive: 3, opposing: 0, neutral: 5,
      took_side: 3, net: 100,
    })],
  }));
  assert.equal(kinds(thin).includes('working'), false, 'three posts is not a win');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * D. SHARE OF VOICE — the read sentiment cannot produce
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('an issue the opposition owns while we are silent is its own finding', () => {
  /**
   * Public opinion on it is neutral, so no sentiment scanner can see this. What the data
   * shows is that the subject belongs to them by default.
   */
  const rows = buildRecommendations(base({
    issues: [issue({
      topic: 'Unemployment', total: 50, supportive: 20, opposing: 18, neutral: 12,
      took_side: 38, net: -5, opposition_posts: 24, our_posts: 2,
    })],
  }));
  const f = rows.find((r) => r.kind === 'coverage');
  assert.ok(f, 'being out-posted 24 to 2 is a finding');
  assert.equal(f.metric, '24:2');
  assert.equal(f.evidence.opposition, 24, 'the advice service reads `opposition`');
  assert.equal(f.evidence.ours, 2, 'and `ours`');
});

test('an issue already reported as adverse is not reported twice for share of voice', () => {
  const rows = buildRecommendations(base({
    issues: [issue({ opposition_posts: 30, our_posts: 1 })],
  }));
  const forTopic = rows.filter((r) => r.topic === 'Water Supply' && r.severity !== 'good');
  assert.equal(forTopic.length, 1, 'one subject, one row');
  assert.equal(forTopic[0].kind, 'issue');
  assert.match(forTopic[0].detail, /30 times on it against our 1/,
    'the share of voice must still be stated inside the issue finding');
});

test('a worsening issue says so and is scored as rising', () => {
  const worse = buildRecommendations(base({
    issues: [issue()],
    issueTracking: [{ topic: 'Water Supply', direction: 'worsening', movement: -40, measurable: true }],
  })).find((r) => r.kind === 'issue');
  const flat = buildRecommendations(base({
    issues: [issue()],
    issueTracking: [{ topic: 'Water Supply', direction: 'stable', movement: 2, measurable: true }],
  })).find((r) => r.kind === 'issue');

  assert.match(worse.detail, /worsened/);
  assert.ok(worse.impact > flat.impact, 'something still moving deserves attention today');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * E. THEMES — in whatever script people wrote in
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('themes come from the criticism and drop function words', () => {
  const docs = [
    { content: { text: 'the water supply has failed and the tanker never came' } },
    { content: { text: 'water supply is a disaster, no tanker for a week' } },
    { content: { text: 'our water supply problem again' } },
  ];
  const t = themesOf(docs).map((x) => x.term);
  assert.ok(t.includes('water'));
  assert.ok(t.includes('supply'));
  assert.ok(t.includes('tanker'), 'a word in two posts is a theme');
  assert.equal(t.includes('the'), false, 'a theme list with "the" in it is noise');
  assert.equal(t.includes('and'), false);
});

test('Telugu is tokenised and its function words dropped', () => {
  /**
   * NOT optional. Both live state tenants are Telugu-speaking, and an extractor that
   * only reads Latin script would report that their criticism has no recurring subject —
   * for exactly the tenants that have the most of it.
   */
  const docs = [
    { content: { text: 'మా ఊరిలో నీటి సరఫరా లేదు మరియు ఇది చాలా సమస్య' } },
    { content: { text: 'నీటి సరఫరా సమస్య ఇంకా ఉంది' } },
  ];
  const t = themesOf(docs).map((x) => x.term);
  assert.ok(t.includes('నీటి'), 'Telugu content words must survive');
  assert.ok(t.includes('సరఫరా'));
  assert.ok(t.includes('సమస్య'));
  assert.equal(t.includes('మరియు'), false, '"and" is not a theme in any script');
  assert.equal(t.includes('లేదు'), false);
});

test('Kannada and Devanagari are tokenised too, danda and all', () => {
  const kn = themesOf([
    { content: { text: 'ನೀರಿನ ಸರಬರಾಜು ಸಮಸ್ಯೆ ಮತ್ತು ಇದು ಇಲ್ಲ' } },
    { content: { text: 'ನೀರಿನ ಸರಬರಾಜು ಸಮಸ್ಯೆ ಇದೆ' } },
  ]).map((x) => x.term);
  assert.ok(kn.includes('ನೀರಿನ'));
  assert.equal(kn.includes('ಮತ್ತು'), false);

  // The danda is a full stop that sticks to the word before it, so "है।" would never
  // match the stopword "है" unless it is stripped first.
  const hi = tokenise('पानी की समस्या है। पानी नहीं है।');
  assert.equal(hi.includes('है'), false, 'the danda must not smuggle a stopword through');
  assert.ok(hi.includes('पानी'));
});

test('a word is counted once per post, so one account cannot set the theme', () => {
  const spammer = [{ content: { text: 'scam scam scam scam scam scam scam' } }];
  assert.deepEqual(themesOf(spammer), [], 'one post repeating itself is not a recurring theme');

  const two = [
    { content: { text: 'scam scam scam' } },
    { content: { text: 'this scam again' } },
  ];
  assert.deepEqual(themesOf(two).map((x) => x.term), ['scam']);
});

test('urls, handles and hashes never become themes', () => {
  const t = tokenise('check https://example.com/story @somehandle #WaterCrisis now');
  assert.equal(t.includes('https'), false);
  assert.equal(t.includes('example'), false, 'a link is not something people said');
  assert.equal(t.includes('somehandle'), false);
  assert.ok(t.includes('watercrisis'), 'the hashtag TEXT is still a word');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * F. EVERY ROW IS ACTIONABLE AND CHECKABLE
 * ════════════════════════════════════════════════════════════════════════════════════ */

const fullFixture = () => base({
  issues: [
    issue(),
    issue({
      topic: 'Welfare', total: 60, supportive: 50, opposing: 4, neutral: 6,
      took_side: 54, net: 85,
    }),
    issue({
      topic: 'Unemployment', total: 50, supportive: 20, opposing: 18, neutral: 12,
      took_side: 38, net: -5, opposition_posts: 24, our_posts: 2,
    }),
  ],
  issueTracking: [{ topic: 'Water Supply', direction: 'worsening', movement: -30, measurable: true }],
  districts: [{
    district: 'Guntur', news: 20, social: 10, news_adverse: 12, social_adverse: 6,
    news_scored: 14, social_scored: 7, scored: 21, pressure: 86, total: 30, adverse: 18,
  }],
  ourLeaders: [{ name: 'Minister A', total: 30, supportive: 3, opposing: 20, net: -74 }],
  outlets: [{ outlet: 'Daily A', total: 10, supportive: 1, opposing: 8, net: -78 }],
  threats: {
    total: 12, hostile: 7, high_risk: 4, legal_ready: 3, policy_ready: 2,
    untriaged: 5, by_risk: { critical: 1, high: 3 }, by_intent: [{ intent: 'incitement', total: 4 }],
  },
  spreading: [{
    label: LABELS.OPPOSING, engagement: 4200, topic: 'Water Supply',
    handle: 'someone', url: 'https://x.test/1', text: 'the tanker never came',
  }],
  organic: Array.from({ length: 12 }, (_, i) => post({
    content: { text: `the water tanker never came to our ward again post ${i}` },
  })),
  press: {
    total: 60, supportive: 4, opposing: 40, neutral: 16, unrelated: 0,
    inferred: 0, measured: 60, took_side: 44, net: -82,
  },
});

test('every row carries a headline, a detail, an action, evidence and a link', () => {
  // A finding without evidence is an assertion, and this brief is read by people who
  // will be asked to act on it.
  const rows = buildRecommendations(fullFixture());
  assert.ok(rows.length >= 8, `the fixture should produce several rows, got ${rows.length}`);
  for (const r of rows) {
    assert.ok(r.key, 'a row needs a stable key');
    assert.ok(r.headline, `${r.key} needs a headline`);
    assert.ok(r.detail, `${r.key} needs a detail line`);
    assert.ok(r.action, `${r.key} needs an action`);
    assert.equal(typeof r.evidence, 'object', `${r.key} evidence must be an object`);
    assert.notEqual(r.evidence, null);
    assert.ok(r.link, `${r.key} needs a link so the claim can be checked`);
    assert.ok(Array.isArray(r.themes), `${r.key} themes must be an array`);
    assert.ok(Array.isArray(r.quotes), `${r.key} quotes must be an array`);
    assert.equal(r.action_source, 'template', 'nothing is generated until the service runs');
    assert.equal(typeof r.impact, 'number', `${r.key} needs a numeric impact`);
  }
});

test('every key is unique, so the UI can key a list on it', () => {
  const k = keys(buildRecommendations(fullFixture()));
  assert.equal(new Set(k).size, k.length, `duplicate keys: ${k.join(', ')}`);
});

test('rows are sorted caveat-first then by impact, never by scanner order', () => {
  const rows = buildRecommendations(base({
    ...fullFixture(),
    voiceRegistry: { usable: false, handles: 0 },
    geoCoverage: { news_pct: 4, social_pct: 2 },
  }));
  const rank = { caveat: 0, good: 2 };
  const band = rows.map((r) => rank[r.severity] ?? 1);
  assert.deepEqual(band, [...band].sort((a, b) => a - b), 'bands must be monotonic');

  const middle = rows.filter((r) => r.severity !== 'caveat' && r.severity !== 'good');
  const impacts = middle.map((r) => r.impact);
  assert.deepEqual(impacts, [...impacts].sort((a, b) => b - a), 'and impact descending inside them');
});

test('caveats are never sent to a model; measured findings are', () => {
  const rows = buildRecommendations(base({
    ...fullFixture(),
    voiceRegistry: { usable: false, handles: 0 },
  }));
  for (const r of rows) {
    if (r.severity === 'caveat') {
      assert.equal(r.action_generatable, false,
        `${r.key} is a wiring problem — a model must not invent a political action for it`);
    } else {
      assert.equal(r.action_generatable, true, `${r.key} has public evidence to reason from`);
    }
  }
});

test('evidence carries both naming conventions, so no adapter sits in between', () => {
  /**
   * The advice service prints `pro`/`anti`/`opposition`/`ours`; this module counts in the
   * words the screen uses. Both live on the row, which is what let the controller's
   * translation layer — a place for evidence to go missing silently — be deleted.
   */
  const rows = buildRecommendations(fullFixture());
  const i = rows.find((r) => r.kind === 'issue');
  assert.equal(i.evidence.pro, i.evidence.supportive);
  assert.equal(i.evidence.anti, i.evidence.opposing);

  const d = rows.find((r) => r.kind === 'district');
  assert.equal(d.evidence.anti, d.evidence.adverse, 'a district counts adverse, not opposing');

  const c = rows.find((r) => r.kind === 'coverage');
  assert.equal(c.evidence.opposition, c.evidence.opposition_posts);
  assert.equal(c.evidence.ours, c.evidence.our_posts);
});

test('an issue finding quotes what people actually wrote', () => {
  const rows = buildRecommendations(fullFixture());
  const i = rows.find((r) => r.kind === 'issue' && r.topic === 'Water Supply');
  assert.ok(i.quotes.length > 0, 'the model must write from the complaint, not the score');
  assert.match(i.quotes[0], /tanker/);
  assert.ok(i.themes.some((t) => t.term === 'tanker'), 'and the recurring word is named');
});

test('the action changes with what the data says to do', () => {
  const outposted = buildRecommendations(base({
    issues: [issue({ opposition_posts: 30, our_posts: 1 })],
  })).find((r) => r.kind === 'issue');
  const worsening = buildRecommendations(base({
    issues: [issue()],
    issueTracking: [{ topic: 'Water Supply', direction: 'worsening', movement: -30, measurable: true }],
  })).find((r) => r.kind === 'issue');
  const plain = buildRecommendations(base({ issues: [issue()] })).find((r) => r.kind === 'issue');

  assert.match(outposted.action, /out-posted/);
  assert.match(worsening.action, /changed/);
  assert.match(plain.action, /department/);
  assert.equal(new Set([outposted.action, worsening.action, plain.action]).size, 3,
    'three different situations must not get one sentence');
});

test('the district action follows whether the client holds office', () => {
  const district = [{
    district: 'Guntur', news: 20, social: 10, news_adverse: 12, social_adverse: 6,
    scored: 21, pressure: 86, total: 30, adverse: 18,
  }];
  const inPower = buildRecommendations(base({ districts: district, clientInPower: true }))
    .find((r) => r.kind === 'district');
  const outOfPower = buildRecommendations(base({ districts: district, clientInPower: false }))
    .find((r) => r.kind === 'district');

  assert.match(inPower.action, /collector/, 'an administration can instruct one');
  assert.equal(/collector/.test(outOfPower.action), false,
    'an opposition tenant cannot brief a collector, and must not be told to');
});

test('threats are reported by what can be acted on, not by volume alone', () => {
  const legal = buildRecommendations(base({
    threats: {
      total: 12, hostile: 7, high_risk: 4, legal_ready: 3, policy_ready: 1,
      untriaged: 5, by_risk: {}, by_intent: [{ intent: 'incitement', total: 4 }],
    },
  })).find((r) => r.kind === 'threat');
  assert.match(legal.headline, /legal sections/);
  assert.match(legal.detail, /incitement/);

  const noRoute = buildRecommendations(base({
    threats: {
      total: 12, hostile: 7, high_risk: 4, legal_ready: 0, policy_ready: 0,
      untriaged: 5, by_risk: {}, by_intent: [],
    },
  })).find((r) => r.kind === 'threat');
  assert.match(noRoute.headline, /hostile intent/);

  const quiet = buildRecommendations(base()).find((r) => r.kind === 'threat');
  assert.equal(quiet, undefined, 'no alerts is not a finding');
});

test('only an ADVERSE travelling post is a velocity finding', () => {
  const good = buildRecommendations(base({
    spreading: [{ label: LABELS.SUPPORTIVE, engagement: 9000, topic: 'Welfare', url: 'u' }],
  }));
  assert.equal(kinds(good).includes('velocity'), false,
    'a supportive post travelling is not something to answer');
});

test('an outlet needs volume and a real tilt before it is named', () => {
  const thin = buildRecommendations(base({
    outlets: [{ outlet: 'Tiny', total: 3, supportive: 0, opposing: 3, net: -100 }],
  }));
  assert.equal(kinds(thin).includes('outlet'), false, 'three articles is not a campaign');

  const mild = buildRecommendations(base({
    outlets: [{ outlet: 'Mild', total: 20, supportive: 8, opposing: 10, net: -11 }],
  }));
  assert.equal(kinds(mild).includes('outlet'), false, 'a slight tilt is not running against us');

  const unscored = buildRecommendations(base({
    outlets: [{ outlet: 'Unscored', total: 20, supportive: 0, opposing: 0, net: null }],
  }));
  assert.equal(kinds(unscored).includes('outlet'), false, 'an unscored outlet is not a hostile one');
});

test('an opposition leader is never reported as our own problem', () => {
  // `ourLeaders` is pre-filtered by alignment in the controller; this pins the contract
  // that the scanner reports whatever it is handed as OUR side, so the filter must stay.
  const rows = buildRecommendations(base({
    ourLeaders: [{ name: 'Minister A', total: 30, supportive: 3, opposing: 20, net: -74 }],
    oppositionLeaders: [{ name: 'Rival B', total: 40, supportive: 2, opposing: 30, net: -82 }],
  }));
  const named = rows.filter((r) => r.kind === 'leader').map((r) => r.evidence.leader);
  assert.deepEqual(named, ['Minister A']);
});

test('nothing in the engine reads tenant state or the clock', () => {
  /**
   * The whole module is pure. If it ever reaches for the current tenant or the current
   * time, the same window stops producing the same brief and nothing above can be
   * trusted as a regression test.
   */
  const src = require('node:fs')
    .readFileSync(require.resolve('../../src/services/brief/recommendations'), 'utf8');
  assert.equal(/getEngine|getTenantId|req\.|process\.env|Date\.now|new Date\(\)/.test(src), false);

  const a = buildRecommendations(fullFixture());
  const b = buildRecommendations(fullFixture());
  assert.deepEqual(a, b, 'the same input must give the same brief, every time');
});

test('engagementOf sums the four public signals and ignores views', () => {
  assert.equal(engagementOf({ likes: 1, retweets: 2, replies: 3, quotes: 4 }), 10);
  assert.equal(engagementOf({ likes: 5 }), 5);
  assert.equal(engagementOf(null), 0);
  assert.equal(engagementOf({ views: 100000 }), 0, 'a view is not an engagement');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   G. THE BRIEF MUST NOT REPEAT ITSELF
   ════════════════════════════════════════════════════════════════════════════════════ */

test('many travelling posts produce ONE finding, not one each', () => {
  /**
   * Three rows all headed "an adverse post is spreading", differing only in a number,
   * is one situation. A reader scanning a ranked list reads repetition as three separate
   * problems, and the three crowd out whatever was genuinely third.
   */
  const rows = buildRecommendations(base({
    spreading: Array.from({ length: 4 }, (_, i) => ({
      label: LABELS.OPPOSING, engagement: 900 - i * 100, topic: 'Water Supply',
      handle: `h${i}`, url: `https://x.test/${i}`, text: `post ${i}`,
    })),
  }));
  const velocity = rows.filter((r) => r.kind === 'velocity');
  assert.equal(velocity.length, 1);
  assert.match(velocity[0].headline, /4 adverse posts are spreading/);
  assert.equal(velocity[0].evidence.travelling, 4);
  assert.equal(velocity[0].evidence.engagement, 900, 'the loudest post leads');
  assert.equal(velocity[0].evidence.total_engagement, 900 + 800 + 700 + 600);
  assert.equal(velocity[0].quotes.length, 3, 'a few are quoted, not all four');
});

test('a single travelling post is phrased in the singular', () => {
  const v = buildRecommendations(base({
    spreading: [{ label: LABELS.OPPOSING, engagement: 500, topic: 'X', url: 'u', text: 't' }],
  })).find((r) => r.kind === 'velocity');
  assert.match(v.headline, /^An adverse post is spreading$/);
  assert.equal(/more adverse post/.test(v.detail), false);
});

test('a theme never just restates the heading it sits under', () => {
  /**
   * "Water Supply: recurring in the criticism — water, supply" tells a reader nothing the
   * heading did not, and it crowds out the word that would have: the scheme, the amount,
   * the thing that actually broke.
   */
  const rows = buildRecommendations(base({
    issues: [issue({ topic: 'Water Supply' })],
    organic: Array.from({ length: 10 }, (_, i) => post({
      content: { text: `the water supply failed again, no tanker reached the ward ${i}` },
    })),
  }));
  const terms = rows.find((r) => r.kind === 'issue').themes.map((t) => t.term);
  assert.equal(terms.includes('water'), false, '"water" under "Water Supply" is circular');
  assert.equal(terms.includes('supply'), false);
  assert.ok(terms.includes('tanker'), `the real subject is missing: ${terms.join(', ')}`);
});

test('a district theme never just restates the district name', () => {
  const rows = buildRecommendations(base({
    districts: [{
      district: 'Guntur', news: 20, social: 10, news_adverse: 12, social_adverse: 6,
      scored: 21, pressure: 86, total: 30, adverse: 18,
    }],
    organic: Array.from({ length: 8 }, (_, i) => post({
      content: { text: `guntur hospital has no doctors on duty tonight ${i}` },
      detected_location: { district: 'Guntur' },
    })),
  }));
  const terms = rows.find((r) => r.kind === 'district').themes.map((t) => t.term);
  assert.equal(terms.includes('guntur'), false);
  assert.ok(terms.includes('hospital'), `the real subject is missing: ${terms.join(', ')}`);
});

test('a multi-word heading excludes each of its words and the joined form', () => {
  const t = themesOf([
    { content: { text: 'alphawatersupply and water supply are the same thing, tanker' } },
    { content: { text: 'alphawatersupply water supply tanker again' } },
  ], 6, { exclude: 'Alpha Water Supply' });
  const terms = t.map((x) => x.term);
  assert.equal(terms.includes('water'), false);
  assert.equal(terms.includes('supply'), false);
  assert.equal(terms.includes('alpha'), false);
  assert.equal(terms.includes('alphawatersupply'), false, 'the joined form too');
  assert.ok(terms.includes('tanker'));
});
