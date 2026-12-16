/**
 * tenantLanguages.test.js — the language a screen shows is the CLIENT'S language.
 *
 *     npm run test:all
 *
 * ── WHAT THIS PINS ────────────────────────────────────────────────────────────
 *
 * 1. NO CODE IS EVER RENDERED AS A LANGUAGE NOBODY DETECTED. The news card's
 *    chip table held four codes and fell back to EN, so a Marathi article in a
 *    Marathi client's feed was labelled English. The chip now comes from the code
 *    itself, and a missing or unresolvable code renders '?'.
 *
 * 2. A PICKER OFFERS THE CLIENT'S LANGUAGES, NOT A FIXED TRIPLE. The keyword and
 *    event forms hardcoded English / Hindi / Telugu. A Punjab client typed Punjabi
 *    keywords into a form that could only file them as one of three other things.
 *
 * 3. AN EVENT'S OWN LANGUAGES ARE NEVER HIDDEN. A language dropped from a
 *    client's configuration still has keywords stored under it. A tab list built
 *    only from the current configuration would hide them AND resubmit them.
 *
 * 4. KEYWORDS ROUND-TRIP WITHOUT BEING RELABELLED. The old edit path folded
 *    wildcard ('all') keywords into the English box, so opening an event and
 *    saving it unchanged silently refiled them as English.
 *
 * Note on scope: `renderToStaticMarkup` does not run effects, so a component's
 * first render is what is assertable here; the pure helpers carry the rest. What
 * the API accepts is pinned in backend/tests/plumbing/tenantLanguages.test.js.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/** Transpile and load one module from src/, with `stubs` for its imports. */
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

/** An api stub that never resolves, so the FIRST render is what gets asserted. */
const apiStub = { __esModule: true, default: { get: () => new Promise(() => {}) } };

const render = (el) => renderToStaticMarkup(el);

/* ═════════════════════ A. the chip helper ══════════════════════════════════ */

test('A. languageChip', async (t) => {
  const { languageChip, WILDCARD } = load('lib/tenantLanguages.js', { './api': apiStub });

  await t.test('A1 a code this build never heard of renders as itself, not as EN', () => {
    assert.strictEqual(languageChip('mr').label, 'MR');
    assert.strictEqual(languageChip('kok').label, 'KOK');
    // The bug this replaced: anything outside en/te/pa/hi came back labelled EN.
    assert.notStrictEqual(languageChip('mr').label, 'EN');
  });

  await t.test('A2 a missing or unresolvable language says so', () => {
    for (const absent of [undefined, null, '', '   ', 'unknown', 'UNKNOWN']) {
      assert.strictEqual(languageChip(absent).label, '?', `${JSON.stringify(absent)} must not name a language`);
    }
  });

  await t.test('A3 the chip is case- and whitespace-insensitive', () => {
    assert.strictEqual(languageChip(' MR ').label, 'MR');
    assert.deepStrictEqual(languageChip(' EN ').color, languageChip('en').color);
  });

  await t.test('A4 a colour is always returned, so a chip never renders unstyled', () => {
    for (const code of ['en', 'mr', 'kok', 'unknown', '', WILDCARD.code]) {
      assert.match(languageChip(code).color, /bg-\S+/, `no colour for ${JSON.stringify(code)}`);
    }
  });

  await t.test('A5 the same code always gets the same colour', () => {
    assert.strictEqual(languageChip('kok').color, languageChip('kok').color);
    assert.notStrictEqual(languageChip('kok').color, languageChip('en').color);
  });
});

/* ═════════════════════ B. the news card chip ═══════════════════════════════ */

test('B. RssNewsCard', async (t) => {
  // The real lib/tenantLanguages -- that is the subject -- with everything the
  // card needs besides it reduced to the smallest thing that renders.
  const langs = load('lib/tenantLanguages.js', { './api': apiStub });
  const noop = () => null;
  const Card = load('components/grievances/RssNewsCard.jsx', {
    '../../lib/tenantLanguages': langs,
    '../../lib/utils': { cn: (...a) => a.filter(Boolean).join(' ') },
    '../../lib/sentiment': { getNewsStance: () => null, getNewsSentiment: () => null, needsReview: () => false },
    '../StanceBadge': { VerdictBadge: noop, StanceBadge: noop, default: noop },
    'lucide-react': new Proxy({}, { get: () => noop }),
  }).default;

  const article = (over = {}) => ({
    _id: 'a1',
    title: 'Water supply restored',
    source_name: 'Eenadu',
    published_at: '2026-12-15T10:00:00.000Z',
    link: 'https://eenadu.net/story',
    ...over,
  });

  await t.test('B1 a Marathi article is not chipped English', () => {
    const html = render(React.createElement(Card, { article: article({ language: 'mr' }) }));
    assert.ok(html.includes('>MR<'), 'the article\'s own language must be on the chip');
    assert.ok(!html.includes('>EN<'), 'the old table fell back to EN for every unlisted code');
  });

  await t.test('B2 an article with no language is chipped "?", not English', () => {
    const html = render(React.createElement(Card, { article: article({}) }));
    assert.ok(html.includes('>?<'));
    assert.ok(!html.includes('>EN<'));
  });
});

/* ═════════════════ C. the event forms' language buckets ════════════════════ */

test('C. event keyword buckets', async (t) => {
  // Events.js is a page, not a component: these helpers are read from its source
  // and evaluated, which is enough to pin the two round-trip rules without
  // mounting the whole page.
  const src = fs.readFileSync(path.resolve(__dirname, '../src/pages/Events.js'), 'utf8');

  const pick = (name) => {
    const at = src.indexOf(`const ${name} = `);
    assert.ok(at > -1, `${name} not found in Events.js`);
    // Up to the first line that closes the arrow function at column 0.
    const end = src.indexOf('\n};', at);
    assert.ok(end > at, `could not find the end of ${name}`);
    return src.slice(at, end + 3);
  };

  const helpers = ['splitKeywords', 'groupKeywordsByLanguage', 'keywordsFromBuckets', 'languageTabsFor']
    .map(pick).join('\n');
  // eslint-disable-next-line no-new-func
  const scope = new Function('WILDCARD', `${helpers}\nreturn { splitKeywords, groupKeywordsByLanguage, keywordsFromBuckets, languageTabsFor };`)({ code: 'all', label: 'All languages' });

  await t.test('C1 a wildcard keyword stays wildcard, it is not folded into English', () => {
    const grouped = scope.groupKeywordsByLanguage([
      { keyword: 'Modi', language: 'all' },
      { keyword: 'ਵੋਟ', language: 'pa' },
    ]);
    assert.strictEqual(grouped.all, 'Modi');
    assert.strictEqual(grouped.pa, 'ਵੋਟ');
    // The old edit path put 'all' keywords in the English box, so saving an
    // untouched event refiled them as English.
    assert.ok(!('en' in grouped));
  });

  await t.test('C2 a keyword with no language lands in the wildcard bucket', () => {
    const grouped = scope.groupKeywordsByLanguage([{ keyword: 'Modi' }]);
    assert.strictEqual(grouped.all, 'Modi');
    assert.ok(!('en' in grouped), 'an unstated language is not English');
  });

  await t.test('C3 buckets round-trip through the API shape unchanged', () => {
    const original = [
      { keyword: 'ਵੋਟ', language: 'pa' },
      { keyword: 'ਸਭਾ', language: 'pa' },
      { keyword: 'Modi', language: 'all' },
    ];
    const back = scope.keywordsFromBuckets(scope.groupKeywordsByLanguage(original));
    assert.deepStrictEqual(
      [...back].sort((a, b) => a.keyword.localeCompare(b.keyword)),
      [...original].sort((a, b) => a.keyword.localeCompare(b.keyword)),
    );
  });

  await t.test('C4 the tab list is the client\'s languages plus the wildcard', () => {
    assert.deepStrictEqual(scope.languageTabsFor(['pa', 'en'], {}), ['pa', 'en', 'all']);
    // Not a fixed te/hi/en triple.
    assert.ok(!scope.languageTabsFor(['pa'], {}).includes('te'));
  });

  await t.test('C5 a language the event carries but the client dropped still gets a tab', () => {
    const tabs = scope.languageTabsFor(['pa'], { ta: 'தேர்தல்' });
    assert.ok(tabs.includes('ta'), 'hidden keywords would be resubmitted invisibly');
    assert.strictEqual(new Set(tabs).size, tabs.length, 'no duplicate tabs');
  });

  await t.test('C6 an empty client list still offers the wildcard, and nothing else', () => {
    // Before the fetch lands there is no list. Offering English here would be a
    // guess; offering nothing at all would leave no box to type in.
    assert.deepStrictEqual(scope.languageTabsFor([], {}), ['all']);
  });
});

/* ══════════════ D. no screen carries its own language list ═════════════════ */

test('D. no hardcoded language list survives in the UI', async (t) => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, '../src', p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')   // the history of the old lists is documented on purpose
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\/.*$/gm, '');

  await t.test('D1 the keyword pickers no longer name three languages in markup', () => {
    for (const p of ['pages/Settings.js', 'pages/Grievances.js', 'pages/Events.js']) {
      const code = read(p);
      assert.doesNotMatch(code, /value="te">\s*Telugu/, `${p} still hardcodes a Telugu option`);
      assert.doesNotMatch(code, /value="hi">\s*Hindi/, `${p} still hardcodes a Hindi option`);
      assert.doesNotMatch(code, /SelectItem value="te"/, `${p} still hardcodes a Telugu option`);
    }
  });

  await t.test('D2 every language-bearing screen reads the client\'s list', () => {
    for (const p of ['pages/Settings.js', 'pages/Grievances.js', 'pages/Events.js']) {
      assert.match(read(p), /useTenantLanguages/, `${p} does not read the client's languages`);
    }
  });

  await t.test('D3 transliteration uses the keyword\'s own language', () => {
    const code = read('pages/Settings.js');
    // The old ternary sent Hindi for everything that was not Telugu, so a Punjabi
    // keyword came back in Devanagari.
    assert.doesNotMatch(code, /'hi-t-i0-und'/);
    assert.match(code, /\$\{newKeyword\.language\}-t-i0-und/);
  });

  await t.test('D4 the tenant app no longer offers to add or remove a language', () => {
    const code = read('pages/Grievances.js');
    // The API answers 403; a button that always fails is worse than no button.
    assert.doesNotMatch(code, /handleAddRssLanguage|handleDeleteRssLanguage/);
    assert.doesNotMatch(code, /Remove language/);
  });
});
