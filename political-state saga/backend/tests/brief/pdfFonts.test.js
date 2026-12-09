/**
 * pdfFonts — the embedder, and the guarantee that an exported report is self-contained.
 *
 * WHY THIS SUITE EXISTS
 * ─────────────────────
 * The failure it guards against is invisible until a client opens the PDF: Indic text
 * printed as empty boxes. Nothing throws, the HTML is correct, the PDF is produced, and
 * the only symptom is a document the reader cannot read. So the properties are asserted
 * here rather than discovered there.
 *
 *     node --test tests/brief/pdfFonts.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  embedFonts, fontStatus, fontFaceCss, resetCache, REPORT_FONT_STACK, FONT_DIR,
} = require('../../src/utils/pdfFonts');

/* ════════════════════════════════════════════════════════════════════════════════════
 * A. THE ASSETS ARE ACTUALLY THERE
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('the font directory exists and carries a stylesheet', () => {
  assert.ok(fs.existsSync(FONT_DIR), `missing font directory: ${FONT_DIR}`);
  assert.ok(fs.existsSync(path.join(FONT_DIR, 'fonts.css')), 'fonts.css must ship with the faces');
});

test('every url() in fonts.css resolves to a file on disk', () => {
  // A dangling reference degrades silently: that face falls back and only that script
  // prints wrong, which is the hardest version of this bug to notice.
  const css = fs.readFileSync(path.join(FONT_DIR, 'fonts.css'), 'utf8');
  const refs = [...css.matchAll(/url\(([^)]+?\.(?:ttf|otf|woff2|woff))\)/gi)]
    .map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''));
  assert.ok(refs.length > 0, 'fonts.css should reference at least one face');
  for (const r of refs) {
    assert.ok(fs.existsSync(path.join(FONT_DIR, r)), `fonts.css references a missing file: ${r}`);
  }
});

test('TELUGU IS PRESENT — the script both live state tenants write in', () => {
  /**
   * The clone shipped Latin, Devanagari and Kannada and NO Telugu, because its client was
   * Karnataka. Porting its font set unchanged would have printed both of our tenants'
   * own language as boxes in every exported report. This assertion is the regression
   * guard for that specific mistake.
   */
  const css = fs.readFileSync(path.join(FONT_DIR, 'fonts.css'), 'utf8');
  assert.match(css, /Noto Sans Telugu/, 'a Telugu face must be declared');
  const st = fontStatus();
  assert.ok(
    st.embedded.some((f) => /telugu/i.test(f)),
    `a Telugu font file must actually embed; embedded: ${st.embedded.join(', ')}`,
  );
});

test('the other scripts a state tenant needs are present too', () => {
  const css = fs.readFileSync(path.join(FONT_DIR, 'fonts.css'), 'utf8');
  for (const family of ['Inter', 'Noto Sans Kannada', 'Noto Sans Devanagari']) {
    assert.match(css, new RegExp(family), `${family} must be declared`);
  }
});

test('the declared stack names every shipped script, so a template cannot forget one', () => {
  // Naming only 'Inter' in a report is exactly what makes Telugu print as boxes.
  for (const family of ['Inter', 'Noto Sans Telugu', 'Noto Sans Kannada', 'Noto Sans Devanagari']) {
    assert.ok(REPORT_FONT_STACK.includes(family), `the stack omits ${family}`);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * B. THE DOCUMENT IS SELF-CONTAINED
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('no non-data url() survives embedding', () => {
  /**
   * This is the property the PDF route's empty allowlist depends on. If any face were
   * still fetched over the network, blocking every request would make it fall back —
   * so this assertion and that allowlist are one decision tested in two places.
   */
  const css = fontFaceCss();
  assert.ok(css, 'fonts should embed in this checkout');
  const remaining = [...css.matchAll(/url\((?!data:|about:blank)([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(remaining, [], `these would be fetched at render time: ${remaining.join(', ')}`);
});

test('embedded faces are base64 data URIs with a font MIME type', () => {
  const css = fontFaceCss();
  assert.match(css, /url\(data:font\/(ttf|woff2|woff|otf);base64,[A-Za-z0-9+/=]{100,}\)/);
});

test('woff2 is labelled as woff2, not as ttf', () => {
  // Telugu ships as woff2. A wrong MIME type on a data URI makes Chrome refuse the face
  // and fall back, which reproduces the boxes this module exists to prevent.
  const css = fontFaceCss();
  if (/NotoSansTelugu-400\.woff2/.test(fs.readFileSync(path.join(FONT_DIR, 'fonts.css'), 'utf8'))) {
    assert.match(css, /data:font\/woff2;base64,/, 'the woff2 face must carry font/woff2');
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * C. INJECTION
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('the style block is injected at the TOP of head', () => {
  /**
   * At the top on purpose. A report's own stylesheet may declare the same families, and
   * the last declaration of a family/weight wins — so appending ours would let a
   * template's `@import` of a web font override the embedded face and reintroduce the
   * network dependency.
   */
  const out = embedFonts('<html><head><link rel="stylesheet" href="x.css"></head><body>hi</body></html>');
  assert.match(out, /<head><style data-embedded-fonts="1">/);
  // And it precedes the report's own link element.
  assert.ok(out.indexOf('data-embedded-fonts') < out.indexOf('x.css'));
});

test('a document with no head still gets the fonts', () => {
  const out = embedFonts('<body>తెలుగు</body>');
  assert.match(out, /^<style data-embedded-fonts="1">/);
  assert.ok(out.includes('తెలుగు'));
});

test('head attributes are preserved', () => {
  const out = embedFonts('<html><head lang="te" data-x="1"><title>t</title></head><body>b</body></html>');
  assert.match(out, /<head lang="te" data-x="1"><style data-embedded-fonts/);
  assert.ok(out.includes('<title>t</title>'), 'existing head content must survive');
});

test('non-string input is returned untouched rather than crashing an export', () => {
  assert.equal(embedFonts(null), null);
  assert.equal(embedFonts(undefined), undefined);
  assert.equal(embedFonts(42), 42);
});

test('the document body is never altered', () => {
  const body = '<body><p>తెలుగు ಕನ್ನಡ हिंदी English</p></body>';
  const out = embedFonts(`<html><head></head>${body}</html>`);
  assert.ok(out.endsWith(`${body}</html>`), 'embedding must only prepend to head');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * D. CACHING AND STATUS
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('the css is built once and reused', () => {
  resetCache();
  const a = fontFaceCss();
  const b = fontFaceCss();
  assert.equal(a, b);
  // Identity, not just equality: re-reading and re-encoding ~1.8 MB per export would be
  // the most expensive part of a report.
  assert.ok(a === b, 'the same string instance should come back');
});

test('fontStatus reports what loaded, and builds if it has not yet', () => {
  resetCache();
  const st = fontStatus();
  assert.ok(st, 'status must be available without an export having run');
  assert.equal(st.ok, true);
  assert.ok(st.embedded.length >= 4, `expected several faces, got ${st.embedded.length}`);
  assert.deepEqual(st.missing, [], 'nothing should be missing in this checkout');
  assert.ok(st.bytes > 100000, 'the faces should be real files, not stubs');
});

test('status survives repeated calls and reports the cache state', () => {
  resetCache();
  assert.equal(fontStatus().cached, true, 'status builds the cache, so it reports cached');
  assert.equal(fontStatus().cached, true);
});
