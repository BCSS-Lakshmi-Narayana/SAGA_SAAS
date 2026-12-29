/**
 * briefReport.js — delivering a built report to the user.
 *
 * The report BUILDERS live in lib/politicalReports.js. This file only moves the finished
 * document: a new tab, a downloaded file, or a server-rendered PDF.
 *
 * ═══ DELIVERY NEVER DEPENDS ON POPUPS ════════════════════════════════════════════════
 * A per-day or per-handle export produces several documents. Browsers block every
 * `window.open` after the first within one user gesture, so a 7-day export would open one
 * tab and silently drop six — and the user would believe the other six failed to build.
 *
 * So: "download" is the default for anything producing more than one document. It always
 * works, needs no permission, and leaves files the user can keep.
 *
 * The font stack the documents name lives in politicalReports.js, next to the CSS that
 * uses it — keeping it here would make that module import this one, and this one imports
 * axios, which would drag a configured HTTP client into a pure HTML builder and its tests.
 */

import api from './api';

/**
 * Filesystem-safe download name.
 *
 * Deliberately at least as strict as the backend's own sanitiser (briefPdfController's
 * Content-Disposition line), not identical to it: leading dots are stripped as well, so a
 * leader name that starts with punctuation cannot produce a dotfile, and an input that
 * sanitises away to nothing falls back to 'report' rather than to an empty name.
 */
export const safeFilename = (name) => String(name || 'report')
  .replace(/[^A-Za-z0-9._-]+/g, '-')
  .replace(/^[-.]+|[-.]+$/g, '')
  .slice(0, 120) || 'report';

/**
 * Open a built report in a new tab.
 *
 * Uses a blob URL rather than `document.write` into the opened window: writing into
 * another window is blocked by some browsers' COOP settings and silently produces a blank
 * tab. Returns false when the popup was blocked, so the caller can fall back to a
 * download instead of assuming it worked.
 */
export const openBriefReport = (html, title = 'Report') => {
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (!win) {
      URL.revokeObjectURL(url);
      return false;
    }
    try { win.document.title = title; } catch { /* cross-origin blob, not important */ }
    /**
     * Revoked late, not immediately. Revoking before the new tab has fetched the blob
     * leaves a blank page, and there is no event here that reliably says it has.
     */
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  } catch {
    return false;
  }
};

/** Download a built report as a standalone .html file. */
export const downloadBriefReport = (html, filename = 'report') => {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFilename(filename)}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};

const saveBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

/**
 * Make the Narrative Brief for a period on the server and download it as a PDF.
 *
 * The first report on a long period reads every post that takes a side, which can take minutes.
 * So it is started, followed, and downloaded when it is ready, instead of one long request.
 *
 * @param {object}   p             { from, to } as YYYY-MM-DD
 * @param {object}   [opts]
 * @param {Function} [opts.onProgress] called with { state, stage, done, total }
 * @param {Function} [opts.isCancelled] stop waiting when it returns true
 * @returns {Promise<object|null>} what was read for it, or null when cancelled
 */
export const exportNarrativeBrief = async ({ from, to }, { onProgress = () => {}, isCancelled = () => false } = {}) => {
  let { data: job } = await api.post('/brief/narrative', { from, to });
  let misses = 0;
  while (job.state !== 'done') {
    if (job.state === 'failed') throw new Error(job.message || 'The report could not be made.');
    onProgress(job);
    await wait(1500);
    if (isCancelled()) return null;
    try {
      job = (await api.get(`/brief/narrative/${job.id}`)).data;
      misses = 0;
    } catch (err) {
      // One lost answer must not lose a report that is still being made.
      misses += 1;
      if (err?.response?.status === 404 || misses > 5) throw err;
    }
  }
  const res = await api.get(`/brief/narrative/${job.id}/pdf`, { responseType: 'blob' });
  const named = /filename="([^"]+)"/.exec(res.headers?.['content-disposition'] || '')?.[1];
  saveBlob(res.data, named || `Narrative-Brief_${from}${from === to ? '' : `_to_${to}`}.pdf`);
  return job.review || {};
};

/**
 * Render a report to PDF on the server and download it.
 *
 * The document is sent as-is: the builder here is the single source of truth for what a
 * report looks like, so the server renders exactly what the user would otherwise have
 * downloaded rather than rebuilding it from the data.
 *
 * @param {string} html
 * @param {string} filename
 * @param {object} [opts]
 * @param {'deck'|'brief'} [opts.layout] templates that draw their own page chrome
 * @param {'page'} [opts.footer]          a centred "Page N of M"
 * @param {object} [opts.chrome]          { headerLeft, headerRight, footerLeft }
 */
export const downloadBriefPdf = async (html, filename = 'report', opts = {}) => {
  const { data } = await api.post(
    '/brief/pdf',
    {
      html,
      filename: safeFilename(filename),
      layout: opts.layout,
      footer: opts.footer,
      chrome: opts.chrome,
    },
    { responseType: 'blob' },
  );

  /**
   * A failed render returns JSON, not a PDF — and with responseType 'blob' that JSON
   * arrives as a blob too, so a naive download would save an error message with a .pdf
   * extension. Read it back and surface the real message.
   */
  if (data && data.type && data.type.includes('json')) {
    const text = await data.text();
    let message = 'PDF render failed';
    try { message = JSON.parse(text).message || message; } catch { /* keep the default */ }
    throw new Error(message);
  }

  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFilename(filename)}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};

/**
 * Whether a PDF export would produce readable Indic text.
 *
 * Worth checking before offering the option: the failure mode is boxes inside a document,
 * which nobody notices until a client opens it.
 */
export const getPdfStatus = async () => {
  try {
    const { data } = await api.get('/brief/pdf/status');
    return data;
  } catch {
    return null;
  }
};

/** Fetch the brief itself. */
export const fetchBrief = async (params = {}) => {
  const { data } = await api.get('/brief', { params });
  return data;
};

/** Fetch the data behind an exported report. */
export const fetchReportData = async (type, params = {}) => {
  const path = type === 'leader' ? '/brief/leader-report' : '/brief/political-report';
  const { data } = await api.get(path, { params: type === 'leader' ? params : { ...params, type } });
  return data;
};

/** Each date in an inclusive range, for a one-report-per-day export. */
export const eachDay = (from, to, max = 62) => {
  const out = [];
  const cur = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cur <= end && out.length < max) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
};

/**
 * The brief's tables, as workbook sheets.
 *
 * A document is for reading and a workbook is for the follow-up work — sorting the
 * districts, filtering the outlets, pasting a column into something else. So this exports
 * the TABLES, not a rendering of them: no colours, no chips, no stacked bars, just the
 * numbers each panel was drawn from.
 *
 * Caveats travel with the data. A sheet of figures separated from "only 41% of this
 * window was scored" is the version most likely to be forwarded, so it goes in first as
 * its own sheet rather than being left behind in the HTML.
 */
/**
 * One evidence object to a single cell.
 *
 * Non-primitive values are DROPPED rather than stringified: `String({})` is
 * "[object Object]", which in a spreadsheet is indistinguishable from data. Kept in step
 * with evidenceLine in lib/politicalReports.js and evidencePairs on the page.
 */
const EXCEL_EVIDENCE_ALIASES = new Set(['pro', 'anti', 'opposition', 'ours']);
const evidenceText = (ev) => {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return '';
  const parts = [];
  for (const [k, v] of Object.entries(ev)) {
    if (EXCEL_EVIDENCE_ALIASES.has(k)) continue;
    if (v === null || v === undefined || v === '') continue;
    const label = k.replace(/_/g, ' ');
    if (typeof v === 'number' || typeof v === 'string') parts.push(`${label} ${v}`);
    else if (typeof v === 'boolean') parts.push(`${label} ${v ? 'yes' : 'no'}`);
    else if (Array.isArray(v)) {
      const flat = v.filter((x) => typeof x === 'string' || typeof x === 'number');
      if (flat.length) parts.push(`${label} ${flat.join(', ')}`);
    }
  }
  return parts.join('; ');
};

/** One roster row — people and parties share these columns. */
const rosterRow = (r) => ({
  Name: r.name,
  Kind: r.is_party ? 'party' : 'person',
  Role: r.role || '',
  Side: r.alignment || (r.rostered === false ? 'not on roster' : ''),
  Items: r.total,
  Supportive: r.supportive,
  Opposing: r.opposing,
  Neutral: r.neutral,
  Net: r.net === null || r.net === undefined ? '' : r.net,
  // Blank when the two periods cannot be compared, never a zero.
  'Net change': r.net_change === null || r.net_change === undefined ? '' : r.net_change,
  'Enough volume': r.confident ? 'yes' : 'no',
});

export const briefToSheets = (d = {}) => {
  const h = d.headline || {};
  const reg = d.voice?.registry || {};
  const geo = d.geo_coverage || {};
  const cov = d.coverage || {};
  const counts = d.counts || {};

  const readMe = [
    { Item: 'Report', Value: d.report || 'brief' },
    { Item: 'Subject', Value: d.subject?.name || d.principal?.name || 'not configured' },
    { Item: 'Window from', Value: d.window?.from || '' },
    { Item: 'Window to', Value: d.window?.to || '' },
    { Item: 'Public posts counted', Value: h.public?.total ?? '' },
    {
      Item: 'Share of window actually scored',
      Value: h.analysed_share === null || h.analysed_share === undefined
        ? 'unknown' : `${h.analysed_share}%`,
    },
    {
      Item: 'Above the confidence floor',
      Value: h.confident === false ? `no (floor ${h.min_confident})` : 'yes',
    },
    {
      Item: 'Own accounts separable from the public',
      Value: reg.usable === false
        ? `NO - roster carries only ${reg.handles} handle(s), so public figures may include our own posting`
        : 'yes',
    },
    {
      Item: 'District coverage',
      Value: `news ${geo.news_pct ?? '?'}%, social ${geo.social_pct ?? '?'}% (${geo.leads || '?'}-led)`,
    },
    {
      Item: 'Action lines written by the assistant',
      Value: d.advice?.generated || 0,
    },
    {
      Item: 'Public posts carrying a topic',
      Value: cov.topic_pct === null || cov.topic_pct === undefined
        ? 'unknown' : `${cov.topic_pct}% — a post without one cannot appear on the Issues sheet`,
    },
    {
      Item: 'Oldest post held for this tenant',
      Value: counts.earliest_seen
        ? `${counts.earliest_seen}${counts.reason === 'collection_started_mid_baseline'
          ? ' — collection began inside the comparison period, so a fall against it is the '
            + 'start of the record rather than a change in behaviour'
          : ''}`
        : 'unknown',
    },
    {
      Item: 'Items still flagged for review',
      Value: cov.needs_review ?? 0,
    },
  ];

  const comparability = (row) => (row?.comparable === false ? (row.reason || 'not comparable') : '');

  return [
    { name: 'Read me first', rows: readMe },
    {
      name: 'Findings',
      rows: (d.findings || []).map((f) => ({
        Severity: f.severity,
        Impact: f.impact ?? '',
        Kind: f.kind || '',
        Finding: f.headline,
        Metric: f.metric ? `${f.metric} ${f.unit || ''}`.trim() : '',
        Detail: f.detail,
        'Recurring words': (f.themes || []).map((t) => `${t.term} (${t.posts})`).join('; '),
        Quotes: (f.quotes || []).join(' | '),
        Evidence: evidenceText(f.evidence),
        Action: f.action || '',
        'Action written by': f.action_source === 'model' ? 'assistant' : 'template',
      })),
    },
    {
      name: 'Issues',
      rows: (d.issues || []).map((i) => ({
        Issue: i.topic,
        Posts: i.total,
        'Took a side': i.took_side,
        Supportive: i.supportive,
        Opposing: i.opposing,
        Neutral: i.neutral,
        Unrelated: i.unrelated,
        Net: i.net,
        'Net previously': i.prev_net === null || i.prev_net === undefined ? '' : i.prev_net,
        // Blank, not 0, when there is no baseline or too little was scored to compare.
        'Net change': i.delta === null || i.delta === undefined || !i.delta_confident
          ? '' : i.delta,
        'We posted': i.our_posts ?? '',
        'They posted': i.opposition_posts ?? '',
        'Change %': i.comparable === false ? '' : i.change_pct,
        'Not comparable because': comparability(i),
      })),
    },
    {
      name: 'Districts',
      rows: (d.districts || []).map((r) => ({
        District: r.district,
        News: r.news,
        'Adverse news': r.news_adverse,
        Social: r.social,
        'Adverse social': r.social_adverse,
        Total: r.total,
        Scored: r.scored ?? '',
        // Over what carried a verdict, not over everything collected.
        'Adverse share of scored %': r.pressure === null || r.pressure === undefined
          ? '' : r.pressure,
      })),
    },
    {
      name: 'Outlets',
      rows: (d.media?.outlets || []).map((o) => ({
        Outlet: o.outlet, Articles: o.total, Supportive: o.supportive,
        Opposing: o.opposing, Neutral: o.neutral, Net: o.net,
      })),
    },
    {
      name: 'Leaders',
      rows: (d.leaders || []).map((l) => ({
        Leader: l.name,
        Kind: l.is_party ? 'party' : 'person',
        Side: l.rostered ? (l.alignment || '') : 'not on roster',
        Role: l.role || '',
        Mentions: l.total, Supportive: l.supportive, Opposing: l.opposing,
        Net: l.net,
        'Net change': l.net_change === null || l.net_change === undefined ? '' : l.net_change,
        'Enough volume': l.confident ? 'yes' : 'no',
      })),
    },
    {
      name: 'By day',
      rows: (d.timeline || []).map((r) => ({
        Day: r.day, Posts: r.total, Supportive: r.supportive, Opposing: r.opposing,
        Neutral: r.neutral, Unrelated: r.unrelated,
        // A day nobody took a side is blank, not 0 — a zero here would be read as neutral.
        Net: r.net === null || r.net === undefined ? '' : r.net,
      })),
    },
    {
      name: 'Travelling',
      rows: (d.spreading || []).map((r) => ({
        Post: r.text, Verdict: r.label, Handle: r.handle || '', Platform: r.platform || '',
        Topic: r.topic || '', Engagement: r.engagement, When: r.posted_at, URL: r.url || '',
      })),
    },
    {
      /**
       * Did each issue move, and were we part of why?
       *
       * Direction is blank — not "stable" — when the halves did not score enough to
       * compare. In a spreadsheet especially, a filled-in cell gets sorted and charted
       * as though it were measured.
       */
      name: 'Issue movement',
      rows: (d.issue_tracking || []).map((t) => ({
        Issue: t.topic,
        Posts: t.total,
        'Net first half': t.early_net === null || t.early_net === undefined ? '' : t.early_net,
        'Net second half': t.late_net === null || t.late_net === undefined ? '' : t.late_net,
        'Scored first half': t.early_scored,
        'Scored second half': t.late_scored,
        Movement: t.movement === null || t.movement === undefined ? '' : t.movement,
        Direction: t.measurable ? t.direction : '',
        'Not measurable because': t.measurable
          ? '' : `fewer than ${t.min_per_half} scored posts in one half`,
        'We posted first half': t.our_posts_early,
        'We posted second half': t.our_posts_late,
        'They posted first half': t.opposition_posts_early,
        'They posted second half': t.opposition_posts_late,
      })),
    },
    {
      // Opposing posts only, ranked by reach — the complaint, not the score.
      name: 'Criticism',
      rows: Object.entries(d.issue_quotes || {}).flatMap(([topic, quotes]) => (
        (quotes || []).map((q) => ({
          Issue: topic,
          Post: q.text,
          Verdict: q.label,
          Handle: q.handle || '',
          District: q.district || '',
          Engagement: q.engagement,
          When: q.posted_at || '',
          URL: q.url || '',
        }))
      )),
    },
    {
      name: 'Sources',
      rows: [d.by_source?.public, d.by_source?.press, d.by_source?.alerts]
        .filter(Boolean)
        .map((r) => ({
          Source: r.label,
          'Organic only': r.organic_only ? 'yes' : 'no',
          Items: r.total,
          'Took a side': r.took_side,
          Supportive: r.supportive,
          Opposing: r.opposing,
          Neutral: r.neutral,
          Unrelated: r.unrelated,
          'Analysed %': r.analysed_share === null || r.analysed_share === undefined
            ? '' : r.analysed_share,
          Net: r.net === null || r.net === undefined ? '' : r.net,
        }))
        .concat(d.combined ? [{
          Source: 'All three together (mixed evidence — NOT the headline)',
          'Organic only': 'no',
          Items: d.combined.total,
          'Took a side': d.combined.took_side,
          Supportive: d.combined.supportive,
          Opposing: d.combined.opposing,
          Neutral: d.combined.neutral,
          Unrelated: d.combined.unrelated,
          'Analysed %': d.combined.analysed_share ?? '',
          Net: d.combined.net === null || d.combined.net === undefined ? '' : d.combined.net,
        }] : []),
    },
    {
      name: 'Roster',
      rows: [
        ...(d.principal_sentiment && d.principal_sentiment.found
          ? [{ ...rosterRow(d.principal_sentiment), Group: 'Principal' }] : []),
        ...(d.ministers || []).map((r) => ({ ...rosterRow(r), Group: 'Our side' })),
        ...(d.opposition_leaders || []).map((r) => ({ ...rosterRow(r), Group: 'Opposition' })),
        ...(d.party && d.party.found
          ? [{ ...rosterRow(d.party), Group: 'Our party' }] : []),
        ...((d.party?.rivals) || []).map((r) => ({ ...rosterRow(r), Group: 'Rival party' })),
      ],
    },
    {
      name: 'Threats',
      rows: d.threats && d.threats.total ? [
        { Measure: 'Alerts raised', Value: d.threats.total, Note: '' },
        { Measure: 'Hostile intent stated', Value: d.threats.hostile, Note: 'what the content says it wants to do' },
        { Measure: 'High or critical risk', Value: d.threats.high_risk, Note: 'the severity estimate — a different finding from intent' },
        { Measure: 'Legal sections cited', Value: d.threats.legal_ready, Note: 'already carries a route to act on' },
        { Measure: 'Policy breaches cited', Value: d.threats.policy_ready, Note: 'reportable to the platform' },
        { Measure: 'Never triaged', Value: d.threats.untriaged, Note: 'nobody has looked at these yet' },
        ...(d.threats.by_intent || []).map((i) => ({
          Measure: `Intent: ${i.intent}`, Value: i.total, Note: '',
        })),
      ] : [],
    },
  ];
};

export default {
  briefToSheets,
  safeFilename,
  openBriefReport,
  downloadBriefReport,
  downloadBriefPdf,
  getPdfStatus,
  fetchBrief,
  fetchReportData,
  eachDay,
};
