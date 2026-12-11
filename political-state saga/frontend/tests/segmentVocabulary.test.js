/**
 * segmentVocabulary.test.js — the super-admin vocabulary editor (Section D, T3.2).
 *
 * WHY THIS EXISTS
 * ───────────────
 * This screen is the ONLY writer for mandals and AC keywords, and it stores them
 * as free text that it parses on save and re-formats on load. That round trip is
 * the whole risk: a parse that loses an alias, or a format the parser cannot read
 * back, silently shrinks a tenant's location vocabulary every time an operator
 * opens the seat and presses Save without typing anything.
 *
 * The component under test lives in the SUPERADMIN app, which has no test
 * harness of its own. It is loaded across the boundary rather than copied,
 * because a copied helper stops being the one that ships.
 *
 * WHAT IS SPECIFIC TO THIS SCREEN
 * ───────────────────────────────
 *   · Two different separators on purpose — newline between mandals, comma
 *     between aliases — so `Name: alias, alias` stays readable on one line.
 *   · Round-trip stability. format(parse(x)) must equal x for anything an
 *     operator would actually type, or Save is lossy.
 *   · An empty list is a legitimate value: it is how a bad keyword gets removed.
 *     It must not be confused with "leave this alone".
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const SUPERADMIN_SRC = path.resolve(
  __dirname, '..', '..', '..', 'superadmin', 'frontend', 'src',
);

/**
 * Same loader as sectionEPanels.test.js, with two differences forced by the
 * other app's build:
 *   · an ABSOLUTE path, because the file is outside this app's src/
 *   · `import.meta.env` is rewritten to a plain object. Vite supplies that at
 *     build time; Babel's CommonJS transform rejects the syntax outright, so
 *     without this the file cannot be loaded here at all.
 */
const loadAbsolute = (file, stubs = {}) => {
  const babel = require('@babel/core');
  const source = fs.readFileSync(file, 'utf8')
    .replace(/import\.meta\.env/g, '({ VITE_API_URL: "http://test.invalid" })');
  const code = babel.transformSync(source, {
    presets: [require.resolve('@babel/preset-react')],
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
    configFile: false,
    babelrc: false,
    filename: file,
  }).code;
  const m = new Module(file);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(__filename));
  const realRequire = m.require.bind(m);
  m.require = (request) => (
    Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : realRequire(request)
  );
  m._compile(code, file);
  return m.exports;
};

const STUBS = {
  axios: { __esModule: true, default: { get: async () => ({ data: {} }), put: async () => ({ data: {} }) } },
  'lucide-react': new Proxy({ __esModule: true }, {
    get: (t, p) => (p === '__esModule' ? true : () => null),
  }),
};

const mod = loadAbsolute(path.join(SUPERADMIN_SRC, 'components', 'SegmentVocabularyCard.jsx'), STUBS);
const { parseList, parseMandals, formatMandals } = mod.helpers;
const Card = mod.default;

const render = (name, element) => {
  try {
    return renderToStaticMarkup(element);
  } catch (err) {
    throw new Error(`${name} threw while rendering: ${err.message}`);
  }
};

/* ══ A · keyword list parsing ═══════════════════════════════════════════════ */

test('A. parseList', async (t) => {
  await t.test('A1 splits on commas and newlines alike', () => {
    assert.deepEqual(parseList('TTD, Tirumala\nAlipiri'), ['TTD', 'Tirumala', 'Alipiri']);
  });

  await t.test('A2 trims and drops blanks, so a trailing comma is harmless', () => {
    // An operator deleting the last term leaves "TTD, " behind. Keeping the
    // empty string would store a keyword that matches nothing and shows as a
    // blank row in the list.
    assert.deepEqual(parseList('TTD, ,\n\n  Tirumala  ,'), ['TTD', 'Tirumala']);
  });

  await t.test('A3 empty input is an empty list, not a one-element list', () => {
    for (const v of ['', '   ', '\n', ',', null, undefined]) {
      assert.deepEqual(parseList(v), [], `parseList(${JSON.stringify(v)})`);
    }
  });

  await t.test('A4 non-Latin terms survive intact', () => {
    // Telugu place names are typed in as-is; a Latin-only filter would silently
    // discard every one of them.
    assert.deepEqual(parseList('తిరుపతి, శ్రీకాళహస్తి'), ['తిరుపతి', 'శ్రీకాళహస్తి']);
  });
});

/* ══ B · mandal parsing, where the aliases are ══════════════════════════════ */

test('B. parseMandals', async (t) => {
  await t.test('B1 a bare line is a mandal with no aliases', () => {
    assert.deepEqual(parseMandals('Chandragiri'), [{ name: 'Chandragiri', aliases: [] }]);
  });

  await t.test('B2 text after the colon becomes the aliases', () => {
    assert.deepEqual(
      parseMandals('Renigunta: Renigunda, Renigunta Mandal'),
      [{ name: 'Renigunta', aliases: ['Renigunda', 'Renigunta Mandal'] }],
    );
  });

  await t.test('B3 one mandal per line, and blank lines are ignored', () => {
    const out = parseMandals('Renigunta: Renigunda\n\n  Chandragiri  \n');
    assert.deepEqual(out, [
      { name: 'Renigunta', aliases: ['Renigunda'] },
      { name: 'Chandragiri', aliases: [] },
    ]);
  });

  await t.test('B4 only the FIRST colon splits the line', () => {
    // A name that itself contains a colon would otherwise lose everything after
    // the second one.
    assert.deepEqual(
      parseMandals('Tirupati: Rural: East'),
      [{ name: 'Tirupati', aliases: ['Rural: East'] }],
    );
  });

  await t.test('B5 a line with a colon and nothing before it is dropped', () => {
    // ": Renigunda" has no mandal to attach the alias to. Keeping it would write
    // a nameless entry that can never match and cannot be edited away.
    assert.deepEqual(parseMandals(': Renigunda\nChandragiri'), [{ name: 'Chandragiri', aliases: [] }]);
  });

  await t.test('B6 a colon with no aliases after it yields an empty alias list', () => {
    assert.deepEqual(parseMandals('Chandragiri:'), [{ name: 'Chandragiri', aliases: [] }]);
    assert.deepEqual(parseMandals('Chandragiri:  ,  '), [{ name: 'Chandragiri', aliases: [] }]);
  });

  await t.test('B7 empty input clears the list rather than returning one blank row', () => {
    // Clearing the box is how a wrong mandal gets removed, so this must produce
    // [] — which the endpoint treats as "replace with nothing", not "unchanged".
    for (const v of ['', '   \n  ', null, undefined]) {
      assert.deepEqual(parseMandals(v), [], `parseMandals(${JSON.stringify(v)})`);
    }
  });
});

/* ══ C · the round trip — the actual risk ══════════════════════════════════ */

test('C. format/parse round trip', async (t) => {
  await t.test('C1 format(parse(text)) === text for text an operator would type', () => {
    const typed = 'Renigunta: Renigunda, Renigunta Mandal\nChandragiri';
    assert.equal(formatMandals(parseMandals(typed)), typed);
  });

  await t.test('C2 parse(format(stored)) === stored for a stored list', () => {
    // The load direction. A stored alias lost here disappears from the textarea
    // and is then deleted by the next Save.
    const stored = [
      { name: 'Renigunta', aliases: ['Renigunda'] },
      { name: 'Chandragiri', aliases: [] },
    ];
    assert.deepEqual(parseMandals(formatMandals(stored)), stored);
  });

  await t.test('C3 the trip is STABLE — a second pass changes nothing', () => {
    // An operator who opens a seat and presses Save without typing must not
    // shrink the list. Anything non-idempotent here loses data on every visit.
    const messy = 'Renigunta:  Renigunda ,  Renigunta Mandal \n\n Chandragiri \n';
    const once = formatMandals(parseMandals(messy));
    const twice = formatMandals(parseMandals(once));
    assert.equal(twice, once);
  });

  await t.test('C4 formatMandals tolerates the shapes the API can return', () => {
    // The probe-style rule: a missing field is not a crash. A row with no
    // aliases array, or a null row, comes back from a document written before
    // the field existed.
    assert.equal(formatMandals([{ name: 'A' }]), 'A');
    assert.equal(formatMandals([null, { name: 'A' }, { aliases: ['x'] }]), 'A');
    assert.equal(formatMandals(null), '');
    assert.equal(formatMandals(undefined), '');
  });
});

/* ══ D · the card renders against what the API actually returns ════════════ */

test('D. SegmentVocabularyCard renders', async (t) => {
  await t.test('D1 an unsupported tenant type renders nothing', () => {
    // Police tenants have no constituency map at all.
    assert.equal(render('police', React.createElement(Card, { tenant: { id: 't1' }, type: 'police' })), '');
  });

  await t.test('D2 the initial (not-yet-loaded) state does not crash', () => {
    // First paint happens before the fetch resolves, so `segments` is null.
    const html = render('initial', React.createElement(Card, { tenant: { id: 't1' }, type: 'state' }));
    assert.match(html, /Constituency Vocabulary/);
  });

  await t.test('D3 a tenant with no id does not throw', () => {
    assert.doesNotThrow(() => render('no-tenant', React.createElement(Card, { tenant: null, type: 'state' })));
  });
});
