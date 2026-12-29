/**
 * briefPdfController — turn a built report into a PDF.
 *
 * ═══ WHY SERVER-SIDE, AND WHY CHROME ═════════════════════════════════════════════════
 * The report is a document: tables, page-break rules, a print stylesheet. The
 * client-side options rasterise it — html2canvas screenshots the DOM, so the text stops
 * being text. It cannot be selected, searched or copied, tables blur at print
 * resolution, and the file is several times larger. For something a client reads and
 * quotes from, that is the wrong trade.
 *
 * Puppeteer drives the same Chrome print engine the browser's own "Save as PDF" uses, so
 * the output is what the user would get by hand — real text, real page breaks, the
 * report's own `@media print` rules honoured — without one print dialog per document.
 *
 * ═══ WHY IT ACCEPTS HTML RATHER THAN REBUILDING IT ═══════════════════════════════════
 * The report builders live in the frontend and are already the single source of truth
 * for what a report looks like. Rebuilding them here would create a second
 * implementation to drift, and a report that disagrees with the screen it came from is
 * the exact failure this subsystem keeps having.
 *
 * ═══ THE RISK THAT CREATES, AND WHAT IS DONE ABOUT IT ════════════════════════════════
 * Rendering caller-supplied HTML in a real browser is how SSRF happens: a crafted page
 * can ask the server to fetch anything the server can reach, including cloud metadata
 * endpoints and other services on the private network. So:
 *
 *   · the route sits behind `protect` and the page gate, like the rest of the brief;
 *   · EVERY network request is refused — see ALLOW_NONE below, which is stricter than
 *     the clone and is only possible because our fonts are fully inlined;
 *   · JavaScript is disabled — the report is static markup and has no need of it;
 *   · the page and the PDF each get a hard timeout;
 *   · the browser is always closed, including on the timeout path.
 *
 * ═══ HOW THIS DIFFERS FROM THE CLONE ═════════════════════════════════════════════════
 * 1. NO ALLOWED HOSTS. The clone permitted fonts.googleapis.com and fonts.gstatic.com
 *    because its embedded stylesheet still carried an `@import`. Ours inlines every face
 *    as a data URI (verified: no non-data url() survives embedFonts), so nothing legitimate
 *    needs the network and the allowlist can be empty. An empty allowlist is not a
 *    hardening pass bolted on afterwards — it is the SSRF surface removed.
 * 2. NO HARDCODED COMPANY NAME. The clone printed one company's name in the footer of
 *    every page. The footer text is supplied per request, so a tenant's report carries
 *    the tenant's own words.
 */

const path = require('path');
const { fork } = require('child_process');
const puppeteer = require('puppeteer');
const { embedFonts, fontStatus } = require('../utils/pdfFonts');

/**
 * Nothing is fetched. Kept as a named constant rather than an inline `return r.abort()`
 * so the intent survives the next person who wonders where the allowlist went.
 */
const ALLOW_NONE = true;

/**
 * 8 MB of markup. A long report is a few hundred KB; this is generous enough that no
 * legitimate document hits it and tight enough that the endpoint cannot be used to push
 * arbitrary volume into a browser process.
 *
 * Checked against the CLIENT's html, before fonts are added. The ~1.8 MB of embedded
 * faces is ours, not the caller's, so counting it would shrink the real budget and make
 * the limit depend on how many scripts we ship.
 */
const MAX_HTML_BYTES = 8 * 1024 * 1024;

const RENDER_TIMEOUT_MS = Number(process.env.BRIEF_PDF_TIMEOUT_MS) || 45000;

/**
 * Which Chrome renders the PDF.
 *
 * Puppeteer's own download can be missing on a server — its cache directory exists but
 * holds no browser — and then every export fails. BRIEF_PDF_CHROME_PATH points at a
 * Chrome that IS installed; unset, puppeteer uses its own.
 */
const CHROME_PATH = process.env.BRIEF_PDF_CHROME_PATH || '';

/** Escape text that goes into the header/footer templates Chrome renders as HTML. */
const txt = (v) => String(v || '')
  .slice(0, 200)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const chromeRow = (left, right, extra = '') => (
  '<div style="width:100%;font-size:7.5px;color:#9ca3af;padding:0 13mm;'
  + `font-family:Arial,sans-serif;display:flex;justify-content:space-between;${extra}">`
  + `<span>${left}</span><span>${right}</span></div>`
);

const PAGE_OF = 'Page <span class="pageNumber"></span> of <span class="totalPages"></span>';

/** Render one HTML document to a PDF Buffer, in this process. */
const renderOnce = async (html, {
  footer, chrome, layout, fit,
} = {}) => {
  let browser;
  try {
    browser = await puppeteer.launch({
      // A headless-shell binary runs in 'shell' mode; a full Chrome in 'new'.
      headless: CHROME_PATH && /headless-shell/i.test(CHROME_PATH) ? 'shell' : 'new',
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : {}),
      /**
       * --no-sandbox is required to run Chrome as a non-root user inside a container,
       * which is how this is deployed. It is an accepted trade here BECAUSE the page is
       * already locked down: no JavaScript and no network at all. Without those two, this
       * flag would be a serious hole rather than a deployment necessity.
       */
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const page = await browser.newPage();

    // The report is static markup. Any script in it would be someone else's.
    await page.setJavaScriptEnabled(false);

    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      // Our own inlined fonts and images.
      if (url.startsWith('data:')) return r.continue();
      // setContent's own document load.
      if (url === 'about:blank') return r.continue();
      /**
       * Everything else. No allowlist: a report that needs the network is a report
       * carrying something we did not put there.
       */
      if (ALLOW_NONE) return r.abort();
      return r.abort();
    });

    /**
     * `waitUntil: 'load'`, not 'networkidle0'.
     *
     * Every request is aborted, so there is no network to go idle; 'networkidle0' would
     * wait out its own 500 ms quiet period on every single export for nothing. 'load'
     * fires once the inlined document and its data-URI fonts are parsed, which is the
     * real readiness condition here.
     */
    await page.setContent(embedFonts(html), {
      waitUntil: 'load',
      timeout: RENDER_TIMEOUT_MS,
    });
    await page.evaluate(() => document.fonts.ready.then(() => true));

    /**
     * Fixed-height pages (`fit`): a page whose text runs a little long is scaled to end above its
     * footer, so nothing is printed over it or cut off.
     */
    if (fit) {
      await page.evaluate(() => {
        for (const s of document.querySelectorAll('section')) {
          const box = s.querySelector('.fit'); const foot = s.querySelector('footer');
          if (!box || !foot) continue;
          const room = foot.getBoundingClientRect().top - box.getBoundingClientRect().top - 6;
          for (let z = 1; z > 0.8 && box.getBoundingClientRect().height > room; z -= 0.01) box.style.zoom = z;
        }
      });
    }

    const ch = chrome && typeof chrome === 'object' ? chrome : null;
    const selfChrome = layout === 'deck' || layout === 'brief';

    const pdf = selfChrome
      ? await page.pdf({
        width: layout === 'deck' ? '297mm' : '210mm',
        height: layout === 'deck' ? '210mm' : '297mm',
        printBackground: true,
        preferCSSPageSize: true,
        margin: {
          top: 0, right: 0, bottom: 0, left: 0,
        },
        displayHeaderFooter: false,
        timeout: RENDER_TIMEOUT_MS,
      })
      : await page.pdf({
        format: 'A4',
        // The report's colour coding carries meaning, so backgrounds must print.
        printBackground: true,
        preferCSSPageSize: false,
        margin: ch
          ? {
            top: '17mm', right: '13mm', bottom: '15mm', left: '13mm',
          }
          : {
            top: '14mm', right: '12mm', bottom: '16mm', left: '12mm',
          },
        displayHeaderFooter: true,
        headerTemplate: ch
          ? chromeRow(txt(ch.headerLeft), txt(ch.headerRight), 'padding-top:6mm;')
          : '<div></div>',
        /**
         * The footer. `chrome.footerLeft` carries whatever the caller wants on the left —
         * a tenant name, a classification marking — because these get printed and passed
         * around. The clone hardcoded one company's name on every page of every tenant's
         * report; nothing is hardcoded here.
         */
        footerTemplate: ch
          ? chromeRow(txt(ch.footerLeft), PAGE_OF)
          : (footer === 'page'
            ? `<div style="width:100%;font-size:8px;color:#9ca3af;text-align:center;font-family:Arial,sans-serif;">${PAGE_OF}</div>`
            : chromeRow('', PAGE_OF)),
        timeout: RENDER_TIMEOUT_MS,
      });

    /**
     * Puppeteer v23+ resolves a Uint8Array, not a Buffer.
     *
     * `res.end()` and Content-Length happen to tolerate both, so this would have shipped
     * and shown up only as a subtly wrong byte count or a corrupt download on some
     * Express/Node combinations. Convert once, explicitly, rather than rely on that.
     */
    const body = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);

    /**
     * Prove it is a PDF before claiming it is one.
     *
     * A failed render can resolve with an empty or truncated buffer, and a zero-byte file
     * served as application/pdf is a download that silently fails to open — far harder to
     * diagnose than a 500.
     */
    if (!body.length || body.subarray(0, 4).toString() !== '%PDF') {
      throw new Error('renderer produced something that is not a PDF');
    }
    return body;
  } finally {
    /**
     * Always, including on the timeout path. A leaked Chrome holds hundreds of megabytes
     * and this box runs several other applications — the police saga, superadmin and a
     * shared Ollama among them.
     */
    if (browser) await browser.close().catch(() => {});
  }
};

/** The same, once more with a new browser when the first one hung. */
const renderPdf = async (html, options) => {
  try {
    return await renderOnce(html, options);
  } catch (err) {
    if (!/time(d )?out|closed|crash|disconnected/i.test(err.message)) throw err;
    console.warn(`[BriefPdf] ${err.message}; trying again with a new browser`);
    return renderOnce(html, options);
  }
};

/**
 * The same in a process of its own (utils/pdfWorker). The browser needs a reply from Node at every
 * step; inside a backend busy with fetching and analysis those replies wait, and the page times out.
 */
const htmlToPdf = (html, options = {}) => new Promise((resolve, reject) => {
  const worker = fork(path.join(__dirname, '../utils/pdfWorker.js'), [], { serialization: 'advanced', execArgv: [] });
  let timer;
  const done = (err, pdf) => { clearTimeout(timer); if (err) reject(err); else resolve(pdf); };
  timer = setTimeout(() => { done(new Error('PDF renderer took too long')); if (worker.connected) worker.disconnect(); }, 3 * RENDER_TIMEOUT_MS);
  worker.once('message', (m) => done(m.error ? new Error(m.error) : null, m.pdf && Buffer.from(m.pdf)));
  worker.once('error', done);
  worker.once('exit', (code) => done(new Error(`PDF renderer stopped (${code})`)));
  worker.send({ html, options }, (e) => e && done(e));
});

/** Send a PDF Buffer as a download. */
const sendPdf = (res, body, filename) => {
  const safe = String(filename || 'brief').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}.pdf"`);
  res.setHeader('Content-Length', body.length);
  return res.end(body);
};

/**
 * @route POST /api/brief/pdf
 * @body  {
 *   html:     string              the document to render (required)
 *   filename: string              download name, sanitised
 *   layout:   'deck'|'brief'|undefined
 *   footer:   'page'|undefined    centred "Page N of M"
 *   chrome:   { headerLeft, headerRight, footerLeft }
 * }
 *
 * layout 'deck'  — landscape A4 slides that draw their own header and footer
 * layout 'brief' — the same for portrait A4
 * Both take no margins and no running header from here, because the template owns them.
 */
const renderBriefPdf = async (req, res) => {
  const {
    html, filename, footer, chrome, layout,
  } = req.body || {};

  if (typeof html !== 'string' || !html.trim()) {
    return res.status(400).json({ message: 'html is required' });
  }
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    return res.status(413).json({ message: 'Report too large to render' });
  }

  /**
   * Warn once per request when no fonts are embedded, rather than producing a report full
   * of boxes and letting the operator discover it. The export still proceeds — a report
   * with system fallbacks beats no report — but the server log says why it looks wrong.
   */
  const fonts = fontStatus();
  if (!fonts || !fonts.ok) {
    console.warn('[BriefPdf] rendering with NO embedded fonts; Indic text may print as boxes');
  }

  try {
    return sendPdf(res, await htmlToPdf(html, { footer, chrome, layout }), filename);
  } catch (err) {
    console.error(`[BriefPdf] render failed: ${err.message}`);
    return res.status(500).json({ message: `PDF render failed: ${err.message}` });
  }
};

/**
 * GET /api/brief/pdf/status
 * Whether a PDF export would produce readable Indic text, without rendering one.
 * Operationally useful: the failure mode is boxes in a document, which nobody sees until
 * a client opens it.
 */
const getPdfStatus = async (req, res) => {
  const fonts = fontStatus();
  res.json({
    fonts,
    chrome_path: CHROME_PATH || '(puppeteer default)',
    timeout_ms: RENDER_TIMEOUT_MS,
    max_html_bytes: MAX_HTML_BYTES,
    network: 'all requests blocked except data: URIs',
    javascript: 'disabled',
  });
};

module.exports = {
  renderBriefPdf,
  renderPdf,
  htmlToPdf,
  sendPdf,
  getPdfStatus,
  // for tests
  MAX_HTML_BYTES,
  txt,
};
