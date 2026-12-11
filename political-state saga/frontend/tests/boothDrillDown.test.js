/**
 * boothDrillDown.test.js — the booth electors + sentiment panel (Section D / T2.4).
 *
 * WHY THIS EXISTS
 * ───────────────
 * Same reason as briefPanels.test.js: there is no jsdom suite here, so a panel
 * that throws on a payload the backend genuinely produces blanks the screen and
 * is caught by eye, once, if at all.
 *
 * WHAT IS SPECIFIC TO THIS PANEL
 * ──────────────────────────────
 *   · `sentiment.scope` has three values and the caveat matters more than the
 *     number. There is no booth id on a grievance — posts are placed to a
 *     CONSTITUENCY — so a seat-wide figure shown as a booth figure is a
 *     confident wrong answer, and the two are indistinguishable without the
 *     note. `none` means nothing could be matched, not that feeling is neutral.
 *   · The ECI export leaves names, house numbers, ages and genders blank on
 *     real rows (~1,900 blank names per seat). Every one must render as an em
 *     dash, not as an empty cell that reads like a broken component.
 *   · Under a filter, both the filtered and unfiltered totals have to show, or
 *     the booth looks like it shrank.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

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

const STUBS = {
  '../lib/api': { __esModule: true, default: { get: async () => ({ data: {} }) } },
  'lucide-react': new Proxy({ __esModule: true }, {
    get: (t, p) => (p === '__esModule' ? true : () => null),
  }),
};

const mod = load('components/BoothDrillDown.jsx', STUBS);
const Panel = mod.default;
const { SCOPE_NOTE, Bar } = mod;

const render = (name, element) => {
  try {
    return renderToStaticMarkup(element);
  } catch (err) {
    throw new Error(`${name} threw while rendering: ${err.message}`);
  }
};

/* ══ A · the scope note ═════════════════════════════════════════════════════ */

test('A. SCOPE_NOTE', async (t) => {
  await t.test('A1 all three scopes have a note, and they say different things', () => {
    const l = SCOPE_NOTE.locality('Renigunta');
    const c = SCOPE_NOTE.constituency('Tirupati');
    const n = SCOPE_NOTE.none();
    for (const [k, v] of Object.entries({ locality: l, constituency: c, none: n })) {
      assert.ok(v && v.length > 10, `${k} must have a real note`);
    }
    assert.notEqual(l, c);
    assert.notEqual(c, n);
  });

  await t.test('A2 the constituency note says the figure is NOT the booth\'s', () => {
    // This is the whole point: without it, a seat-wide number is read as this
    // booth's number.
    const note = SCOPE_NOTE.constituency('Tirupati');
    assert.match(note, /No post mentions this locality/i);
    assert.match(note, /Tirupati/);
  });

  await t.test('A3 the none note blames missing data, not neutral feeling', () => {
    assert.match(SCOPE_NOTE.none(), /no locality recorded/i);
    assert.ok(!/neutral/i.test(SCOPE_NOTE.none()));
  });
});

/* ══ B · Bar ════════════════════════════════════════════════════════════════ */

test('B. Bar', async (t) => {
  await t.test('B1 shows the count AND the share', () => {
    // A bare "50%" over 4 posts reads like a trend.
    const html = render('bar', React.createElement(Bar, { label: 'Negative', value: 2, total: 4 }));
    assert.match(html, /2/);
    assert.match(html, /50%/);
  });

  await t.test('B2 a zero total renders an em dash, never 0%', () => {
    // RULE 2: nothing measured is not 0% negative.
    const html = render('bar-zero', React.createElement(Bar, { label: 'Negative', value: 0, total: 0 }));
    // TEXT only. The markup legitimately carries style="width:0%" for an empty
    // bar, and matching the raw HTML tests the stylesheet rather than the figure.
    const text = html.replace(/<[^>]*>/g, ' ');
    assert.match(text, /—/);
    assert.ok(!/0\s*%/.test(text), 'an unmeasured share must not print as 0%');
  });

  await t.test('B3 does not throw on missing numbers', () => {
    assert.doesNotThrow(() => render('bar-undef', React.createElement(Bar, {})));
  });
});

/* ══ C · the panel renders against real payload shapes ═════════════════════ */

test('C. BoothDrillDown renders', async (t) => {
  const base = { constituency: 'Tirupati', part: 42, ac: 'Tirupati', year: 2025, locality: 'Renigunta' };

  await t.test('C1 the first paint (nothing fetched yet) does not crash', () => {
    const html = render('initial', React.createElement(Panel, base));
    assert.match(html, /Part 42/);
    assert.match(html, /Renigunta/);
  });

  await t.test('C2 a booth with no locality still renders', () => {
    // The ECI summary row leaves locality blank on real booths.
    const html = render('no-locality', React.createElement(Panel, { ...base, locality: '' }));
    assert.match(html, /Unknown locality/);
  });

  await t.test('C3 no part and no seat do not throw', () => {
    assert.doesNotThrow(() => render('empty', React.createElement(Panel, { constituency: 'X' })));
  });
});

/* ══ D · the source contract the backend depends on ═══════════════════════ */

test('D. request contract', async (t) => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/components/BoothDrillDown.jsx'), 'utf8');

  await t.test('D1 `ac` is ALWAYS sent', () => {
    // The URL can name an area, and part 42 exists in every seat — the backend
    // answers AC_REQUIRED rather than guessing, so omitting this breaks the panel.
    assert.match(src, /const p = \{ ac, page, pageSize: PAGE_SIZE \}/);
    assert.match(src, /params: \{ ac, \.\.\.\(year \? \{ year \} : \{\}\), days: 90 \}/);
  });

  await t.test('D2 sentiment failing never blocks the roster', () => {
    // It aggregates grievances and can legitimately find nothing or error; the
    // electors are the point of the panel.
    assert.match(src, /Promise\.allSettled/);
  });

  await t.test('D3 search is debounced', () => {
    // Every keystroke is a query against the booth.
    assert.match(src, /setTimeout\(\(\) => \{ setDebounced\(search\); setPage\(1\); \}, 300\)/);
  });

  await t.test('D4 both totals are shown while filtering', () => {
    assert.match(src, /\$\{fmtNum\(voters\.total\)\} of \$\{fmtNum\(voters\.total_unfiltered\)\}/);
  });

  await t.test('D5 the modal clears the panel when the roll changes', () => {
    // Keyed on a part NUMBER, which exists in every seat and every year.
    const modal = fs.readFileSync(path.resolve(__dirname, '../src/components/BoothLevelModal.jsx'), 'utf8');
    assert.match(modal, /useEffect\(\(\) => \{ setOpenPart\(null\); \}, \[constituency, seatKey, year\]\)/);
    // And it passes the seat actually on screen, not the URL name.
    assert.match(modal, /ac=\{data\?\.selected_seat \|\| data\?\.constituency \|\| ''\}/);
  });
});
