/**
 * pdfFonts — inline the report fonts into HTML before Chrome renders it to PDF.
 *
 * ═══ WHY THE FILES ARE INLINED AND NOT LINKED ════════════════════════════════════════
 * A PDF render has no second chance. Loading faces from a font CDN at render time means
 * the page can finish loading before the files arrive, and Chrome then prints with system
 * fallbacks. On a Linux server that means Telugu and Kannada come out as **boxes** — the
 * single most visible way a report fails, and it fails silently: the HTML is correct, the
 * PDF is not.
 *
 * Inlining as data URIs also means the PDF route can block every outbound network
 * request, which is what contains the SSRF risk of rendering caller-supplied HTML. The
 * two decisions support each other: no network needed, so no network allowed.
 *
 * ═══ WHY THIS EXISTS IN THIS APPLICATION AT ALL ══════════════════════════════════════
 * It did not before. The clone shipped Latin, Devanagari and Kannada — its client was
 * Karnataka — and had **no Telugu**, which is the script both live state tenants
 * actually write in. Every exported report would have printed their own language as
 * boxes. See assets/fonts/fonts.css for the coverage and LICENSES.md for the licences.
 *
 * ═══ TTF OR WOFF2 ════════════════════════════════════════════════════════════════════
 * Both, and the distinction that matters is not the container.
 *
 * VARIABLE fonts are what Chrome writes into a PDF as Type3 outlines, from which text
 * copies and extracts poorly — so a reader cannot quote from the report, which is the
 * whole point of server-side PDF. STATIC faces embed as real fonts with a full text map.
 *
 * Every file here is static. woff2 is simply a compressed container for the same
 * outlines, so a static woff2 subset embeds exactly as well as a static TTF at a fifth
 * of the size. Telugu ships as woff2 for that reason; the rest are TTF because that is
 * the form they were available in locally.
 */

const fs = require('fs');
const path = require('path');

const FONT_DIR = path.join(__dirname, '../../assets/fonts');

/** `format('…')` → the MIME type a data URI needs. */
const MIME = {
  ttf: 'font/ttf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  otf: 'font/otf',
};

/**
 * The font stack every report should declare.
 *
 * Exported so a template cannot forget a script: naming only 'Inter' is exactly what
 * makes Telugu print as boxes, and that mistake is invisible until someone opens the PDF.
 */
const REPORT_FONT_STACK = "'Inter', 'Noto Sans Telugu', 'Noto Sans Kannada', "
  + "'Noto Sans Devanagari', system-ui, sans-serif";

/**
 * Built once per process. The files are ~1.7 MB and base64 inflates that by a third, so
 * re-reading and re-encoding them per export would be the most expensive part of a
 * report. `null` means "not attempted yet"; `''` means "attempted and unavailable", which
 * is why the two are distinguished rather than using a falsy check.
 */
let cachedCss = null;

/** Which faces actually loaded, for the diagnostics endpoint and the tests. */
let lastReport = null;

const buildCss = () => {
  const report = { dir: FONT_DIR, embedded: [], missing: [], bytes: 0, ok: false };

  let css;
  try {
    css = fs.readFileSync(path.join(FONT_DIR, 'fonts.css'), 'utf8');
  } catch (err) {
    report.error = `fonts.css unreadable: ${err.message}`;
    lastReport = report;
    return '';
  }

  const out = css.replace(/url\(([^)]+?\.(ttf|otf|woff2|woff))\)/gi, (whole, file, ext) => {
    const name = String(file).trim().replace(/^['"]|['"]$/g, '');
    try {
      const buf = fs.readFileSync(path.join(FONT_DIR, name));
      report.bytes += buf.length;
      if (!report.embedded.includes(name)) report.embedded.push(name);
      return `url(data:${MIME[ext.toLowerCase()] || 'font/ttf'};base64,${buf.toString('base64')})`;
    } catch (err) {
      /**
       * One missing file must not take the whole stylesheet down. Dropping just this
       * `src` leaves the other faces embedded, so a report with a missing Kannada file
       * still renders Telugu and Latin correctly instead of falling back for everything.
       */
      if (!report.missing.includes(name)) report.missing.push(name);
      return 'url(about:blank)';
    }
  });

  report.ok = report.embedded.length > 0;
  lastReport = report;

  if (report.missing.length) {
    console.warn(`[pdfFonts] ${report.missing.length} font file(s) missing, `
      + `report text in those scripts will fall back: ${report.missing.join(', ')}`);
  }
  if (!report.ok) {
    console.warn('[pdfFonts] NO fonts embedded — exported PDFs will use system fallbacks, '
      + 'and Indic text will likely render as boxes.');
  }
  return out;
};

const fontFaceCss = () => {
  if (cachedCss === null) cachedCss = buildCss();
  return cachedCss;
};

/**
 * Insert the embedded @font-face rules at the top of <head>.
 *
 * At the TOP on purpose: a report's own stylesheet may declare the same families, and the
 * last declaration of a given family/weight wins. Appending ours would let a template's
 * `@import` of a web font override the embedded face and reintroduce the network
 * dependency this module exists to remove.
 *
 * Returns the html unchanged when nothing could be embedded — a report with system
 * fallbacks is worse than one with embedded fonts, but far better than no report.
 */
const embedFonts = (html) => {
  if (typeof html !== 'string') return html;
  const css = fontFaceCss();
  if (!css) return html;

  const tag = `<style data-embedded-fonts="1">${css}</style>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  // No <head>: Chrome will synthesise one, and a leading <style> still applies.
  return `${tag}${html}`;
};

/**
 * What loaded, for a health check. Builds the CSS if it has not been built, so a status
 * endpoint reports the real state rather than "not attempted".
 */
const fontStatus = () => {
  fontFaceCss();
  return lastReport ? { ...lastReport, cached: cachedCss !== null } : null;
};

/** Test hook. Nothing in request handling should need this. */
const resetCache = () => { cachedCss = null; lastReport = null; };

module.exports = {
  embedFonts,
  fontStatus,
  fontFaceCss,
  resetCache,
  REPORT_FONT_STACK,
  FONT_DIR,
};
