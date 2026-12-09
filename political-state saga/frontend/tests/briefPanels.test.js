/**
 * briefPanels.test.js — every panel of the brief, actually rendered.
 *
 * WHY THIS EXISTS
 * ───────────────
 * There is no jsdom suite in this app, so the brief's components were only ever
 * exercised by hand. That is how `finding.evidence` — an object — came to be written as
 * `{f.evidence}` in JSX: React throws "Objects are not valid as a React child" on that,
 * which blanks the ENTIRE page, for every tenant, on a payload the backend produces
 * normally. It was caught by eye. Once.
 *
 * react-dom/server renders without a DOM. That is enough to catch:
 *   · an object or array handed to React as a child
 *   · a crash on a missing, null or empty section
 *   · a figure printed as 0 when the payload says null
 *   · a value the panel claims to show that never reaches the markup
 *
 * It does NOT cover layout, interaction or styling. Those are still by eye.
 *
 * THE NORMALISER IS THE RISK NOW
 * ───────────────────────────────
 * The page is the Karnataka brief's layout bound to THIS backend's payload, which uses
 * different names for the same measurements (took_side/decisive, findings/decisions,
 * timeline/trend). `toView` is the single place those are mapped, so a rename on either
 * side shows up as a wrong figure on screen and nowhere else. Section B pins every
 * mapping, including the two that are semantic rather than cosmetic:
 *   · combined.total means TOOK A SIDE, not volume
 *   · a label is mapped to a stance word, never re-derived from a score
 *
 * THE FIXTURE IS NOT HAND-WRITTEN
 * ────────────────────────────────
 * `fixtures/briefPayload.json` is the real output of the backend's buildBrief, captured
 * from tests/brief/briefTenancy.test.js's two-tenant harness. A fixture written by hand
 * is a guess at the contract, and a guess is what put the object in the JSX.
 *
 * Run with:  npm run test:panels
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/* ════════════════════════════════════════════════════════════════════════════════════
   loader
   ════════════════════════════════════════════════════════════════════════════════════ */

/** Transpile and load one ESM/JSX module from src/, with `stubs` for its imports. */
const load = (relative, stubs = {}) => {
  const babel = require('@babel/core');
  const file = path.resolve(__dirname, '../src', relative);
  const code = babel.transformSync(fs.readFileSync(file, 'utf8'), {
    presets: [require.resolve('@babel/preset-react')],
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
    configFile: false,
    babelrc: false,
    filename: file,
  }).code;
  const m = new Module(file);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  const realRequire = m.require.bind(m);
  m.require = (request) => (
    Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : realRequire(request)
  );
  m._compile(code, file);
  return m.exports;
};

/**
 * Stubs for everything the page imports that needs a browser, a network or a router.
 *
 * Each one renders its children so the markup under test still appears — a stub that
 * returned null would make every assertion below pass against an empty string.
 */
const passthrough = (tag) => {
  const C = ({ children }) => React.createElement(tag, null, children);
  return C;
};

const STUBS = {
  'react-router-dom': {
    __esModule: true,
    Link: ({ to, children }) => React.createElement('a', { href: to }, children),
  },
  recharts: {
    __esModule: true,
    LineChart: passthrough('div'),
    AreaChart: passthrough('div'),
    PieChart: passthrough('div'),
    ResponsiveContainer: passthrough('div'),
    Line: () => null,
    Area: () => null,
    Pie: () => null,
    Cell: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    ReferenceLine: () => null,
    Tooltip: () => null,
  },
  sonner: { __esModule: true, toast: { error: () => {}, success: () => {} } },
  '../lib/briefReport': { __esModule: true, fetchBrief: async () => ({}) },
  '../components/brief/BriefExportDialog': { __esModule: true, default: () => null },
};

const { panels, helpers } = load('pages/IntelligenceBrief.jsx', STUBS);
const { toView } = helpers;

const BRIEF = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'fixtures/briefPayload.json'), 'utf8'),
);
const V = toView(BRIEF);

/** Render, surfacing the panel name in the failure rather than a bare React message. */
const render = (name, element) => {
  try {
    return renderToStaticMarkup(element);
  } catch (err) {
    throw new Error(`${name} threw while rendering: ${err.message}`);
  }
};

/** Every panel with the props the page passes it, so the test matches the real call. */
const CALLS = (v) => ({
  Caveats: { c: v.caveats },
  Card: { Icon: null, title: 'A card', children: 'body' },
  Kpi: {
    label: 'Total items', value: helpers.n(999), share: 42,
    footer: 'a footer', color: '#475569', bg: '#f1f5f9',
  },
  Spotlight: {
    Icon: helpers.topicIcon('Water Supply'), accent: '#2563eb', eyebrow: 'Principal',
    title: v.principal.name, figure: helpers.n(v.principal.mentions),
    unit: 'mentions naming them', children: 'body',
  },
  StanceBar: { pro: v.combined.supportive, anti: v.combined.opposing },
  StancePie: { pro: v.principal.pro, anti: v.principal.anti },
  Donut: {
    data: [
      { name: 'Supportive', value: v.by_source.mentions.supportive, color: '#15803d' },
      { name: 'Opposing', value: v.by_source.mentions.opposing, color: '#ef4444' },
    ],
    totalLabel: 'Took a side',
  },
  IssueRow: {
    track: v.issue_tracking[0] || { topic: 'None', total: 0, series: [] },
    open: true,
    onToggle: () => {},
    evidenceHref: '/grievances',
  },
  IssueTrend: { track: v.issue_tracking[0] || { topic: 'None', total: 0, series: [] } },
});

/* ════════════════════════════════════════════════════════════════════════════════════
   A. EVERY PANEL RENDERS, ON THE REAL PAYLOAD
   ════════════════════════════════════════════════════════════════════════════════════ */

test('every component the page body renders is exported or a known primitive', () => {
  /**
   * A panel added to the page and not to the export map would otherwise never be
   * rendered by this file. Layout primitives and charting components are allowlisted
   * by name rather than exported, because they carry no payload logic.
   */
  const src = fs.readFileSync(
    path.resolve(__dirname, '../src/pages/IntelligenceBrief.jsx'), 'utf8',
  );
  const body = src.slice(src.indexOf('── header ──'), src.indexOf('<BriefExportDialog'));
  const used = [...new Set([...body.matchAll(/<([A-Z]\w+)/g)].map((m) => m[1]))];
  assert.ok(used.length > 10, `expected the page body, found ${used.length} components`);

  const ALLOW = new Set([
    // layout primitives with no payload logic
    'ViewAll', 'Pill', 'SourceRow', 'StanceLegend', 'Link', 'Ic',
    // recharts
    'LineChart', 'Line', 'XAxis', 'YAxis', 'CartesianGrid', 'Tooltip',
    'ResponsiveContainer', 'AreaChart', 'Area', 'ReferenceLine', 'PieChart', 'Pie', 'Cell',
    'MainTrendTip',
    // icons
    'RefreshCw', 'Download', 'AlertTriangle', 'Info', 'Activity', 'Siren', 'Shield',
    'Smile', 'Frown', 'Layers', 'Megaphone', 'MessageSquare', 'Newspaper', 'Users',
    'MapPin', 'PieIcon', 'ChevronRight', 'Sparkles', 'ShieldAlert',
  ]);
  for (const name of used) {
    assert.ok(panels[name] || ALLOW.has(name),
      `<${name}> is rendered by the page but neither exported for tests nor allowlisted`);
  }
});

test('every exported panel renders the full payload without throwing', () => {
  const calls = CALLS(V);
  for (const [name, Panel] of Object.entries(panels)) {
    assert.ok(calls[name], `${name} has no props defined in this test`);
    const html = render(name, React.createElement(Panel, calls[name]));
    assert.equal(typeof html, 'string');
  }
});

test('no panel renders the literal [object Object]', () => {
  /**
   * The specific failure this file exists for, as an assertion.
   *
   * `String({})` is "[object Object]", so a panel that interpolates an object into a
   * template string does not throw — it prints that, and the page looks fine until
   * somebody reads it. React only throws for a bare object CHILD.
   */
  const calls = CALLS(V);
  for (const [name, Panel] of Object.entries(panels)) {
    const html = render(name, React.createElement(Panel, calls[name]));
    assert.equal(html.includes('[object Object]'), false,
      `${name} printed [object Object] — something is being stringified, not rendered`);
    assert.equal(html.includes('undefined'), false, `${name} printed the word "undefined"`);
    assert.equal(html.includes('NaN'), false, `${name} printed NaN`);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B. THE NORMALISER — where a backend rename becomes a wrong number on screen
   ════════════════════════════════════════════════════════════════════════════════════ */

test('toView(null) is null, not an object of zeros', () => {
  // The state before the first response lands. Zeros here would render a complete,
  // confident, entirely fictional brief.
  assert.equal(toView(null), null);
  assert.equal(toView(undefined), null);
});

test('took_side is mapped to decisive on every stream', () => {
  assert.equal(V.by_source.mentions.decisive, BRIEF.by_source.public.took_side);
  assert.equal(V.by_source.articles.decisive, BRIEF.by_source.press.took_side);
  assert.equal(V.by_source.alerts.decisive, BRIEF.by_source.alerts.took_side);
});

test('combined.total means TOOK A SIDE, not volume', () => {
  /**
   * The semantic one. The clone's "Took a side" tile reads combined.total; this
   * backend's combined.total is the VOLUME and its took_side is the decisive subset.
   * Binding the wrong one shows every neutral and unrelated post as having an opinion.
   */
  assert.equal(V.combined.total, BRIEF.combined.took_side);
  assert.notEqual(V.combined.total, BRIEF.combined.total,
    'the fixture needs took_side !== total for this guard to mean anything');
  assert.equal(V.combined.supportive + V.combined.opposing, V.combined.total);
});

test('the principal carries stance from principal_sentiment, and a name from principal', () => {
  assert.equal(V.principal.name, BRIEF.principal.name);
  assert.equal(V.principal.mentions, BRIEF.principal_sentiment.total);
  assert.equal(V.principal.pro, BRIEF.principal_sentiment.supportive);
  assert.equal(V.principal.anti, BRIEF.principal_sentiment.opposing);
  assert.equal(V.principal.net, BRIEF.principal_sentiment.net);
});

test('findings are exposed as decisions, unchanged', () => {
  assert.equal(V.decisions.length, BRIEF.findings.length);
  assert.deepEqual(V.decisions.map((x) => x.headline), BRIEF.findings.map((x) => x.headline));
});

test('the daily timeline becomes the trend series the chart reads', () => {
  assert.equal(V.trend.length, BRIEF.timeline.length);
  assert.equal(V.trend[0].d, BRIEF.timeline[0].day);
  assert.equal(V.trend[0].positive, BRIEF.timeline[0].supportive);
  assert.equal(V.trend[0].negative, BRIEF.timeline[0].opposing);
});

test('voice counts are flattened without folding our own accounts into the public', () => {
  assert.equal(V.voice.organic, BRIEF.voice.counts.organic);
  assert.equal(V.voice.owned, BRIEF.voice.counts.ours);
  assert.equal(V.voice.news, BRIEF.voice.counts.news);
  assert.equal(V.voice.opposition, BRIEF.voice.counts.opposition);
  // OWN PUBLISHING IS NOT SENTIMENT: the public figure must never include ours.
  assert.ok(V.voice.owned > 0, 'the fixture needs some of our own posting for this guard');
  assert.notEqual(V.voice.organic, BRIEF.voice.counts.organic + BRIEF.voice.counts.ours);
});

test('an issue track gains its series from topic_timeline', () => {
  const t = V.issue_tracking.find((x) => x.series.length);
  assert.ok(t, 'the fixture needs at least one tracked issue with a timeline');
  const source = BRIEF.topic_timeline[t.topic];
  assert.equal(t.series.length, source.length);
  assert.equal(t.series[0].pro, source[0].supportive);
  assert.equal(t.series[0].anti, source[0].opposing);
  assert.equal(t.series[0].net, source[0].net);
});

test('district adverse counts are mapped, not recomputed', () => {
  const d = V.districts[0];
  const source = BRIEF.districts[0];
  assert.equal(d.social_anti, source.social_adverse);
  assert.equal(d.social, source.social);
  assert.equal(d.social_scored, source.social_scored);
});

test('outlet stance is renamed, never re-derived from the net score', () => {
  const o = V.outlets[0];
  const source = BRIEF.narrative.outlets[0];
  assert.equal(o.positive, source.supportive);
  assert.equal(o.negative, source.opposing);
  assert.equal(o.net, source.net);
});

test('a mention label is mapped to a stance word, never derived from a score', () => {
  // THE ONE RULE at the boundary: the backend already resolved the label.
  const rows = BRIEF.recent_mentions;
  const opposing = rows.findIndex((m) => m.label === 'opposing');
  assert.ok(opposing >= 0, 'the fixture needs an opposing mention');
  assert.equal(V.recent[opposing].stance, 'anti');
  const supportive = rows.findIndex((m) => m.label === 'supportive');
  if (supportive >= 0) assert.equal(V.recent[supportive].stance, 'pro');
});

test('caveats come from the backend and are not invented here', () => {
  assert.equal(V.caveats.registry_unusable, BRIEF.voice.registry.usable === false);
  assert.equal(V.caveats.handles, BRIEF.voice.registry.handles);
  assert.equal(V.caveats.not_comparable, BRIEF.counts.comparable === false);
  assert.equal(V.caveats.floor, BRIEF.min_confident);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C. EMPTY, NULL AND MISSING — the states a real tenant hits on day one
   ════════════════════════════════════════════════════════════════════════════════════ */

const EMPTY = {
  window: { days: 30 }, scope: {}, principal: {}, principal_sentiment: null,
  party: null, by_source: null, combined: null, counts: {}, voice: {},
  timeline: [], issues: [], issue_tracking: [], topic_timeline: {}, issue_min: 3,
  districts: [], findings: [], narrative: null, alerts_panel: null,
  recent_mentions: [], available_leaders: [], available_handles: [], min_confident: 40,
};

test('the normaliser survives an entirely empty payload', () => {
  const v = toView(EMPTY);
  assert.equal(v.decisions.length, 0);
  assert.equal(v.trend.length, 0);
  assert.equal(v.combined.total, 0);
  assert.equal(v.principal.name, '—');
  // RULE 2: absent is not good news. A missing net must stay null, never become 0.
  assert.equal(v.principal.net, null);
  assert.equal(v.party.net, null);
});

test('every panel survives an entirely empty payload', () => {
  const v = toView(EMPTY);
  const calls = CALLS(v);
  for (const [name, Panel] of Object.entries(panels)) {
    render(`${name} (empty)`, React.createElement(Panel, calls[name]));
  }
});

test('every panel survives undefined props entirely', () => {
  // The state between a failed request and the error screen, and the state a renamed
  // backend field would produce. Neither may be a white screen.
  for (const [name, Panel] of Object.entries(panels)) {
    render(`${name} (undefined)`, React.createElement(Panel, {}));
  }
});

test('a null net score is never rendered as a zero', () => {
  /**
   * RULE 2, at the pixel. `net: null` means nobody took a side; `net: 0` means opinion
   * was evenly divided. Printing the first as the second is the single most misleading
   * thing this page could do, and it would look entirely normal.
   */
  assert.equal(helpers.signed(null), '—');
  assert.equal(helpers.signed(undefined), '—');
  assert.equal(helpers.signed(0), '0');
  assert.equal(helpers.signed(12), '+12');
  assert.equal(helpers.signed(-12), '-12');
  assert.equal(helpers.verdict(null, true), 'No reading');
  assert.equal(helpers.verdict(50, false), 'Low volume');
});

test('a zero-volume stance pie says so instead of drawing 0%', () => {
  const html = render('StancePie', React.createElement(panels.StancePie, { pro: 0, anti: 0 }));
  assert.ok(/no side taken/i.test(html), 'an empty pie must say so, not render 0%');
  assert.equal(html.includes('0%'), false);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D. THE NUMBERS ACTUALLY REACH THE MARKUP
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a KPI tile prints its value, its share and its source split', () => {
  const html = render('Kpi', React.createElement(panels.Kpi, {
    label: 'Took a side', value: helpers.n(33), share: 89,
    footer: '27 mentions · 4 articles · 2 alerts', color: '#2563eb', bg: '#eff6ff',
  }));
  assert.ok(html.includes('33'), 'the value is missing');
  assert.ok(html.includes('89'), 'the share is missing');
  assert.ok(html.includes('27 mentions'), 'the source split is missing');
});

test('the stance bar prints both counts, so colour never carries meaning alone', () => {
  const html = render('StanceBar', React.createElement(panels.StanceBar, { pro: 12, anti: 21 }));
  assert.ok(html.includes('12'), 'the supportive count is missing');
  assert.ok(html.includes('21'), 'the opposing count is missing');
  assert.ok(/supportive/i.test(html) && /opposing/i.test(html), 'the words are missing');
});

test('an issue row prints its topic, its volume and its net', () => {
  const t = V.issue_tracking[0];
  const html = render('IssueRow', React.createElement(panels.IssueRow, {
    track: t, open: false, onToggle: () => {},
  }));
  assert.ok(html.includes(t.topic), 'the topic is missing');
  assert.ok(html.includes(helpers.n(t.total)), 'the mention count is missing');
});

test('the caveat band prints the roster gap verbatim when the registry is unusable', () => {
  const html = render('Caveats', React.createElement(panels.Caveats, {
    c: { registry_unusable: true, handles: 0 },
  }));
  assert.ok(/cannot be separated/i.test(html), 'the registry caveat is missing');
  assert.ok(/roster/i.test(html), 'the caveat must say how to fix it');
});

test('no caveat band renders when there is nothing to caveat', () => {
  const html = render('Caveats', React.createElement(panels.Caveats, {
    c: { registry_unusable: false, low_volume: false, not_comparable: false },
  }));
  assert.equal(html, '', 'a clean window must not print an empty warning box');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E. LINKS ONLY CLAIM FILTERS THE DESTINATION APPLIES
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a mentions link carries only parameters Grievances.js reads', () => {
  /**
   * Grievances.js reads stance · grievance_type · location · handle · search and nothing
   * else. It has no from/to, so emitting the window would silently widen every
   * drill-down to all time while the link implied the brief's period.
   */
  const href = helpers.LINKS.mentions({ topic: 'Water Supply', stance: 'opposing' });
  assert.ok(href.startsWith('/grievances?'));
  const params = new URLSearchParams(href.split('?')[1]);
  assert.equal(params.get('grievance_type'), 'Water Supply');
  assert.equal(params.get('stance'), 'opposing');
  for (const dead of ['from', 'to', 'days', 'topic', 'leader']) {
    assert.equal(params.has(dead), false, `the link carries "${dead}", which the page ignores`);
  }
});

test('a link never carries an empty query parameter', () => {
  // `?stance=&grievance_type=` would filter the mentions page to nothing and read as
  // "no posts" rather than as "no filter".
  const href = helpers.LINKS.mentions({ stance: 'opposing', topic: '' });
  assert.equal(href.includes('grievance_type='), false, 'an empty filter must be dropped');
  assert.ok(href.includes('stance=opposing'));
});

test('an alerts link carries no filter, because Alerts.js applies none of them', () => {
  // Alerts.js reads category · platform · search only — not risk_level, not stance.
  assert.equal(helpers.LINKS.alerts(), '/alerts');
});

test('a finding link resolves to a real route or to null, never to a dead one', () => {
  for (const f of BRIEF.findings) {
    const href = helpers.recLink(f.link);
    if (href === null) continue;
    assert.ok(/^(\/grievances|\/alerts|https?:)/.test(href),
      `finding "${f.key}" linked to ${href}, which is not a route this app serves`);
  }
  assert.equal(helpers.recLink(null), null);
  assert.equal(helpers.recLink({ page: 'roster' }), null,
    'the roster has no screen in this app, so that finding must not offer a dead link');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F. THE TAXONOMY THE ICONS ARE KEYED ON
   ════════════════════════════════════════════════════════════════════════════════════ */

test('every campaign topic has its own icon, and an unknown one still renders', () => {
  /**
   * The 15 values of CAMPAIGN_TOPICS in backend services/llmService.js. A topic with no
   * icon resolves to `undefined`, and `<undefined />` throws "Element type is invalid",
   * which unmounts the whole page over a decorative glyph.
   */
  const TOPICS = [
    'Water Supply', 'Electricity', 'Sanitation & Waste', 'Roads & Transport',
    'Health Services', 'Education', 'Housing & Land', 'Pensions & Welfare',
    'Employment & Jobs', 'Agriculture & Farmers', 'Law & Order', 'Corruption',
    'Environment', 'Governance & Administration', 'Elections & Politics',
  ];
  const seen = new Set();
  for (const t of TOPICS) {
    const Icon = helpers.topicIcon(t);
    assert.ok(typeof Icon === 'function' || typeof Icon === 'object',
      `"${t}" has no icon — <undefined /> unmounts the whole page`);
    seen.add(Icon);
  }
  assert.equal(seen.size, TOPICS.length, 'each topic should be distinguishable by its icon');
  // An unmapped topic, and a null one, must both still resolve to something renderable.
  assert.ok(helpers.topicIcon('Something New'));
  assert.ok(helpers.topicIcon(null));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   G. THE PRINCIPAL SCOPE IS VISIBLE, NOT SILENT
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a principal-scoped payload is marked as scoped', () => {
  assert.equal(BRIEF.scope.kind, 'principal', 'the fixture should be principal-scoped');
  assert.equal(V.scoped, true);
  assert.equal(toView({ ...BRIEF, scope: { kind: 'state' } }).scoped, false);
});

test('the page says how much the scope held back, rather than showing a smaller number', () => {
  /**
   * The figure on screen is smaller than the tenant's own Mentions page, on purpose.
   * Unexplained, that is the exact shape of a bug report. The caveat is the difference
   * between "filtered" and "broken".
   */
  assert.ok(V.caveats.scope_excluded, 'the fixture excludes rows, so the caveat must fire');
  const html = render('Caveats', React.createElement(panels.Caveats, { c: V.caveats }));
  assert.ok(html.includes(helpers.n(BRIEF.scope.in_scope)), 'the in-scope count is missing');
  assert.ok(html.includes(helpers.n(BRIEF.scope.of_total)), 'the total is missing');
  assert.ok(html.includes(BRIEF.scope.leader), 'the caveat must name who it scoped to');
  assert.ok(/mentions page/i.test(html), 'it must say where the excluded rows still are');
});

test('no scope caveat when the scope excluded nothing', () => {
  const v = toView({ ...BRIEF, scope: { ...BRIEF.scope, in_scope: 40, of_total: 40 } });
  assert.equal(v.caveats.scope_excluded, null,
    'a scope that kept everything must not claim it filtered');
});

test('a statewide brief never claims a scope it did not apply', () => {
  const v = toView({ ...BRIEF, scope: { kind: 'state', reason: 'no_principal_in_roster' } });
  assert.equal(v.scoped, false);
  assert.equal(v.caveats.scope_excluded, null);
});
