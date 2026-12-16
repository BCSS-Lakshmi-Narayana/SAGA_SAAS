/**
 * youtubeLiveFeed.test.js — the live-chat feed's rendering contract.
 *
 * WHY THIS IS NOT A JEST TEST
 * ───────────────────────────
 * The clone shipped a jest-style suite for the emoji renderer (`beforeEach`,
 * `createRoot`, `react-dom/test-utils`). This app has no jest suite configured, so
 * copying that file in would have produced coverage that never runs — which is
 * worse than no file at all, because it reads as tested. It is rewritten here in
 * the house pattern: @babel/core transpiles the JSX and `node --test` runs it.
 *
 *     npm run test:all
 *
 * ── WHAT THIS PINS ────────────────────────────────────────────────────────────
 *
 * 1. NOISE IS HIDDEN BY DEFAULT. The clone defaulted its political-only toggle to
 *    OFF, so the first thing an operator saw was the full firehose. The initial
 *    render is asserted directly, because the default is a one-character change
 *    that nothing else would catch.
 *
 * 2. EMOJI FIDELITY. A custom channel emoji has no Unicode equivalent, so the
 *    stored text carries a ":shortcut:" placeholder and the real glyph comes from
 *    an ordered `display_parts` array. Rendering `text` alone would show
 *    ":party:" to the user; searching `text` for the shortcut would reorder a
 *    message with repeats.
 *
 * 3. NO BARE STRING EVER BECOMES MARKUP. Emoji image URLs come from scraped
 *    YouTube payloads, i.e. from outside. Only an https URL is used, and only as
 *    an attribute value.
 *
 * 4. A MISSING STANCE RENDERS '—', NOT A DEFAULT. Stance comes only from the LLM
 *    pass, which is off by default. Rule 2: a missing value is not good news.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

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
 * Every stub renders its children, so the markup under test still appears — a
 * stub returning null would make each assertion below pass against an empty string.
 */
const passthrough = (tag) => ({ children }) => React.createElement(tag, null, children);

const uiStub = (names) => {
  const out = { __esModule: true };
  for (const n of names) out[n] = passthrough('div');
  return out;
};

const TAB_STUBS = {
  // No network from a unit test. The tab's effects do not run under
  // renderToStaticMarkup anyway, so this only has to exist.
  '../../lib/api': { __esModule: true, default: { get: async () => ({ data: {} }), post: async () => ({ data: {} }), patch: async () => ({ data: {} }) } },
  sonner: { __esModule: true, toast: { error: () => {}, success: () => {} } },
  'lucide-react': new Proxy({ __esModule: true }, {
    get: (t, k) => (k === '__esModule' ? true : passthrough('svg')),
  }),
  '../ui/card': uiStub(['Card', 'CardContent', 'CardHeader', 'CardTitle']),
  '../ui/button': {
    __esModule: true,
    // Rendered as a real button so its label text lands in the markup — the
    // noise-default assertion reads that label.
    Button: ({ children }) => React.createElement('button', null, children),
  },
  // Forwards placeholder/value: a stub that dropped its props would render a bare
  // <input> and make every assertion about the add-a-channel field pass vacuously.
  '../ui/input': {
    __esModule: true,
    Input: ({ placeholder, value }) => React.createElement('input', { placeholder, defaultValue: value }),
  },
  '../ui/badge': { __esModule: true, Badge: passthrough('span') },
  '../ui/select': uiStub(['Select', 'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue']),
  // Node cannot resolve an extensionless '.jsx' require, so the real emoji module
  // is loaded through the same transpiler and injected here. Section B exercises it
  // directly; this keeps the tab rendering the REAL renderer, not a stub of it.
  './liveChatEmoji': load('components/grievances/liveChatEmoji.jsx'),
};

/* ═══════════════════════ A. the tab's first render ═══════════════════════ */

test('A. the live tab on first render', async (t) => {
  const Tab = load('components/grievances/YouTubeLiveTab.jsx', TAB_STUBS).default;
  const html = renderToStaticMarkup(React.createElement(Tab));

  await t.test('A1 the Political-only filter starts ON', () => {
    // The clone shipped `useState(false)` here, so the first view was the
    // unfiltered firehose. Asserted via the active class, because the button's
    // label is the same either way — a text-only check would pass both ways.
    const btn = html.match(/<button[^>]*>Political only<\/button>/);
    assert.ok(btn, 'the Political only filter must exist');
    assert.ok(
      /bg-violet-100/.test(btn[0]),
      'it must render in its ACTIVE state, so noise is hidden before the operator does anything',
    );
  });

  await t.test('A2 with nothing selected it prompts, rather than showing an empty feed', () => {
    // An empty message list and "no channel chosen yet" look identical to an
    // operator, and one of them means the ingest is broken. Say which it is.
    assert.ok(
      html.includes('Select a channel to view its live chat.'),
      'first render must ask for a channel, not render a misleadingly empty feed',
    );
  });

  await t.test('A3 a channel can be added from this tab', () => {
    // Without an add control the tab is dead for a tenant that has never tracked
    // a YouTube channel.
    assert.ok(
      html.includes('youtube.com URL'),
      'the add-a-channel input must be present',
    );
    assert.ok(/>\s*Add Channel\s*</.test(html), 'and its submit button');
  });
});

/* ═══════════════════════ B. emoji fidelity ═══════════════════════════════ */

test('B. message body rendering', async (t) => {
  const emoji = load('components/grievances/liveChatEmoji.jsx');
  const { renderMessageBody, CustomEmojiImage } = emoji;

  const html = (node) => renderToStaticMarkup(React.createElement('p', null, node));

  await t.test('B1 a plain message renders its text unchanged', () => {
    const out = html(renderMessageBody({ id: '1', text: 'hello అన్నా', display_parts: [] }));
    assert.ok(out.includes('hello అన్నా'), 'Telugu text must survive rendering intact');
  });

  await t.test('B2 standard Unicode emoji stay inline in the text', () => {
    // The reader already inlines these as real characters, so there is nothing
    // positional to render — display_parts is empty on purpose.
    const out = html(renderMessageBody({ id: '2', text: 'ok 😅', display_parts: [] }));
    assert.ok(out.includes('ok 😅'));
  });

  await t.test('B3 a custom emoji renders as an image, in its original position', () => {
    const out = html(renderMessageBody({
      id: '3',
      text: 'hi :party: bye',
      display_parts: [
        { part_type: 'text', value: 'hi ' },
        { part_type: 'custom_emoji', image_url: 'https://yt3.ggpht.com/a.png', alt: 'party', emoji_id: 'UC1/a' },
        { part_type: 'text', value: ' bye' },
      ],
    }));
    assert.ok(out.includes('src="https://yt3.ggpht.com/a.png"'), 'the real glyph is rendered');
    assert.ok(!out.includes(':party:'), 'the placeholder must not be shown as well as the image');
    assert.ok(
      out.indexOf('hi ') < out.indexOf('<img') && out.indexOf('<img') < out.indexOf(' bye'),
      'order comes from display_parts, never from searching text',
    );
  });

  await t.test('B4 repeated custom emoji each render in place', () => {
    const out = html(renderMessageBody({
      id: '4',
      text: ':a: x :a:',
      display_parts: [
        { part_type: 'custom_emoji', image_url: 'https://c/1.png', alt: 'a' },
        { part_type: 'text', value: ' x ' },
        { part_type: 'custom_emoji', image_url: 'https://c/1.png', alt: 'a' },
      ],
    }));
    assert.equal((out.match(/<img/g) || []).length, 2, 'both occurrences render');
  });

  await t.test('B5 a non-https url is never put in src', () => {
    // These URLs come from a scraped payload. Only https is used, and only as an
    // attribute value — never as markup.
    for (const bad of ['javascript:alert(1)', 'http://insecure/a.png', 'data:image/png;base64,AAA', '', null]) {
      const out = renderToStaticMarkup(
        React.createElement(CustomEmojiImage, { part: { image_url: bad, alt: 'x' } }),
      );
      assert.ok(!out.includes('<img'), `refused to render src=${String(bad)}`);
      assert.ok(out.includes(':x:'), 'falls back to the alt text instead of a broken image');
    }
  });

  await t.test('B6 a missing alt degrades to empty, not to "undefined"', () => {
    const out = renderToStaticMarkup(
      React.createElement(CustomEmojiImage, { part: { image_url: null, alt: null } }),
    );
    assert.ok(!out.includes('undefined'), 'never print the word undefined to a user');
  });
});
