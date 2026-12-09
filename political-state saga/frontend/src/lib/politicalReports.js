/**
 * politicalReports.js — building the exported Intelligence Brief documents.
 *
 * Three documents, one body of sections:
 *   · perception  — the leader monitoring report (GET /brief/leader-report)
 *   · executive   — the whole-state read for a decision-maker
 *   · politician   — one leader's standing, with a peer benchmark
 *
 * ═══ TWO CONSTRAINTS THAT SHAPE EVERYTHING BELOW ═════════════════════════════════════
 *
 * 1. NO JAVASCRIPT. The PDF renderer runs with JS disabled (briefPdfController sets
 *    setJavaScriptEnabled(false)) and blocks every host, so a chart library cannot load
 *    and a <script> would not execute. Every chart here is inline SVG or a CSS width.
 *    This is not a limitation to work around — it is why the export cannot leak data to
 *    a third-party CDN, and it is worth keeping.
 *
 * 2. NO RE-DERIVED LABELS (RULE 1 / RULE D). The payload arrives with labels already
 *    resolved by the backend's labels.js, in the same words the screen shows. This file
 *    maps a label WORD to a colour for print; it never looks at a raw stance or a
 *    sentiment and decides what the verdict is.
 *
 * ═══ AND ONE RULE ABOUT WHAT A REPORT MAY CLAIM ══════════════════════════════════════
 * Every caveat the backend reports is printed, not filtered out:
 *   · headline.analysed_share  — how much of the window was actually scored
 *   · voice.registry.usable    — whether our own accounts can be told from the public
 *   · comparable / reason      — whether a period-on-period change means anything
 *   · geo_coverage             — whether the district map is press-led or social-led
 * A report that drops these is more confident than the data, and that is the failure
 * mode that matters: these documents get forwarded to people who cannot ask us how the
 * number was made.
 */

/**
 * Mirrors backend/src/utils/pdfFonts.js REPORT_FONT_STACK. If you change one, change the
 * other in the same commit — the backend supplies the faces with the files inlined, this
 * names them, and a mismatch means a face is embedded but never used. Naming only 'Inter'
 * is exactly what makes Telugu and Kannada print as boxes.
 *
 * Declared here rather than imported so this module stays dependency-free and can be
 * exercised under `node --test` without a configured axios client.
 */
export const REPORT_FONT_STACK = "'Inter', 'Noto Sans Telugu', 'Noto Sans Kannada', "
  + "'Noto Sans Devanagari', system-ui, -apple-system, sans-serif";

/* ════════════════════════════════════════════════════════════════════════════════════
   escaping and formatting
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * HTML-escape. Everything in these reports is scraped text — post bodies, display names,
 * outlet names, headlines — so this is a correctness requirement, not hygiene. `'` is
 * escaped too because attribute values below are single-quoted in places.
 */
export const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-IN') : '—');
const pct = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${n}%` : '—');

/** A net score with its sign, because "+12" and "12" read differently in a document. */
const signed = (n) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n > 0 ? `+${n}` : String(n);
};

const dayLabel = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

const windowLabel = (w) => (w ? `${dayLabel(w.from)} – ${dayLabel(w.to)}` : '—');

/* ════════════════════════════════════════════════════════════════════════════════════
   the label vocabulary, for print
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Label word → print colour and display text.
 *
 * The words are exactly the ones lib/sentiment.js STANCE_LABELS produces, so a reader
 * comparing the document to the screen sees the same vocabulary. Hex values rather than
 * Tailwind classes: this document has no stylesheet but its own.
 */
const LABEL_STYLE = {
  supportive: { text: 'Supportive', fg: '#065f46', bg: '#d1fae5', bar: '#10b981' },
  opposing: { text: 'Opposing', fg: '#991b1b', bg: '#fee2e2', bar: '#ef4444' },
  neutral: { text: 'Neutral', fg: '#334155', bg: '#e2e8f0', bar: '#94a3b8' },
  unrelated: { text: 'Unrelated', fg: '#475569', bg: '#f1f5f9', bar: '#cbd5e1' },
};
const labelStyle = (label) => LABEL_STYLE[label] || LABEL_STYLE.neutral;

/** A verdict chip. One per row, never two — the ONE VERDICT BADGE rule, in print. */
const chip = (label, { inferred } = {}) => {
  const s = labelStyle(label);
  const mark = inferred ? '<span class="inf" title="inferred, not scored">*</span>' : '';
  return `<span class="chip" style="color:${s.fg};background:${s.bg}">${esc(s.text)}${mark}</span>`;
};

/** Net score, coloured by direction. Zero is deliberately neutral-coloured, not green. */
const netCell = (n) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    return '<span class="muted">no sided posts</span>';
  }
  const colour = n > 0 ? '#047857' : n < 0 ? '#b91c1c' : '#475569';
  return `<strong style="color:${colour}">${signed(n)}</strong>`;
};

/**
 * Period-on-period change, or the reason there isn't one.
 *
 * `comparable: false` is printed as the reason in words. A dash would read as "no change"
 * and a 0% would be a lie; both have caused the same argument before.
 */
const COMPARABILITY_TEXT = {
  low_volume: 'too few posts to compare',
  baseline_building: 'previous period too thin to compare',
  no_previous_data: 'nothing in the previous period',
};
const changeCell = (value, cmp) => {
  if (cmp && cmp.comparable === false) {
    return `<span class="muted">${esc(COMPARABILITY_TEXT[cmp.reason] || 'not comparable')}</span>`;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return '<span class="muted">—</span>';
  const colour = value > 0 ? '#b45309' : value < 0 ? '#1d4ed8' : '#475569';
  return `<span style="color:${colour}">${value > 0 ? '+' : ''}${value}%</span>`;
};

/**
 * A finding's evidence, as a readable line.
 *
 * `evidence` is an OBJECT — `{ topic: 'Water', total: 90, opposing: 70 }` — not a
 * sentence. Printing it directly gives "[object Object]" in a document a client reads,
 * which is how this was shipped once already. The keys are the backend's own field names
 * and are readable once the underscores are gone, so they are shown rather than mapped
 * through a translation table that would drift.
 *
 * `url` is excluded here and surfaced as a link instead.
 */
const EVIDENCE_SKIP = new Set(['url']);

/**
 * `pro`/`anti`/`opposition`/`ours` duplicate `supportive`/`opposing`/`opposition_posts`/
 * `our_posts` on every row — the backend carries both because the advice service prints
 * its own names. Printing both would show the same counts twice under four labels.
 */
const EVIDENCE_ALIASES = new Set(['pro', 'anti', 'opposition', 'ours']);

/**
 * One evidence object to a readable line.
 *
 * A value that is not a number, string or boolean is DROPPED, not stringified. `String({})`
 * is "[object Object]", which does not throw — it just prints into a document that looks
 * finished and gets forwarded to someone who cannot ask what it meant. Arrays are joined,
 * because a list of districts is readable; anything deeper is not this line's job.
 *
 * The brief page renders a finding's evidence through its own normaliser; this keeps the
 * exported document reading the same way, so a figure means one thing in both places.
 */
const evidenceLine = (ev) => {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return '';
  const parts = [];
  for (const [k, v] of Object.entries(ev)) {
    if (EVIDENCE_SKIP.has(k) || EVIDENCE_ALIASES.has(k)) continue;
    if (v === null || v === undefined || v === '') continue;
    const label = esc(k.replace(/_/g, ' '));
    let text = null;
    if (typeof v === 'number') text = num(v);
    else if (typeof v === 'string') text = v;
    else if (typeof v === 'boolean') text = v ? 'yes' : 'no';
    else if (Array.isArray(v)) {
      const flat = v.filter((x) => typeof x === 'string' || typeof x === 'number');
      if (flat.length) text = flat.join(', ');
    }
    if (text !== null) parts.push(`${label} <strong>${esc(text)}</strong>`);
  }
  return parts.join(' &middot; ');
};

/* ════════════════════════════════════════════════════════════════════════════════════
   small chart primitives — SVG and CSS only
   ════════════════════════════════════════════════════════════════════════════════════ */

/** A stacked proportion bar. The only chart most of these sections need. */
const stackBar = (tally, width = 160) => {
  const total = (tally?.supportive || 0) + (tally?.opposing || 0)
    + (tally?.neutral || 0) + (tally?.unrelated || 0);
  if (!total) return '<span class="muted">—</span>';
  const seg = (key) => {
    const v = tally[key] || 0;
    if (!v) return '';
    const w = (v / total) * width;
    return `<span style="display:inline-block;height:9px;width:${w.toFixed(1)}px;`
      + `background:${labelStyle(key).bar}" title="${esc(labelStyle(key).text)}: ${v}"></span>`;
  };
  return `<span class="stack" style="width:${width}px">`
    + ['supportive', 'neutral', 'unrelated', 'opposing'].map(seg).join('')
    + '</span>';
};

/**
 * The net-score timeline, as an inline SVG line.
 *
 * Days with no sided posts have `net: null` and are BREAKS in the line, not zeros.
 * Joining across them would draw a recovery to neutral that never happened — the single
 * most misleading thing a sentiment chart can do.
 */
const netTimeline = (timeline = [], { width = 700, height = 140 } = {}) => {
  const rows = timeline.filter((r) => r && r.day);
  if (rows.length < 2) {
    return '<p class="muted">Not enough days in this window to draw a trend.</p>';
  }
  const pad = { l: 34, r: 8, t: 10, b: 22 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const x = (i) => pad.l + (rows.length === 1 ? iw / 2 : (i / (rows.length - 1)) * iw);
  const y = (net) => pad.t + ih - ((net + 100) / 200) * ih;

  // Split into runs of consecutive scored days, so each run is its own polyline.
  const runs = [];
  let run = [];
  rows.forEach((r, i) => {
    if (typeof r.net === 'number' && Number.isFinite(r.net)) {
      run.push(`${x(i).toFixed(1)},${y(r.net).toFixed(1)}`);
    } else if (run.length) { runs.push(run); run = []; }
  });
  if (run.length) runs.push(run);

  const lines = runs.filter((r) => r.length > 1)
    .map((r) => `<polyline points="${r.join(' ')}" fill="none" stroke="#1d4ed8" stroke-width="1.8"/>`)
    .join('');
  const dots = runs.flat()
    .map((p) => `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="2" fill="#1d4ed8"/>`)
    .join('');

  const grid = [100, 50, 0, -50, -100].map((v) => `
    <line x1="${pad.l}" y1="${y(v).toFixed(1)}" x2="${width - pad.r}" y2="${y(v).toFixed(1)}"
          stroke="${v === 0 ? '#94a3b8' : '#e2e8f0'}" stroke-width="${v === 0 ? 1 : 0.8}"/>
    <text x="${pad.l - 5}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="8"
          fill="#64748b">${signed(v)}</text>`).join('');

  const first = rows[0].day;
  const last = rows[rows.length - 1].day;
  const breaks = rows.filter((r) => !(typeof r.net === 'number' && Number.isFinite(r.net))).length;

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img"
         aria-label="Net sentiment by day">
      ${grid}${lines}${dots}
      <text x="${pad.l}" y="${height - 6}" font-size="8" fill="#64748b">${esc(first)}</text>
      <text x="${width - pad.r}" y="${height - 6}" font-size="8" fill="#64748b"
            text-anchor="end">${esc(last)}</text>
    </svg>
    ${breaks ? `<p class="note">${breaks} day${breaks === 1 ? '' : 's'} in this window had no `
      + 'post that took a side. The line breaks on those days rather than dropping to zero, '
      + 'which would read as a swing to neutral that did not happen.</p>' : ''}`;
};

/* ════════════════════════════════════════════════════════════════════════════════════
   the document shell
   ════════════════════════════════════════════════════════════════════════════════════ */

const BASE_CSS = `
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  /**
   * An explicit white background, not an assumed one. A document with a transparent body
   * renders on whatever is behind it — dark in some PDF viewers, dark in any screenshot —
   * and the dark-on-dark result is unreadable even though every colour below is correct.
   */
  body { font-family: ${REPORT_FONT_STACK}; color: #0f172a; margin: 0; background: #ffffff;
         font-size: 10.5px; line-height: 1.5; -webkit-print-color-adjust: exact;
         print-color-adjust: exact; }
  .page { max-width: 190mm; margin: 0 auto; padding: 0 2mm; }
  h1 { font-size: 21px; margin: 0 0 4px; font-weight: 700; letter-spacing: -0.2px; }
  h2 { font-size: 13px; margin: 0 0 8px; font-weight: 700; padding-bottom: 5px;
       border-bottom: 1.5px solid #0f172a; }
  h3 { font-size: 11px; margin: 14px 0 6px; font-weight: 700; color: #334155; }
  p { margin: 0 0 8px; }
  .sub { color: #475569; font-size: 11px; margin: 0; }
  .muted { color: #94a3b8; }
  .note { color: #475569; font-size: 9px; font-style: italic; margin: 6px 0 0;
          line-height: 1.45; }
  section { margin: 0 0 20px; page-break-inside: avoid; }
  section.flow { page-break-inside: auto; }

  .cover { border-bottom: 2.5px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; }
  .cover .row { display: flex; justify-content: space-between; align-items: flex-end;
                gap: 16px; }
  .kv { font-size: 9.5px; color: #475569; text-align: right; line-height: 1.6;
        white-space: nowrap; }

  table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
  th { text-align: left; font-weight: 700; color: #334155; border-bottom: 1px solid #cbd5e1;
       padding: 5px 6px; font-size: 8.5px; text-transform: uppercase;
       letter-spacing: 0.4px; }
  td { padding: 5px 6px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
  tr { page-break-inside: avoid; }
  td.n, th.n { text-align: right; white-space: nowrap; }

  .chip { display: inline-block; padding: 1px 6px; border-radius: 9px; font-size: 8.5px;
          font-weight: 600; white-space: nowrap; }
  .inf { font-weight: 700; }
  .stack { display: inline-block; font-size: 0; line-height: 0; border-radius: 2px;
           overflow: hidden; }

  .tiles { display: flex; gap: 8px; flex-wrap: wrap; }
  .tile { flex: 1 1 110px; border: 1px solid #e2e8f0; border-radius: 5px; padding: 8px 10px;
          background: #f8fafc; }
  .tile .big { font-size: 19px; font-weight: 700; line-height: 1.1; }
  .tile .cap { font-size: 8px; text-transform: uppercase; letter-spacing: 0.5px;
               color: #64748b; margin-top: 3px; }
  /* "no sided posts" is an explanation, not a headline figure — it must not be set at
     tile size, where it wraps across two lines and reads as the number itself. */
  .tile .big .muted { font-size: 10px; font-weight: 400; font-style: italic; }

  .finding { border-left: 3px solid #cbd5e1; padding: 6px 0 6px 9px; margin: 0 0 9px;
             page-break-inside: avoid; }
  .finding.critical { border-left-color: #b91c1c; }
  .finding.serious { border-left-color: #dc2626; }
  .finding.warning { border-left-color: #d97706; }
  .finding.info { border-left-color: #0284c7; }
  .finding.good { border-left-color: #059669; }
  .finding.caveat { border-left-color: #64748b; background: #f8fafc; }
  .finding .t { font-weight: 700; font-size: 10.5px; }
  .finding .sev { font-weight: 600; text-transform: uppercase; font-size: 7.5px;
    letter-spacing: .4px; color: #94a3b8; margin-left: 5px; }
  .finding .met { font-weight: 700; font-size: 11px; color: #0f172a; margin-top: 2px; }
  .finding .quotes { margin-top: 4px; padding-left: 7px; border-left: 2px solid #e2e8f0; }
  .finding .q { font-style: italic; color: #475569; font-size: 9px; }
  .dirn { font-weight: 600; font-size: 8.5px; text-transform: uppercase;
    letter-spacing: .3px; }
  .dirn.improving { color: #047857; }
  .dirn.worsening { color: #b91c1c; }
  .dirn.stable { color: #475569; }
  .dirn.unknown { color: #94a3b8; font-style: italic; text-transform: none;
    font-weight: 400; }
  .rollup td { background: #f1f5f9; font-weight: 600; }
  .finding .d { color: #334155; margin-top: 2px; }
  .finding .e { color: #64748b; font-size: 9px; margin-top: 3px; }
  .finding .act { margin-top: 5px; font-size: 9.5px; color: #1e293b; }
  .finding .act-k { font-weight: 700; text-transform: uppercase; font-size: 8px;
                    letter-spacing: 0.5px; color: #475569; margin-right: 4px; }
  .finding .gen { color: #7c3aed; font-size: 8px; font-style: italic; }

  blockquote { margin: 0 0 8px; padding: 7px 10px; background: #f8fafc;
               border-left: 2px solid #cbd5e1; font-size: 9.5px;
               page-break-inside: avoid; }
  blockquote .who { color: #64748b; font-size: 8.5px; margin-top: 4px; }
  blockquote .why { color: #475569; font-size: 8.5px; font-style: italic; margin-top: 3px; }

  .caveats { border: 1px solid #fcd34d; background: #fffbeb; border-radius: 5px;
             padding: 10px 12px; }
  .caveats h2 { border-bottom-color: #d97706; }
  .caveats ul { margin: 0; padding-left: 16px; }
  .caveats li { margin-bottom: 4px; }
  .empty { color: #94a3b8; font-style: italic; padding: 6px 0; }
`;

/**
 * Wrap sections in a complete, standalone HTML document.
 *
 * Self-contained by design: the backend inlines the @font-face rules at render time and
 * then blocks every network host, so there is nothing to fetch and nothing that can
 * phone home with the contents of a client's report.
 */
const shell = ({ title, cover, sections }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(title)}</title>
<style>${BASE_CSS}</style>
</head><body><div class="page">
${cover}
${sections.filter(Boolean).join('\n')}
</div></body></html>`;

const coverBlock = ({ heading, subject, window: w, generatedAt, kind }) => `
<div class="cover"><div class="row">
  <div>
    <h1>${esc(heading)}</h1>
    <p class="sub">${esc(subject)}</p>
  </div>
  <div class="kv">
    ${esc(kind)}<br/>
    ${esc(windowLabel(w))}${w?.days ? ` · ${w.days} days` : ''}<br/>
    Generated ${esc(dayLabel(generatedAt || new Date().toISOString()))}
  </div>
</div></div>`;

/* ════════════════════════════════════════════════════════════════════════════════════
   sections
   ════════════════════════════════════════════════════════════════════════════════════ */

const emptyRow = (cols, text) => `<tr><td colspan="${cols}" class="empty">${esc(text)}</td></tr>`;

/**
 * "How to read this report" — the caveats, first, before any figure.
 *
 * Placed at the front deliberately. A caveat in an appendix is a caveat nobody reads, and
 * these four determine whether the numbers that follow mean anything at all.
 */
const caveatsSection = (d) => {
  const items = [];
  const share = d.headline?.analysed_share;
  const reg = d.voice?.registry;
  const geo = d.geo_coverage;

  if (typeof share === 'number' && share < 100) {
    items.push(`<strong>${pct(share)} of public posts in this window were actually scored.</strong> `
      + 'The rest were labelled from an earlier sentiment pass and are marked with an asterisk '
      + 'where they appear. They are included in the counts and excluded from nothing, but a '
      + 'figure drawn from them is weaker than one drawn from a scored post.');
  }
  if (reg && reg.usable === false) {
    items.push(`<strong>Our own accounts cannot be reliably separated from the public.</strong> `
      + `The roster carries ${num(reg.handles)} handle${reg.handles === 1 ? '' : 's'}, `
      + 'which is too few to tell our publicity apart from public opinion. Every "public" '
      + 'figure below may therefore include our own posting. Adding handles to the leader '
      + 'roster fixes this.');
  }
  if (d.headline && d.headline.confident === false) {
    items.push(`<strong>Volume is below the confidence floor.</strong> `
      + `${num(d.headline.public?.total)} public posts against a floor of `
      + `${num(d.headline.min_confident)}. Direction may be real; the exact numbers are not `
      + 'stable at this volume.');
  }
  if (geo && geo.leads) {
    items.push(`<strong>The district map is ${esc(geo.leads)}-led.</strong> `
      + `${pct(geo.news_pct)} of news articles and ${pct(geo.social_pct)} of social posts in `
      + 'this window carried a district. Districts with little local press will be '
      + 'under-represented regardless of what is being said there.');
  }
  if (!items.length) return '';
  return `<section class="caveats"><h2>How to read this report</h2><ul>${
    items.map((i) => `<li>${i}</li>`).join('')}</ul></section>`;
};

const headlineSection = (d) => {
  const h = d.headline || {};
  const pubT = h.public || {};
  const v = d.voice || {};
  return `<section><h2>Where things stand</h2>
  <div class="tiles">
    <div class="tile"><div class="big">${netCell(pubT.net)}</div>
      <div class="cap">Public net score</div></div>
    <div class="tile"><div class="big">${num(pubT.total)}</div>
      <div class="cap">Public posts</div></div>
    <div class="tile"><div class="big">${netCell(h.press?.net)}</div>
      <div class="cap">Press net score</div></div>
    <div class="tile"><div class="big">${num(h.articles)}</div>
      <div class="cap">News articles</div></div>
    <div class="tile"><div class="big">${num(h.alerts)}</div>
      <div class="cap">Alerts</div></div>
  </div>
  <h3>Who was talking</h3>
  <table><thead><tr>
    <th>Voice</th><th class="n">Posts</th><th>What it is</th>
  </tr></thead><tbody>
    <tr><td>Public</td><td class="n">${num(v.counts?.organic)}</td>
      <td>Counted in every sentiment figure in this report</td></tr>
    <tr><td>Our accounts</td><td class="n">${num(v.counts?.ours)}</td>
      <td class="muted">Excluded — our own publishing is not public opinion</td></tr>
    <tr><td>Opposition accounts</td><td class="n">${num(v.counts?.opposition)}</td>
      <td class="muted">Excluded — their messaging is not public opinion either</td></tr>
    <tr><td>Press accounts</td><td class="n">${num(v.counts?.news)}</td>
      <td class="muted">Excluded here, reported under Press coverage</td></tr>
  </tbody></table>
  <p class="note">The public figure counts organic voices only
  (${pct(v.organic_share)} of all mentions). Folding our own accounts into it would make
  a publicity push look like a swing in opinion, which is the one thing this report must
  never do.</p>
  <h3>How the public split</h3>
  <table><thead><tr>
    <th>Verdict</th><th class="n">Posts</th><th class="n">Share</th><th>Proportion</th>
  </tr></thead><tbody>
    ${['supportive', 'opposing', 'neutral', 'unrelated'].map((k) => `<tr>
      <td>${chip(k)}</td><td class="n">${num(pubT[k])}</td>
      <td class="n">${pubT.total ? pct(Math.round(((pubT[k] || 0) / pubT.total) * 100)) : '—'}</td>
      <td>${k === 'supportive' ? stackBar(pubT, 150) : ''}</td></tr>`).join('')}
  </tbody></table>
  </section>`;
};

/**
 * Caveats first — they qualify everything under them — then by the backend's computed
 * impact, then anything positive last. The backend already returns the rows in this
 * order; sorting again here means a report built from a cached or partial payload still
 * reads correctly rather than opening on good news.
 */
const SEVERITY_BAND = {
  caveat: 0, critical: 1, serious: 1, warning: 1, info: 1, good: 2,
};
const SEVERITY_WORD = {
  critical: 'Critical', serious: 'Serious', warning: 'Watch', info: 'Note',
  good: 'Working', caveat: 'About this data',
};
const findingsSection = (d) => {
  const rows = [...(d.findings || [])].sort((a, b) => {
    const band = (SEVERITY_BAND[a.severity] ?? 1) - (SEVERITY_BAND[b.severity] ?? 1);
    return band || (b.impact || 0) - (a.impact || 0);
  });
  if (!rows.length) {
    return `<section><h2>What stands out</h2>
      <p class="empty">Nothing in this window crossed a threshold worth calling out.</p>
      </section>`;
  }
  return `<section class="flow"><h2>What stands out</h2>
    <p class="note">Every issue, district, leader, outlet, alert cluster and travelling
    post in this window was scored and ranked against the others, so what leads is what
    the numbers make worst rather than whichever check ran first.</p>
    ${rows.map((f) => `<div class="finding ${esc(f.severity || 'caveat')}">
      <div class="t">${esc(f.headline)}
        <span class="sev">${esc(SEVERITY_WORD[f.severity] || '')}</span></div>
      ${f.metric ? `<div class="met">${esc(f.metric)}
        ${f.unit ? `<span class="muted">${esc(f.unit)}</span>` : ''}</div>` : ''}
      <div class="d">${esc(f.detail)}</div>
      ${(f.themes || []).length ? `<div class="e"><strong>Recurring in the criticism:</strong>
        ${f.themes.map((t) => `${esc(t.term)} (${num(t.posts)})`).join(', ')}</div>` : ''}
      ${(f.quotes || []).length ? `<div class="quotes">${f.quotes
        .map((q) => `<div class="q">&ldquo;${esc(q)}&rdquo;</div>`).join('')}</div>` : ''}
      ${evidenceLine(f.evidence) ? `<div class="e">${evidenceLine(f.evidence)}</div>` : ''}
      ${f.evidence && f.evidence.url
        ? `<div class="e">${esc(f.evidence.url)}</div>` : ''}
      ${f.action ? `<div class="act"><span class="act-k">Do this</span> ${esc(f.action)}${
        f.action_source === 'model'
          ? ' <span class="gen">written by the assistant from the evidence above</span>'
          : ''}</div>` : ''}
    </div>`).join('')}
    ${rows.some((f) => f.action_source === 'model') ? `<p class="note">Lines marked
      "written by the assistant" were generated from the evidence shown with them. Every
      number, count, ranking and quote in this report is measured from the database; only
      those action sentences are written.</p>` : ''}
    </section>`;
};

const trendSection = (d) => {
  const t = d.trend || {};
  return `<section class="flow"><h2>Movement against the previous period</h2>
  <table><thead><tr>
    <th>Measure</th><th class="n">This period</th><th class="n">Previous</th><th>Change</th>
  </tr></thead><tbody>
    <tr><td>Public net score</td><td class="n">${netCell(t.net?.current)}</td>
      <td class="n">${netCell(t.net?.previous)}</td>
      <td>${t.net?.comparable === false
        ? `<span class="muted">${esc(COMPARABILITY_TEXT[t.net.reason] || 'not comparable')}</span>`
        : `<strong>${signed(t.net?.delta)} points</strong>`}</td></tr>
    <tr><td>Public volume</td><td class="n">${num(t.volume?.current)}</td>
      <td class="n">${num(t.volume?.previous)}</td>
      <td>${changeCell(t.volume?.change_pct, t.volume)}</td></tr>
    <tr><td>Press net score</td><td class="n">${netCell(t.press?.current)}</td>
      <td class="n">${netCell(t.press?.previous)}</td>
      <td>${t.press?.comparable === false
        ? `<span class="muted">${esc(COMPARABILITY_TEXT[t.press.reason] || 'not comparable')}</span>`
        : `<strong>${signed(t.press?.delta)} points</strong>`}</td></tr>
  </tbody></table>
  <h3>Net score by day</h3>
  ${netTimeline(d.timeline)}
  </section>`;
};

const issuesSection = (d) => {
  const rows = d.issues || [];
  return `<section class="flow"><h2>Issues</h2>
  <table><thead><tr>
    <th>Issue</th><th class="n">Posts</th><th class="n">Took a side</th>
    <th class="n">Net</th><th>Split</th><th class="n">We posted</th>
    <th class="n">They posted</th><th>vs previous</th>
  </tr></thead><tbody>
    ${rows.length ? rows.map((i) => `<tr>
      <td><strong>${esc(i.topic)}</strong></td>
      <td class="n">${num(i.total)}</td>
      <td class="n">${num(i.took_side)}</td>
      <td class="n">${netCell(i.net)}</td>
      <td>${stackBar(i, 110)}</td>
      <td class="n">${num(i.our_posts)}</td>
      <td class="n">${i.opposition_posts > i.our_posts
        ? `<strong>${num(i.opposition_posts)}</strong>` : num(i.opposition_posts)}</td>
      <td>${changeCell(i.change_pct, i)}${i.delta !== null && i.delta !== undefined
        ? `<div class="muted">net ${signed(i.delta)}${
          i.delta_confident === false ? ' — too few scored to rely on' : ''}</div>` : ''}</td>
    </tr>`).join('') : emptyRow(8, 'No issue reached the reporting floor in this window.')}
  </tbody></table>
  <p class="note">Issues below ${num(d.issue_min)} posts are left out. That floor scales
  with the window's volume rather than being fixed, so a quiet period still shows its real
  top issues instead of an empty table. The two "posted" columns count OUR accounts and the
  opposition's — the one place in this report where our own publishing is counted on
  purpose, because being out-posted on a subject is a finding that sentiment cannot show.</p>
  </section>`;
};

const quotesSection = (ev) => {
  const groups = ev?.quotes || [];
  if (!groups.length) return '';
  return `<section class="flow"><h2>In their own words</h2>
  ${groups.slice(0, 8).map((g) => `
    <h3>${esc(g.topic)} <span class="muted">(${num(g.total)} posts)</span></h3>
    ${g.quotes.map((q) => `<blockquote>
      ${chip(q.label)} ${esc(q.text)}
      <div class="who">${q.handle ? `@${esc(q.handle)}` : 'account not recorded'}
        · ${esc(dayLabel(q.posted_at))}
        · ${num(q.engagement)} engagements${q.district ? ` · ${esc(q.district)}` : ''}</div>
      ${q.rationale ? `<div class="why">${esc(q.rationale)}</div>` : ''}
    </blockquote>`).join('')}`).join('')}
  <p class="note">Three per issue, chosen by engagement rather than recency — the posts the
  client's own audience actually saw, not whichever three happened to arrive last. Where a
  reason is shown it is the stance engine's own, not a separate explanation written over
  the top of it.</p>
  </section>`;
};

const driversSection = (ev) => {
  const sup = ev?.drivers?.supporting || [];
  const crit = ev?.drivers?.criticising || [];
  if (!sup.length && !crit.length) return '';
  const table = (rows, heading, side) => `
    <h3>${esc(heading)}</h3>
    <table><thead><tr>
      <th>Account</th><th class="n">${side === 'supportive' ? 'Supportive' : 'Opposing'}</th>
      <th class="n">Posts</th><th class="n">Engagement</th><th class="n">Net</th>
    </tr></thead><tbody>
      ${rows.length ? rows.map((r) => `<tr>
        <td>@${esc(r.handle)}${r.display_name ? ` <span class="muted">${esc(r.display_name)}</span>` : ''}</td>
        <td class="n">${num(r[side])}</td><td class="n">${num(r.posts)}</td>
        <td class="n">${num(r.engagement)}</td><td class="n">${netCell(r.net)}</td>
      </tr>`).join('') : emptyRow(5, 'No account in this window.')}
    </tbody></table>`;
  return `<section class="flow"><h2>Who is driving it</h2>
    ${table(sup, 'Driving support', 'supportive')}
    ${table(crit, 'Driving criticism', 'opposing')}
    <p class="note">Public accounts only. Our own accounts and the opposition's are excluded
    from this table as they are from every sentiment figure here, so a busy comms week does
    not appear as a groundswell.</p>
  </section>`;
};

const emotionSection = (ev) => {
  const emo = ev?.emotion || [];
  const langs = ev?.languages || [];
  if (!emo.length && !langs.length) return '';
  return `<section><h2>Tone and language</h2>
  ${emo.length ? `<h3>Emotion</h3>
  <table><thead><tr><th>Emotion</th><th class="n">Posts</th><th class="n">Share</th>
  </tr></thead><tbody>
    ${emo.slice(0, 10).map((e) => `<tr><td>${esc(e.emotion)}</td>
      <td class="n">${num(e.total)}</td><td class="n">${pct(e.share)}</td></tr>`).join('')}
  </tbody></table>` : ''}
  ${langs.length ? `<h3>Language</h3>
  <table><thead><tr><th>Language</th><th class="n">Posts</th></tr></thead><tbody>
    ${langs.slice(0, 8).map((l) => `<tr><td>${esc(l.language)}</td>
      <td class="n">${num(l.total)}</td></tr>`).join('')}
  </tbody></table>` : ''}
  <p class="note">Emotion is the tone of the text. It is reported separately from the
  verdict and is not folded into it: an angry post can be supportive, and a calm one can
  be hostile.</p>
  </section>`;
};

/**
 * Each source on its own row, and the three added together.
 *
 * The roll-up row is labelled "mixed evidence" because it is: public posts, press
 * coverage and alerts are not the same kind of thing. It is carried anyway — somebody
 * always asks how it looks overall, and refusing to answer sends them to add the tables
 * up themselves, without the caveats.
 */
const streamsSection = (d) => {
  const by = d.by_source || {};
  const rows = [by.public, by.press, by.alerts].filter(Boolean);
  if (!rows.length) return '';
  const c = d.combined;
  const row = (r, cls = '') => `<tr class="${cls}">
    <td><strong>${esc(r.label)}</strong>${r.organic_only
      ? ' <span class="muted">organic only</span>' : ''}</td>
    <td class="n">${num(r.total)}</td>
    <td class="n">${num(r.took_side)}</td>
    <td class="n">${pct(r.analysed_share)}</td>
    <td class="n">${netCell(r.net)}</td>
    <td>${stackBar(r, 120)}</td>
  </tr>`;
  return `<section class="flow"><h2>Each source, and the three together</h2>
  <table><thead><tr>
    <th>Source</th><th class="n">Items</th><th class="n">Took a side</th>
    <th class="n">Analysed</th><th class="n">Net</th><th>Split</th>
  </tr></thead><tbody>
    ${rows.map((r) => row(r)).join('')}
    ${c ? row({ ...c, label: 'All three together' }, 'rollup') : ''}
  </tbody></table>
  <p class="note">The last row is NOT the headline figure. It mixes public posts, press
  coverage and alerts, which are different kinds of evidence collected in different ways —
  the headline earlier in this report is organic public opinion on its own.</p>
  </section>`;
};

/**
 * Did each issue move, and were we part of why?
 *
 * The share-of-voice columns are what make this more than a trend line. An issue that
 * improved while we out-posted the opposition is evidence the response landed; one that
 * improved while we said nothing is weather, and a reader deciding where to spend the
 * next week needs to be able to tell those apart.
 */
const issueTrackingSection = (d) => {
  const rows = d.issue_tracking || [];
  if (!rows.length) return '';
  const floor = rows[0]?.min_per_half;
  const DIR = {
    improving: 'improving', worsening: 'worsening', stable: 'holding',
    unknown: 'not enough scored',
  };
  return `<section class="flow"><h2>Which way each issue moved</h2>
  <table><thead><tr>
    <th>Issue</th><th class="n">First half</th><th class="n">Second half</th>
    <th class="n">Move</th><th>Direction</th>
    <th class="n">Us: 1st&nbsp;&rarr;&nbsp;2nd</th><th class="n">Them: 1st&nbsp;&rarr;&nbsp;2nd</th>
  </tr></thead><tbody>
    ${rows.map((r) => `<tr>
      <td><strong>${esc(r.topic)}</strong></td>
      <td class="n">${netCell(r.early_net)} <span class="muted">(${num(r.early_scored)})</span></td>
      <td class="n">${netCell(r.late_net)} <span class="muted">(${num(r.late_scored)})</span></td>
      <td class="n">${r.movement === null || r.movement === undefined
        ? '<span class="muted">&mdash;</span>' : `<strong>${signed(r.movement)}</strong>`}</td>
      <td><span class="dirn ${esc(r.direction || 'unknown')}">${esc(DIR[r.direction] || DIR.unknown)}</span></td>
      <td class="n">${num(r.our_posts_early)} &rarr; ${num(r.our_posts_late)}</td>
      <td class="n">${num(r.opposition_posts_early)} &rarr; ${num(r.opposition_posts_late)}</td>
    </tr>`).join('')}
  </tbody></table>
  <p class="note">The window is split in half and the halves compared. A direction is only
  given where BOTH halves scored at least ${num(floor)} posts that took a side; otherwise
  this reads "not enough scored", because an absence of data is not an absence of change.
  The figures in brackets are how many posts each half actually scored.</p>
  </section>`;
};

/**
 * The criticism itself, per issue, in the public's own words.
 *
 * Opposing posts only and ranked by reach. A report that gives a reader a net score and
 * no complaint has told them a subject is a problem without telling them what the
 * problem is.
 */
const issueQuotesSection = (d) => {
  const groups = Object.entries(d.issue_quotes || {}).filter(([, v]) => (v || []).length);
  if (!groups.length) return '';
  // Reuses the report's one blockquote style rather than inventing a second — two quote
  // treatments in one document read as two different kinds of evidence.
  return `<section class="flow"><h2>The sharpest criticism, by issue</h2>
  ${groups.map(([topic, quotes]) => `
    <h3>${esc(topic)}</h3>
    ${quotes.map((q) => `<blockquote>
      ${chip(q.label, { inferred: q.inferred })} ${esc(q.text)}
      <div class="who">${q.handle ? `@${esc(q.handle)}` : 'account not recorded'}
        ${q.posted_at ? `&middot; ${esc(dayLabel(q.posted_at))}` : ''}
        &middot; ${num(q.engagement)} engagements${q.district ? ` &middot; ${esc(q.district)}` : ''}</div>
      ${q.url ? `<div class="why">${esc(q.url)}</div>` : ''}
    </blockquote>`).join('')}`).join('')}
  <p class="note">Opposing posts only, ranked by reach rather than recency. Our own
  accounts and the opposition's are never quoted here as public criticism &mdash; they are
  messaging, not opinion.</p>
  </section>`;
};

/**
 * Press against public, on one scale.
 *
 * The gap is the finding and it is explained in words, because the two possible
 * directions call for opposite responses: coverage ahead of the public is where a story
 * sets before opinion follows, coverage behind it means favourable placement is not
 * reaching anybody.
 */
const NARRATIVE_TEXT = {
  press_kinder: 'The press is kinder to us than the public is. Favourable coverage is not '
    + 'reaching the people posting about us, so the audience for this week\'s response is '
    + 'the question to settle.',
  press_harder: 'The press is harder on us than the public is. Coverage is ahead of the '
    + 'public mood, which is where a story sets before opinion follows it.',
  aligned: 'Coverage and public opinion are broadly in step in this window.',
  unknown: 'Not enough on one side or the other took a position for the two to be compared.',
};

const narrativeSection = (d) => {
  const n = d.narrative;
  if (!n) return '';
  const pub = n.public || {};
  const press = n.press || {};
  return `<section><h2>Press against public</h2>
  <div class="tiles">
    <div class="tile"><div class="big">${netCell(pub.net)}</div>
      <div class="cap">Public net &mdash; ${num(pub.took_side)} of ${num(pub.total)} took a side</div></div>
    <div class="tile"><div class="big">${netCell(press.net)}</div>
      <div class="cap">Press net &mdash; ${num(press.took_side)} of ${num(press.total)} took a side</div></div>
    <div class="tile"><div class="big">${n.gap === null || n.gap === undefined
      ? '<span class="muted">&mdash;</span>' : signed(n.gap)}</div>
      <div class="cap">${n.comparable ? 'Press minus public' : 'Not comparable'}</div></div>
  </div>
  <p>${esc(NARRATIVE_TEXT[n.direction] || NARRATIVE_TEXT.unknown)}</p>
  </section>`;
};

/**
 * Hostile content, read by what can be done about it.
 *
 * `hostile` counts alerts carrying a stated intent; `high risk` counts the severity
 * estimate. Separate columns because they disagree often, and collapsing them loses the
 * half that has a route to act on.
 */
const threatsSection = (d) => {
  const t = d.threats;
  if (!t || !t.total) return '';
  return `<section><h2>Threat picture</h2>
  <div class="tiles">
    <div class="tile"><div class="big">${num(t.hostile)}</div>
      <div class="cap">Hostile intent stated</div></div>
    <div class="tile"><div class="big">${num(t.high_risk)}</div>
      <div class="cap">High or critical risk</div></div>
    <div class="tile"><div class="big">${num(t.legal_ready)}</div>
      <div class="cap">Legal sections cited</div></div>
    <div class="tile"><div class="big">${num(t.policy_ready)}</div>
      <div class="cap">Policy breaches cited</div></div>
    <div class="tile"><div class="big">${num(t.untriaged)}</div>
      <div class="cap">Never triaged</div></div>
  </div>
  ${(t.by_intent || []).length ? `<h3>Stated intent</h3>
  <table><thead><tr><th>Intent</th><th class="n">Alerts</th></tr></thead><tbody>
    ${t.by_intent.map((i) => `<tr><td>${esc(i.intent)}</td>
      <td class="n">${num(i.total)}</td></tr>`).join('')}
  </tbody></table>` : ''}
  <p class="note">Hostile intent and risk level are different findings: one is what the
  content says it wants to do, the other is how severe the alert was rated. They disagree
  often enough that averaging them would lose the actionable half. The two "cited"
  figures are the only ones here that already carry a route to act on.</p>
  </section>`;
};

/**
 * The roster read as sentiment: the principal, our side, theirs, and the parties.
 *
 * Every name comes from the tenant's own roster and no side is ever inferred from a
 * party name. A party is reported separately from the people: a party row sitting among
 * ministers reads as a colleague nobody can name.
 */
const rosterTable = (title, rows, empty) => `<h3>${esc(title)}</h3>
  <table><thead><tr>
    <th>Name</th><th>Role</th><th class="n">Items</th><th class="n">Net</th>
    <th class="n">Change</th><th>Split</th>
  </tr></thead><tbody>
    ${(rows || []).length ? rows.map((r) => `<tr>
      <td><strong>${esc(r.name)}</strong>${r.confident === false
        ? ' <span class="muted">low volume</span>' : ''}</td>
      <td>${esc(r.role || '—')}</td>
      <td class="n">${num(r.total)}</td>
      <td class="n">${netCell(r.net)}</td>
      <td class="n">${r.net_change === null || r.net_change === undefined
        ? '<span class="muted">no baseline</span>' : signed(r.net_change)}</td>
      <td>${stackBar(r, 110)}</td>
    </tr>`).join('') : emptyRow(6, empty)}
  </tbody></table>`;

const rosterSection = (d) => {
  const p = d.principal_sentiment;
  const party = d.party;
  if (!p && !(d.ministers || []).length && !(d.opposition_leaders || []).length) return '';
  return `<section class="flow"><h2>The roster, by sentiment</h2>
  ${p ? `<h3>${esc(p.name || 'Subject not configured')} &mdash; the brief's subject</h3>
    ${p.found ? `<div class="tiles">
      <div class="tile"><div class="big">${netCell(p.net)}</div><div class="cap">Net</div></div>
      <div class="tile"><div class="big">${p.net_change === null || p.net_change === undefined
        ? '<span class="muted">&mdash;</span>' : signed(p.net_change)}</div>
        <div class="cap">Change against the previous period</div></div>
      <div class="tile"><div class="big">${num(p.total)}</div><div class="cap">Items</div></div>
    </div>
    ${(p.topics || []).length ? `<table><thead><tr>
      <th>What they are talked about for</th><th class="n">Items</th><th class="n">Net</th>
    </tr></thead><tbody>
      ${p.topics.map((t) => `<tr><td>${esc(t.topic)}</td><td class="n">${num(t.total)}</td>
        <td class="n">${netCell(t.net)}</td></tr>`).join('')}
    </tbody></table>` : ''}`
    : `<p class="empty">Not named in this window &mdash; which is not the same as nothing
       adverse being said about them.</p>`}` : ''}
  ${rosterTable('Our side', d.ministers,
    'No colleague on the roster was named in this window.')}
  ${rosterTable('The opposition', d.opposition_leaders,
    'No opposition leader on the roster was named in this window.')}
  ${party ? `<h3>Parties</h3>
  <table><thead><tr><th>Party</th><th class="n">Items</th><th class="n">Net</th>
  <th>Split</th></tr></thead><tbody>
    <tr><td><strong>${esc(party.name || 'Party not configured')}</strong>
      ${party.found ? '' : ' <span class="muted">not named in this window</span>'}</td>
      <td class="n">${num(party.total)}</td><td class="n">${netCell(party.net)}</td>
      <td>${stackBar(party, 110)}</td></tr>
    ${(party.rivals || []).length ? party.rivals.map((r) => `<tr>
      <td>${esc(r.name)}</td><td class="n">${num(r.total)}</td>
      <td class="n">${netCell(r.net)}</td><td>${stackBar(r, 110)}</td></tr>`).join('')
      : emptyRow(4, 'No rival party is on this tenant\'s roster, so there is nothing to compare against.')}
  </tbody></table>` : ''}
  <p class="note">Sides come from the tenant's configured roster and are never inferred
  from a party name. A change is only shown where both periods scored enough to compare &mdash;
  otherwise a leader mentioned twice last period and forty times this one would appear to
  have swung dramatically.</p>
  </section>`;
};

/**
 * What this report could and could not see.
 *
 * Last, and never omitted. Every figure above is only as good as these numbers, and a
 * reader who cannot see them has no way to weigh anything else. A report forwarded
 * without this page is a report quoted without its denominator.
 */
const coverageSection = (d) => {
  const c = d.coverage;
  const counts = d.counts || {};
  if (!c) return '';
  return `<section><h2>How much of this window we can actually see</h2>
  <table><thead><tr><th>Measure</th><th class="n">Share</th><th>What it means</th>
  </tr></thead><tbody>
    <tr><td>Public posts analysed</td><td class="n">${pct(c.public_analysed_pct)}</td>
      <td>The rest had their verdict inferred from an older sentiment pass rather than
      scored by the stance engine.</td></tr>
    <tr><td>Articles analysed</td><td class="n">${pct(c.press_analysed_pct)}</td>
      <td>Same, for press coverage.</td></tr>
    <tr><td>Public posts carrying a topic</td><td class="n">${pct(c.topic_pct)}</td>
      <td>A post without one cannot appear in the issues table at all.</td></tr>
    <tr><td>Public posts located</td><td class="n">${pct(c.social_district_pct)}</td>
      <td>A district missing from the geography table may be quiet or may be untagged.</td></tr>
    <tr><td>Articles located</td><td class="n">${pct(c.news_district_pct)}</td>
      <td>Same, for press coverage.</td></tr>
  </tbody></table>
  ${c.needs_review ? `<p class="note">${num(c.needs_review)} item${c.needs_review === 1 ? '' : 's'}
  in this window are flagged for review, so their verdict may still change.</p>` : ''}
  ${counts.earliest_seen ? `<p class="note">The oldest post held for this tenant is from
  ${esc(dayLabel(counts.earliest_seen))}${counts.reason === 'collection_started_mid_baseline'
    ? ' — collection began inside the comparison period, so a fall against it would be the '
      + 'start of the record rather than a change in behaviour'
    : ''}.</p>` : ''}
  </section>`;
};

const districtsSection = (d) => {
  const rows = d.districts || [];
  const geo = d.geo_coverage || {};
  return `<section class="flow"><h2>Geography</h2>
  <table><thead><tr>
    <th>District</th><th class="n">News</th><th class="n">Adverse news</th>
    <th class="n">Social</th><th class="n">Adverse social</th><th class="n">Total</th>
    <th class="n">Adverse share</th>
  </tr></thead><tbody>
    ${rows.length ? rows.map((r) => `<tr>
      <td><strong>${esc(r.district)}</strong></td>
      <td class="n">${num(r.news)}</td><td class="n">${num(r.news_adverse)}</td>
      <td class="n">${num(r.social)}</td><td class="n">${num(r.social_adverse)}</td>
      <td class="n">${num(r.total)}</td>
      <td class="n">${pct(r.pressure)}</td>
    </tr>`).join('') : emptyRow(7, 'No row in this window carried a district.')}
  </tbody></table>
  <p class="note">District coverage: ${pct(geo.news_pct)} of ${num(geo.news_total)} articles
  and ${pct(geo.social_pct)} of ${num(geo.social_total)} public posts were located. A
  district missing from this table may be quiet or may simply be untagged; the two cannot be
  told apart from here. "Adverse share" is taken over the items that actually carried a
  verdict, not over everything collected — over the collected total, a district with a
  hundred unanalysed rows and five adverse ones reads as calm.</p>
  </section>`;
};

const mediaSection = (d) => {
  const m = d.media || {};
  return `<section class="flow"><h2>Press coverage</h2>
  <h3>Outlets</h3>
  <table><thead><tr>
    <th>Outlet</th><th class="n">Articles</th><th class="n">Net</th><th>Split</th>
  </tr></thead><tbody>
    ${(m.outlets || []).length ? m.outlets.map((o) => `<tr>
      <td><strong>${esc(o.outlet)}</strong></td><td class="n">${num(o.total)}</td>
      <td class="n">${netCell(o.net)}</td><td>${stackBar(o, 120)}</td>
    </tr>`).join('') : emptyRow(4, 'No article in this window.')}
  </tbody></table>
  ${(m.categories || []).length ? `<h3>Coverage by category</h3>
  <table><thead><tr><th>Category</th><th class="n">Articles</th><th class="n">Net</th>
  <th>Split</th></tr></thead><tbody>
    ${m.categories.map((c) => `<tr><td>${esc(c.category)}</td>
      <td class="n">${num(c.total)}</td><td class="n">${netCell(c.net)}</td>
      <td>${stackBar(c, 120)}</td></tr>`).join('')}
  </tbody></table>` : ''}
  </section>`;
};

const alertsSection = (d) => {
  /**
   * BOTH names, deliberately.
   *
   * The dashboard payload calls this `alerts_panel`; both report endpoints rename it to
   * `alerts`. Reading only the first meant every exported report printed "No alert was
   * raised in this window" over a window that had them — a false statement that looked
   * like a quiet week.
   */
  const a = d.alerts_panel || d.alerts || {};
  return `<section><h2>Alerts</h2>
  <div class="tiles">
    <div class="tile"><div class="big">${num(a.total)}</div><div class="cap">Raised</div></div>
    <div class="tile"><div class="big">${num(a.open)}</div><div class="cap">Still open</div></div>
    <div class="tile"><div class="big">${num(a.by_risk?.high)}</div><div class="cap">High risk</div></div>
    <div class="tile"><div class="big">${num(a.by_risk?.medium)}</div><div class="cap">Medium risk</div></div>
    <div class="tile"><div class="big">${num(a.needs_review)}</div><div class="cap">Need review</div></div>
  </div>
  ${(a.by_type || []).length ? `<h3>By type</h3>
  <table><thead><tr><th>Type</th><th class="n">Alerts</th></tr></thead><tbody>
    ${a.by_type.slice(0, 10).map((t) => `<tr><td>${esc(t.type)}</td>
      <td class="n">${num(t.total)}</td></tr>`).join('')}
  </tbody></table>` : '<p class="empty">No alert was raised in this window.</p>'}
  ${a.by_risk?.unset ? `<p class="note">${num(a.by_risk.unset)} alert${a.by_risk.unset === 1 ? '' : 's'}
  carry no risk level and are counted in the total but in none of the risk tiles.</p>` : ''}
  </section>`;
};

const leadersSection = (d) => {
  const rows = d.leaders || [];
  return `<section class="flow"><h2>Leaders mentioned</h2>
  <table><thead><tr>
    <th>Leader</th><th>Side</th><th class="n">Mentions</th><th class="n">Net</th>
    <th>Split</th><th>Confidence</th>
  </tr></thead><tbody>
    ${rows.length ? rows.map((l) => `<tr>
      <td><strong>${esc(l.name)}</strong></td>
      <td>${l.rostered ? esc(l.alignment || '—') : '<span class="muted">not on roster</span>'}</td>
      <td class="n">${num(l.total)}</td><td class="n">${netCell(l.net)}</td>
      <td>${stackBar(l, 110)}</td>
      <td>${l.confident ? 'enough volume' : `<span class="muted">below ${num(d.issue_min)} posts</span>`}</td>
    </tr>`).join('') : emptyRow(6, 'No leader was named in this window.')}
  </tbody></table>
  <p class="note">A leader who is not on the roster has no configured side, so nothing here
  claims one. Rows below the volume floor are shown because their absence would be
  misleading, and marked because their net score is not stable.</p>
  </section>`;
};

const benchmarkSection = (b, subjectName) => {
  if (!b) return '';

  /**
   * The subject's own row is printed in both branches. Without a benchmark the number is
   * still the subject of the report — withholding it because there is nobody to compare
   * against would leave the leader brief with no figure for the leader.
   */
  const subjectRow = b.subject ? `<tr style="background:#f1f5f9">
      <td><strong>${esc(b.subject.name)}</strong> <span class="muted">(subject)</span></td>
      <td class="n">${num(b.subject.total)}</td>
      <td class="n">${netCell(b.subject.net)}</td>
      <td>${stackBar(b.subject, 110)}</td>
    </tr>` : '';

  if (b.comparable === false) {
    return `<section><h2>Against peers</h2>
      ${subjectRow ? `<table><thead><tr>
        <th>Leader</th><th class="n">Mentions</th><th class="n">Net</th><th>Split</th>
      </tr></thead><tbody>${subjectRow}</tbody></table>` : ''}
      <p class="empty">Not enough comparable peers to benchmark${b.reason ? ` — ${esc(b.reason)}` : ''}.</p>
      <p class="note">A single peer is not a benchmark. Showing one anyway would turn an
      accident of who else got mentioned into a ranking.</p></section>`;
  }
  return `<section class="flow"><h2>Against peers</h2>
  <p>${esc(subjectName || 'This leader')} sits against ${num(b.peer_count)} peer${b.peer_count === 1 ? '' : 's'}
  on the same side${b.side ? ` (${esc(b.side)})` : ''} with enough volume to compare. Median
  peer net score: <strong>${signed(b.median_net)}</strong>.</p>
  <table><thead><tr>
    <th>Leader</th><th class="n">Mentions</th><th class="n">Net</th><th>Split</th>
  </tr></thead><tbody>
    ${subjectRow}
    ${(b.peers || []).map((p) => `<tr>
      <td>${esc(p.name)}</td><td class="n">${num(p.total)}</td>
      <td class="n">${netCell(p.net)}</td><td>${stackBar(p, 110)}</td>
    </tr>`).join('')}
  </tbody></table>
  <p class="note">Same-side peers only. Comparing a leader's net score against the
  opposition's would measure which side the public prefers, not how this leader is doing
  within their own.</p>
  </section>`;
};

const spreadingSection = (d) => {
  const rows = d.spreading || [];
  if (!rows.length) return '';
  return `<section class="flow"><h2>What is travelling</h2>
  <table><thead><tr>
    <th>Post</th><th>Verdict</th><th class="n">Engagement</th><th>When</th>
  </tr></thead><tbody>
    ${rows.map((r) => `<tr>
      <td>${esc(r.text)}
        <div class="muted" style="font-size:8.5px;margin-top:2px">
          ${r.handle ? `@${esc(r.handle)}` : 'account not recorded'}
          · ${esc(r.platform || '—')}${r.topic ? ` · ${esc(r.topic)}` : ''}</div></td>
      <td>${chip(r.label)}</td><td class="n">${num(r.engagement)}</td>
      <td>${esc(dayLabel(r.posted_at))}</td>
    </tr>`).join('')}
  </tbody></table>
  <p class="note">Ranked by engagement. These are the posts shaping the impression, whatever
  the overall split says — a single adverse post that travelled far outweighs many that
  nobody saw.</p>
  </section>`;
};

const recentSection = (d) => {
  const rows = d.recent_mentions || [];
  if (!rows.length) return '';
  return `<section class="flow"><h2>Most recent mentions</h2>
  <table><thead><tr>
    <th>Post</th><th>Voice</th><th>Verdict</th><th>When</th>
  </tr></thead><tbody>
    ${rows.map((r) => `<tr>
      <td>${esc(r.text)}
        <div class="muted" style="font-size:8.5px;margin-top:2px">
          ${r.handle ? `@${esc(r.handle)}` : 'account not recorded'}
          ${r.district ? ` · ${esc(r.district)}` : ''}</div></td>
      <td>${esc(r.voice || '—')}</td>
      <td>${chip(r.label, { inferred: r.inferred })}${r.needs_review ? ' <span class="muted">needs review</span>' : ''}</td>
      <td>${esc(dayLabel(r.posted_at))}</td>
    </tr>`).join('')}
  </tbody></table>
  <p class="note">An asterisk marks a verdict inferred from an earlier sentiment pass rather
  than scored by the stance engine.</p>
  </section>`;
};

const modulesSection = (d) => {
  const rows = (d.modules || []).filter((m) => m.configured !== false);
  if (!rows.length) return '';
  return `<section><h2>Other activity</h2>
  <table><thead><tr>
    <th>Module</th><th class="n">In this window</th><th class="n">All time</th><th>Status</th>
  </tr></thead><tbody>
    ${rows.map((m) => `<tr><td>${esc(m.label)}</td>
      <td class="n">${m.available ? num(m.in_window) : '—'}</td>
      <td class="n">${m.available ? num(m.total) : '—'}</td>
      <td>${m.available ? '' : `<span class="muted">not available${m.error ? `: ${esc(m.error)}` : ''}</span>`}</td>
    </tr>`).join('')}
  </tbody></table>
  </section>`;
};

/* ════════════════════════════════════════════════════════════════════════════════════
   the three documents
   ════════════════════════════════════════════════════════════════════════════════════ */

const subjectLine = (d) => {
  const p = d.principal || {};
  const name = d.subject?.kind === 'leader' ? d.subject.name : p.name;
  /**
   * No name, no subject line. "in opposition" on its own is not a subject — it would
   * leave a report headed with a standing but no one it is about, which reads as a
   * rendering bug rather than as the missing configuration it actually is.
   */
  if (!name) return 'Subject not configured';
  return [
    name,
    p.title,
    p.party,
    p.state,
    p.in_power ? null : 'in opposition',
  ].filter(Boolean).join(' · ');
};

/**
 * The perception / monitoring report — the full picture, every section.
 *
 * This is the document the leader report endpoint feeds, and the one that carries the
 * evidence: quotes, drivers, emotion. The others are narrower reads of the same data.
 */
export const buildPerceptionReport = (payload) => {
  /**
   * Nullish-tolerant on purpose. These builders run on whatever the report endpoint
   * returned, and a failed or partial fetch must produce a document that says what is
   * missing rather than a blank screen and a TypeError in the console.
   */
  const d = payload || {};
  return shell({
    title: `Perception report — ${subjectLine(d)}`,
    cover: coverBlock({
      heading: 'Perception report',
      subject: subjectLine(d),
      window: d.window,
      generatedAt: d.generated_at,
      kind: d.subject?.kind === 'leader' ? 'Single leader' : 'All leaders',
    }),
    sections: [
      caveatsSection(d),
      headlineSection(d),
      findingsSection(d),
      trendSection(d),
      streamsSection(d),
      issuesSection(d),
      issueTrackingSection(d),
      issueQuotesSection(d),
      quotesSection(d.evidence),
      driversSection(d.evidence),
      emotionSection(d.evidence),
      districtsSection(d),
      mediaSection(d),
      narrativeSection(d),
      alertsSection(d),
      threatsSection(d),
      rosterSection(d),
      leadersSection(d),
      spreadingSection(d),
      recentSection(d),
      coverageSection(d),
    ],
  });
};

/**
 * The executive read — short. Caveats, where things stand, what stands out, movement,
 * issues, press, alerts. No quote appendix: this document is read in a meeting.
 */
export const buildExecutiveReport = (payload) => {
  /**
   * Nullish-tolerant on purpose. These builders run on whatever the report endpoint
   * returned, and a failed or partial fetch must produce a document that says what is
   * missing rather than a blank screen and a TypeError in the console.
   */
  const d = payload || {};
  return shell({
    title: `Executive brief — ${subjectLine(d)}`,
    cover: coverBlock({
      heading: 'Executive brief',
      subject: subjectLine(d),
      window: d.window,
      generatedAt: d.generated_at,
      kind: 'Whole state',
    }),
    sections: [
      caveatsSection(d),
      headlineSection(d),
      findingsSection(d),
      trendSection(d),
      streamsSection(d),
      issuesSection(d),
      issueTrackingSection(d),
      districtsSection(d),
      mediaSection(d),
      narrativeSection(d),
      alertsSection(d),
      threatsSection(d),
      rosterSection(d),
      modulesSection(d),
      coverageSection(d),
    ],
  });
};

/** One leader's standing, with the peer benchmark the whole-state report has no use for. */
export const buildPoliticianReport = (payload) => {
  /**
   * Nullish-tolerant on purpose. These builders run on whatever the report endpoint
   * returned, and a failed or partial fetch must produce a document that says what is
   * missing rather than a blank screen and a TypeError in the console.
   */
  const d = payload || {};
  return shell({
    title: `Leader brief — ${d.subject?.name || subjectLine(d)}`,
    cover: coverBlock({
      heading: 'Leader brief',
      subject: subjectLine(d),
      window: d.window,
      generatedAt: d.generated_at,
      kind: d.subject?.name ? `Subject: ${d.subject.name}` : 'Single leader',
    }),
    sections: [
      caveatsSection(d),
      headlineSection(d),
      findingsSection(d),
      trendSection(d),
      benchmarkSection(d.benchmark, d.subject?.name),
      issuesSection(d),
      issueTrackingSection(d),
      issueQuotesSection(d),
      quotesSection(d.evidence),
      driversSection(d.evidence),
      districtsSection(d),
      mediaSection(d),
      narrativeSection(d),
      threatsSection(d),
      spreadingSection(d),
      coverageSection(d),
    ],
  });
};

/**
 * Pick the builder for a report type.
 *
 * Keyed on the `report` field the backend puts in the payload, so the document shape is
 * decided by what was actually fetched rather than by what the dialog asked for. The two
 * can diverge — the politician endpoint 400s without a leader — and when they do, the
 * payload is right.
 */
export const BUILDERS = {
  leader: buildPerceptionReport,
  perception: buildPerceptionReport,
  executive: buildExecutiveReport,
  politician: buildPoliticianReport,
};

export const buildReport = (data) => {
  const builder = BUILDERS[data?.report] || buildPerceptionReport;
  return builder(data);
};

export default {
  esc,
  REPORT_FONT_STACK,
  buildPerceptionReport,
  buildExecutiveReport,
  buildPoliticianReport,
  buildReport,
  BUILDERS,
};
