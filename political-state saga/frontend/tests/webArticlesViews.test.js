/**
 * webArticlesViews.test.js — what the two new Web Articles views promise on screen.
 *
 *     npm run test:all
 *
 * Same house pattern as youtubeLiveFeed.test.js: @babel/core transpiles the JSX
 * and `node --test` runs it. There is no jest suite in this app, so a jest-style
 * file would read as coverage while never running.
 *
 * ── WHAT THIS PINS ────────────────────────────────────────────────────────────
 *
 * 1. A LIVE RESULT IS LABELLED UNSCORED. The clone renders live results through
 *    RssNewsCard, which draws a stance chip — and a live result has been through
 *    no pipeline, so that chip resolves off an empty object and lands on
 *    "neutral". RULE 2: a missing value is not good news. The card must say so
 *    instead, and must draw no verdict.
 *
 * 2. AN UNDATED RESULT SAYS SO. Google News sometimes sends a pubDate that will
 *    not parse. Showing today's date there would put the result inside every date
 *    range an operator picks and sort it to the top as the freshest find.
 *
 * 3. UNSCORED ARTICLES ARE THEIR OWN NUMBER, NEVER NEUTRAL. The district panel's
 *    bars split on the client-relative reading; what nothing has scored is
 *    carried separately, because "we have not read this" and "this is neutral"
 *    are different facts and merging them overstates what the panel knows.
 *
 * 4. NOTHING FROM A FETCHED PAYLOAD BECOMES MARKUP. Live results come from a
 *    scraped feed; links are used as attribute values and only when https.
 *
 * Note on scope: `renderToStaticMarkup` does not run effects, so these assert the
 * FIRST render and the pure helpers. What a populated panel counts is proven
 * against a real database in backend/tests/e2e/webArticles.e2e.js.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/** Transpile and load one JSX module from src/, with `stubs` for its imports. */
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

/** An api stub that never resolves, so the first render is what gets asserted. */
const apiStub = {
  __esModule: true,
  default: {
    get: () => new Promise(() => {}),
    delete: () => new Promise(() => {}),
  },
};

const render = (el) => renderToStaticMarkup(el);

/* ═══════════════════════ A. the Live view ══════════════════════════════════ */

test('A. the Live view', async (t) => {
  const mod = load('components/grievances/WebArticlesLiveTab.jsx', { '../../lib/api': apiStub });
  const LiveTab = mod.default;
  const { LiveArticleCard } = mod;

  await t.test('A1 a live result is labelled unscored and carries no verdict chip', () => {
    const html = render(React.createElement(LiveArticleCard, {
      article: {
        id: 'live-1',
        title: 'Water supply restored',
        source: 'Eenadu',
        summary: 'Mains repaired overnight.',
        publishedAt: '2026-12-15T10:00:00.000Z',
        url: 'https://eenadu.net/story',
      },
    }));

    assert.match(html, /Not analysed/, 'the card must say the result was never scored');
    // The stance vocabulary this app renders elsewhere. None of it may appear
    // here, because nothing produced a verdict for a live result.
    for (const word of ['Supportive', 'Opposing', 'Positive', 'Negative', 'Neutral', 'Moderate']) {
      assert.ok(!html.includes(word), `a live result must not be labelled "${word}"`);
    }
  });

  await t.test('A2 an unreadable date renders as unknown, not as a date', () => {
    const html = render(React.createElement(LiveArticleCard, {
      article: { id: 'live-2', title: 'No date', source: 'Sakshi', publishedAt: null, url: 'https://x/1' },
    }));

    assert.match(html, /Date unknown/, 'a missing date is stated, not filled in');
    assert.ok(!/\d{4}/.test(html.replace(/https?:\/\/\S+/g, '')), 'no year is rendered for an undated result');
  });

  await t.test('A3 the result link is an https attribute value and opens safely', () => {
    const html = render(React.createElement(LiveArticleCard, {
      article: { id: 'live-3', title: 'T', source: 'S', publishedAt: null, url: 'https://eenadu.net/a?b=c' },
    }));

    assert.match(html, /href="https:\/\/eenadu\.net\/a\?b=c"/);
    assert.match(html, /rel="noopener noreferrer"/, 'an outbound link must not hand over window.opener');
    assert.match(html, /target="_blank"/);
  });

  await t.test('A4 a card with no url renders no link at all', () => {
    const html = render(React.createElement(LiveArticleCard, {
      article: { id: 'live-4', title: 'T', source: 'S', publishedAt: null, url: '' },
    }));
    assert.ok(!html.includes('<a '), 'an absent url must not produce an empty href');
  });

  await t.test('A5 the first render invites a search rather than reporting no results', () => {
    const html = render(React.createElement(LiveTab, { suggestions: [] }));

    assert.match(html, /Search the web for a keyword/,
      'before any search, the empty state must not read as "nothing found"');
    assert.ok(!/Nothing found/.test(html), 'nothing has been searched yet');
    assert.match(html, /not stored/, 'the view states that results are not kept');
  });

  await t.test('A6 the tenant\'s own keywords become the quick searches', () => {
    const html = render(React.createElement(LiveTab, {
      suggestions: ['water supply', 'road works', 'ration card'],
    }));

    assert.match(html, /Your keywords/);
    for (const kw of ['water supply', 'road works', 'ration card']) {
      assert.ok(html.includes(kw), `"${kw}" must be offered as a quick search`);
    }
    // The clone hardcoded six Karnataka queries naming its own client's leaders.
    for (const leaked of ['Shivakumar', 'Karnataka', 'Siddaramaiah', 'Bengaluru']) {
      assert.ok(!html.includes(leaked), `another state's politics must not be hardcoded here ("${leaked}")`);
    }
  });

  await t.test('A7 only the first six keywords are offered, de-duplicated', () => {
    const many = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
    const html = render(React.createElement(LiveTab, { suggestions: [...many, 'a1', 'a2'] }));

    assert.ok(html.includes('a6'), 'the sixth keyword is offered');
    assert.ok(!html.includes('a7'), 'the seventh is not — the chip row is bounded');
    const a1Count = (html.match(/>a1</g) || []).length;
    assert.equal(a1Count, 1, 'a repeated keyword appears once');
  });
});

/* ═══════════════════════ B. the district panel ═════════════════════════════ */

test('B. the district panel', async (t) => {
  const mod = load('components/grievances/DistrictNewsPanel.jsx', {
    '../../lib/api': apiStub,
    './RssNewsCard': { __esModule: true, RssNewsCard: () => React.createElement('div', null, 'card') },
  });
  const Panel = mod.default;
  const { sumOutlets, clientRelativeShare } = mod;

  await t.test('B1 what nothing has scored is its own number, not neutral', () => {
    const totals = sumOutlets([
      { source_name: 'Eenadu', count: 10, client: { positive: 2, neutral: 1, negative: 3 }, coverage: { from_client_sentiment: 6 } },
    ]);

    assert.equal(totals.total, 10);
    assert.equal(totals.unscored, 4, 'ten rows with six read leaves four unscored');
    assert.equal(totals.neutral, 1, 'the unscored four must NOT be folded into neutral');
    assert.equal(totals.positive, 2, 'and certainly not into positive');
  });

  await t.test('B2 an outlet with no analysis at all reports every row as unscored', () => {
    const totals = sumOutlets([{ source_name: 'Andhra Jyothy', count: 4, client: {}, coverage: {} }]);

    assert.equal(totals.unscored, 4);
    assert.equal(totals.positive, 0, 'RULE 2: no verdict is not a good verdict');
    assert.equal(totals.negative, 0);
    assert.equal(clientRelativeShare(totals), 0, 'coverage must report that nothing here was read');
  });

  await t.test('B3 an empty district sums to zeros without dividing by zero', () => {
    const totals = sumOutlets([]);
    assert.deepEqual(totals, { total: 0, positive: 0, neutral: 0, negative: 0, unscored: 0, fromClient: 0 });
    assert.equal(clientRelativeShare(totals), 0);
  });

  await t.test('B4 coverage is the share actually read, not the share labelled', () => {
    const totals = sumOutlets([
      { source_name: 'A', count: 4, client: { positive: 4 }, coverage: { from_client_sentiment: 1 } },
    ]);
    assert.equal(clientRelativeShare(totals), 25,
      'four rows showing a verdict with one truly scored is 25% coverage, not 100%');
  });

  await t.test('B5 the first render offers the seats it was given and names none itself', () => {
    const html = render(React.createElement(Panel, { constituencies: ['GUNTUR WEST', 'GUNTUR EAST'] }));

    assert.match(html, /District News Coverage/);
    assert.ok(html.includes('GUNTUR WEST'), 'the seats come from the caller');
    assert.ok(html.includes('GUNTUR EAST'));
  });

  await t.test('B6 with no seats available it says so instead of showing an empty picker', () => {
    const html = render(React.createElement(Panel, { constituencies: [] }));
    assert.match(html, /No constituencies available/);
  });

  await t.test('B7 delete is off until the endpoint says otherwise', () => {
    // canDelete defaults false and the panel replaces it with the answer from its
    // OWN request — so an operator who never opened the articles feed is not
    // silently denied, and one without permission is never offered the control.
    const html = render(React.createElement(Panel, { constituencies: ['X'] }));
    assert.ok(!/Delete/i.test(html), 'nothing deletable is drawn before permission is known');
  });
});
