/**
 * lokSabhaFilter.test.js — the parliamentary tier in the Constituency Explorer
 * (Section D, decision D4: "store PC per AC only").
 *
 * WHY THIS EXISTS
 * ───────────────
 * Same reason as briefPanels.test.js: there is no jsdom suite here, so a tab
 * that throws on a payload the backend genuinely produces blanks the whole
 * screen. `lok_sabha` is a NEW field on the leaderboard rows, and every row in
 * both live tenants carries it empty until a tenant is re-onboarded — so the
 * un-configured case is not an edge case here, it is the current state of
 * production.
 *
 * WHAT IS SPECIFIC TO THIS FILTER
 * ───────────────────────────────
 *   · An empty dropdown must not be rendered at all. "All Lok Sabha seats" over
 *     an empty list reads as "this state has no parliamentary constituencies".
 *   · Search AND the PC filter compose. Either one replacing the other lets a
 *     search escape the chosen PC, which silently widens the operator's view.
 *   · The seat count must say what it is counting. A bare "12 seats" under an
 *     active filter reads as the tenant having twelve.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/* loader — same as sectionEPanels.test.js */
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

const noop = () => null;

/** Rows in the shape getLeaderboard returns them, PC included. */
const row = (constituency, lok_sabha) => ({
  constituency, key: constituency.toLowerCase(), lok_sabha, bucket: 'no_data',
  district: null, grievances: 0, positive: 0, negative: 0, neutral: 0,
});

const renderTab = (rows) => {
  const Tab = load('components/geographic/tabs/ConstituencyExplorerTab.jsx', {
    '../../../hooks/useConstituencyIntel': {
      __esModule: true,
      useConstituencyLeaderboard: () => ({ data: { data: rows }, loading: false }),
      useConstituencyDetail: () => ({ detail: null, narrative: null, loading: false }),
      useConstituencyComparison: () => ({ data: null, loading: false }),
    },
    '../../ConstituencyHeatMap': { __esModule: true, default: noop },
    '../RiskGauge': { __esModule: true, default: noop },
    '../SentimentTrendChart': { __esModule: true, default: noop },
    '../PlatformDistributionBar': { __esModule: true, default: noop },
    'lucide-react': new Proxy({ __esModule: true }, {
      get: (t, p) => (p === '__esModule' ? true : noop),
    }),
  }).default;
  try {
    return renderToStaticMarkup(React.createElement(Tab));
  } catch (err) {
    throw new Error(`ConstituencyExplorerTab threw while rendering: ${err.message}`);
  }
};

test('A1 no row carries a PC — the dropdown is absent, not empty', () => {
  // Both live tenants are in this state today.
  const html = renderTab([row('Tirupati', ''), row('Chandragiri', null)]);
  assert.ok(!html.includes('All Lok Sabha seats'), 'an empty PC list must render no dropdown at all');
  assert.match(html, /Tirupati/, 'the seats themselves must still list');
});

test('A2 rows with PCs produce one option per DISTINCT PC, sorted', () => {
  const html = renderTab([
    row('Tirupati', 'Tirupati (SC)'),
    row('Chandragiri', 'Tirupati (SC)'),
    row('Srikalahasti', 'Chittoor'),
  ]);
  assert.match(html, /All Lok Sabha seats/);
  // Two PCs, not three: the duplicate is collapsed.
  assert.equal((html.match(/<option value="(?!")/g) || []).length, 2);
  assert.ok(html.indexOf('>Chittoor<') < html.indexOf('>Tirupati (SC)<'), 'options must be sorted');
});

test('A3 a seat with no PC still lists when no PC is chosen', () => {
  // Partial configuration is normal mid-rollout. Hiding those seats would make
  // the explorer silently lose constituencies.
  const html = renderTab([row('Tirupati', 'Chittoor'), row('Nowhere', '')]);
  assert.match(html, /Nowhere/);
});

test('A4 the PC is shown under the seat name only when it exists', () => {
  const withPc = renderTab([row('Tirupati', 'Chittoor')]);
  assert.match(withPc, /Chittoor/);
  const withoutPc = renderTab([row('Tirupati', '')]);
  // No stray separator or blank line where the PC would be.
  assert.ok(!/text-\[10px\] text-slate-400 truncate/.test(withoutPc),
    'an absent PC must render no sub-label — unconfigured is not a value');
});

test('A5 the seat count reads as a total when nothing is filtered', () => {
  const html = renderTab([row('Tirupati', 'Chittoor'), row('Nowhere', '')]);
  assert.match(html, /2 seats/);
  assert.ok(!/of 2 seats/.test(html), 'with no filter active it must not read as a subset');
});

test('A6 the filter is derived from the rows, not from a second request', () => {
  // A separate fetch for the PC list could disagree with the rows and offer a
  // PC with no seats behind it.
  const src = fs.readFileSync(
    path.resolve(__dirname, '../src/components/geographic/tabs/ConstituencyExplorerTab.jsx'), 'utf8',
  );
  assert.match(src, /new Set\(rows\.map\(\(r\) => r\.lok_sabha\)\.filter\(Boolean\)\)/);
  // Search AND PC, never either/or.
  assert.match(src, /&& \(!pc \|\| r\.lok_sabha === pc\)/);
});
