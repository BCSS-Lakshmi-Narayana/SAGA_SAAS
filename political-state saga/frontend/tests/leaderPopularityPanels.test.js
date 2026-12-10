/**
 * leaderPopularityPanels.test.js — the leader-popularity panel, actually rendered.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Same reason as briefPanels.test.js: there is no jsdom suite here, so a component that
 * throws on a shape the backend produces normally blanks the whole screen and is caught by
 * eye, once, if at all. react-dom/server renders without a DOM, which is enough to catch an
 * object handed to React as a child, a crash on a missing section, and a figure printed as
 * something the payload does not say.
 *
 * WHAT IS SPECIFIC TO THIS PANEL
 * ───────────────────────────────
 *   · A seat whose leaders all fall below the minimum must say so. Rendered blank it looks
 *     like a quiet seat, which is the opposite of what a floor means.
 *   · A record with no sentiment must read "unknown", never a green pill — RULE 2, a
 *     missing value is not good news.
 *   · The person-relative disclaimer has to be IN the markup. It is the only thing stopping
 *     a reader from taking a "Negative" badge under an opposition leader's name as bad news
 *     for this tenant's client, when it means the opposite.
 *   · LeaderBar divides by total. A seat with a zero total must not produce NaN widths.
 *
 * Run with:  npm run test:popularity
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/* ════════════════════════════════════════════════════════════════════════════════════
   loader — same as briefPanels.test.js
   ════════════════════════════════════════════════════════════════════════════════════ */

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
 * Each stub renders its children, so the markup under test still appears. A stub that
 * returned null would make every assertion below pass against an empty string.
 *
 * The Radix-backed controls (Select, Dialog, ScrollArea) need a real DOM, so they are
 * replaced; Card/Button/Input/Badge are replaced for the same reason their props are
 * irrelevant here — this test is about the figures and the words, not the chrome.
 */
const passthrough = (tag) => ({ children }) => React.createElement(tag, null, children);

const STUBS = {
  '../../lib/api': { __esModule: true, default: { get: async () => ({ data: {} }) } },
  '../ui/card': { __esModule: true, Card: passthrough('div') },
  '../ui/button': { __esModule: true, Button: passthrough('button') },
  '../ui/input': { __esModule: true, Input: () => React.createElement('input', null) },
  '../ui/badge': { __esModule: true, Badge: passthrough('span') },
  '../ui/select': {
    __esModule: true,
    Select: passthrough('div'),
    SelectContent: passthrough('div'),
    SelectItem: passthrough('div'),
    SelectTrigger: passthrough('div'),
    SelectValue: () => null,
  },
  '../ui/dialog': {
    __esModule: true,
    Dialog: passthrough('div'),
    DialogContent: passthrough('div'),
    DialogHeader: passthrough('div'),
    DialogTitle: passthrough('h2'),
    DialogDescription: passthrough('p'),
  },
  '../ui/scroll-area': { __esModule: true, ScrollArea: passthrough('div') },
  'lucide-react': new Proxy({ __esModule: true }, {
    get: (t, p) => (p === '__esModule' ? true : () => null),
  }),
};

const mod = load('components/settings/ConstituencyLeaderPopularity.jsx', STUBS);
const { panels, helpers } = mod;
const { LeaderBar, LeaderRow, ConstituencyCard, PostRow } = panels;
const { errorCopy, daysParam, WINDOW_OPTIONS, ALIGNMENT_STYLE, SENTIMENT_PILL } = helpers;

const render = (name, element) => {
  try {
    return renderToStaticMarkup(element);
  } catch (err) {
    throw new Error(`${name} threw while rendering: ${err.message}`);
  }
};

/* A leader row exactly as the API returns one. */
const LEADER = {
  key: 'leader-opp', name: 'S. Mohan Rao', alignment: 'opposition', type: 'person',
  total: 40, positive: 10, negative: 25, neutral: 5, neg_pct: 62.5, high_neg: true,
};
const ALLY = {
  key: 'leader-ally', name: 'Dr. Ravi Kumar', alignment: 'ally', type: 'person',
  total: 12, positive: 9, negative: 2, neutral: 1, neg_pct: 16.7, high_neg: false,
};
const SEAT = {
  constituency: 'Alphapur East',
  total_mentions: 52,
  leader_count: 2,
  top: { name: 'S. Mohan Rao', total: 40 },
  best: { name: 'Dr. Ravi Kumar', neg_pct: 16.7 },
  worst: { name: 'S. Mohan Rao', neg_pct: 62.5 },
  leaders: [LEADER, ALLY],
};

/* ════════════════════════════════════════════════════════════════════════════════════
   A. nothing crashes, and nothing hands React an object
   ════════════════════════════════════════════════════════════════════════════════════ */

const CALLS = {
  LeaderBar: { leader: LEADER },
  LeaderRow: { leader: LEADER, onOpen: () => {} },
  ConstituencyCard: { seat: SEAT, onOpenLeader: () => {} },
  PostRow: { post: { surface: 'mention', id: '1', text: 'a post', platform: 'x', date: '2026-11-01', sentiment: 'negative', url: 'https://x.com/a/1' } },
};

for (const [name, props] of Object.entries(CALLS)) {
  test(`${name} renders with the props the page passes it`, () => {
    const html = render(name, React.createElement(panels[name], props));
    assert.ok(typeof html === 'string');
    assert.ok(!/\[object Object\]/.test(html), `${name} printed an object into the markup`);
  });
}

test('every panel survives undefined props without unmounting the page', () => {
  // A renamed or dropped API field arrives as undefined. A throw here blanks the screen.
  for (const [name, Panel] of Object.entries(panels)) {
    if (name === 'LeaderDrilldown') continue; // needs an effect + a leader to open at all
    assert.doesNotThrow(
      () => renderToStaticMarkup(React.createElement(Panel, {})),
      new RegExp('.'),
      `${name} threw on empty props`,
    );
  }
});

test('LeaderDrilldown renders closed when no leader is selected', () => {
  const html = render('LeaderDrilldown', React.createElement(panels.LeaderDrilldown, {
    constituency: undefined, leader: null, days: 'all', onClose: () => {},
  }));
  assert.ok(typeof html === 'string');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B. the figures on screen are the figures in the payload
   ════════════════════════════════════════════════════════════════════════════════════ */

test('LeaderRow shows all five figures, not a subset', () => {
  const html = render('LeaderRow', React.createElement(LeaderRow, { leader: LEADER, onOpen: () => {} }));
  for (const expected of ['40', '10', '25', '5', '62.5']) {
    assert.ok(html.includes(expected), `missing the figure ${expected}`);
  }
  assert.ok(html.includes('S. Mohan Rao'));
});

test('LeaderRow names the alignment, so an opposition row is identifiable as one', () => {
  const html = render('LeaderRow', React.createElement(LeaderRow, { leader: LEADER, onOpen: () => {} }));
  assert.ok(html.includes('opposition'));
});

test('the high-negative flag is shown only when the API sets it', () => {
  const on = render('LeaderRow', React.createElement(LeaderRow, { leader: LEADER, onOpen: () => {} }));
  const off = render('LeaderRow', React.createElement(LeaderRow, { leader: ALLY, onOpen: () => {} }));
  assert.ok(/High neg/.test(on));
  assert.ok(!/High neg/.test(off), 'flagged a leader the API did not flag');
});

test('LeaderBar does not produce NaN widths on a zero total', () => {
  const html = render('LeaderBar', React.createElement(LeaderBar, {
    leader: { total: 0, positive: 0, negative: 0, neutral: 0 },
  }));
  assert.ok(!/NaN/.test(html), 'a zero-total seat produced NaN% widths');
});

test('LeaderBar segments add up to the total', () => {
  const html = render('LeaderBar', React.createElement(LeaderBar, { leader: LEADER }));
  const widths = [...html.matchAll(/width:\s*([\d.]+)%/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, 3, 'expected a positive, neutral and negative segment');
  assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 0.01, `segments summed to ${widths.reduce((a, b) => a + b, 0)}`);
});

test('a missing neutral count is treated as zero, not as the whole bar', () => {
  const html = render('LeaderBar', React.createElement(LeaderBar, {
    leader: { total: 10, positive: 6, negative: 4 },  // no `neutral` key at all
  }));
  assert.ok(!/NaN/.test(html));
  assert.ok(html.includes('width:0%') || html.includes('width: 0%'), 'absent neutral should render a 0% segment');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C. a seat with nothing to show SAYS so
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a seat whose leaders all fall below the floor explains itself', () => {
  const html = render('ConstituencyCard', React.createElement(ConstituencyCard, {
    seat: { ...SEAT, leaders: [] }, onOpenLeader: () => {},
  }));
  assert.ok(/minimum mention count/.test(html),
    'an empty seat rendered blank — indistinguishable from a quiet one');
});

test('a seat with no top/best/worst chips still renders its name and counts', () => {
  const html = render('ConstituencyCard', React.createElement(ConstituencyCard, {
    seat: { constituency: 'Betapur West', total_mentions: 0, leader_count: 0, leaders: [] },
    onOpenLeader: () => {},
  }));
  assert.ok(html.includes('Betapur West'));
  assert.ok(!/undefined/.test(html), 'printed the word undefined');
});

test('the seat chips carry the names and percentages the API gave', () => {
  const html = render('ConstituencyCard', React.createElement(ConstituencyCard, { seat: SEAT, onOpenLeader: () => {} }));
  assert.ok(html.includes('Alphapur East'));
  assert.ok(html.includes('52'));
  assert.ok(html.includes('62.5'));
  assert.ok(html.includes('16.7'));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D. RULE 2 — a missing sentiment is not good news
   ════════════════════════════════════════════════════════════════════════════════════ */

test('a record with no sentiment reads "unknown", not blank and not green', () => {
  const html = render('PostRow', React.createElement(PostRow, {
    post: { surface: 'alert', id: '9', text: 'an unanalysed alert', date: '2026-11-02' },
  }));
  assert.ok(/unknown/.test(html), 'an unscored record showed no verdict at all');
  assert.ok(!html.includes(SENTIMENT_PILL.positive), 'an unscored record was painted as positive');
});

test('the three real sentiments each get their own pill', () => {
  for (const s of ['positive', 'negative', 'neutral']) {
    const html = render('PostRow', React.createElement(PostRow, {
      post: { surface: 'mention', id: '1', text: 't', sentiment: s, date: '2026-11-02' },
    }));
    assert.ok(html.includes(SENTIMENT_PILL[s]), `${s} did not get its pill`);
  }
});

test('a record with no text says so rather than rendering an empty row', () => {
  const html = render('PostRow', React.createElement(PostRow, {
    post: { surface: 'news', id: '3', sentiment: 'neutral', date: '2026-11-02' },
  }));
  assert.ok(/\(no text\)/.test(html));
});

test('a record with no URL renders no dead link', () => {
  const html = render('PostRow', React.createElement(PostRow, {
    post: { surface: 'news', id: '3', text: 't', sentiment: 'neutral', date: '2026-11-02' },
  }));
  assert.ok(!/<a /.test(html), 'rendered a link with no href');
});

test('a record with no date does not print "Invalid Date"', () => {
  const html = render('PostRow', React.createElement(PostRow, {
    post: { surface: 'news', id: '3', text: 't', sentiment: 'neutral' },
  }));
  assert.ok(!/Invalid Date/.test(html));
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E. the disclaimer that stops the numbers being misread
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the page states that sentiment is relative to the leader, not the client', () => {
  const html = render('page', React.createElement(mod.default, {}));
  assert.ok(/relative to each leader/i.test(html),
    'without this line a Negative badge under an opposition name reads as bad news for the client');
  assert.ok(/client-relative/i.test(html), 'the reason the flip exists is not explained anywhere on screen');
});

test('the page offers every window the backend supports', () => {
  const html = render('page', React.createElement(mod.default, {}));
  for (const o of WINDOW_OPTIONS) assert.ok(html.includes(o.label), `missing the ${o.label} option`);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F. helpers
   ════════════════════════════════════════════════════════════════════════════════════ */

test('"all time" sends no days param rather than days=all', () => {
  assert.equal(daysParam('all'), undefined);
  assert.equal(daysParam(''), undefined);
  assert.equal(daysParam(undefined), undefined);
  assert.equal(daysParam('30'), '30');
});

test('the window selector has no empty-string value', () => {
  // A Radix SelectItem with value="" throws at runtime, which is why 'all' is the
  // sentinel and daysParam translates it on the way out.
  for (const o of WINDOW_OPTIONS) assert.notEqual(o.value, '', `${o.label} has an empty value`);
});

test('a permission failure tells the user which permission to ask for', () => {
  const msg = errorCopy({ response: { status: 403 } });
  assert.ok(/permission/i.test(msg));
  assert.equal(errorCopy({ response: { status: 401 } }), msg, '401 and 403 should read the same');
});

test('a 404 points at the deploy, not at the user', () => {
  assert.ok(/restart|deploy/i.test(errorCopy({ response: { status: 404 } })));
});

test('a timeout suggests the filter that actually shrinks the result', () => {
  assert.ok(/minimum mention/i.test(errorCopy({ code: 'ECONNABORTED' })));
});

test('the server message is preferred over the generic one', () => {
  assert.equal(
    errorCopy({ response: { status: 500, data: { message: 'roster not imported for this tenant' } } }),
    'roster not imported for this tenant',
  );
});

test('an error with nothing useful still produces a sentence', () => {
  const msg = errorCopy({});
  assert.ok(msg.length > 10);
  assert.ok(!/undefined/.test(msg));
});

test('every alignment the API can return has a style', () => {
  for (const a of ['ally', 'opposition', 'neutral', 'unknown']) {
    assert.ok(ALIGNMENT_STYLE[a], `no style for alignment "${a}"`);
  }
});
