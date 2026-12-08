/**
 * politicalImpactController — the reachable surface for the two Area A
 * services that had none: political impact scoring and generated advice.
 *
 * Until this file existed, politicalImpactService and recommendationAdviceService
 * were complete and tested but unreferenced — nothing in the running app could
 * produce a number from them. The clone reaches them from two different pages
 * (an intelligence route for the score, the CM brief for the advice). The brief
 * is a separate module that is not built here yet, so both are exposed on one
 * endpoint: the impact rows ARE the findings, and the advice says what to do
 * about each one.
 *
 * ── TENANT ─────────────────────────────────────────────────────────────────
 * Every query below is scoped by `tenant_id`, and computeImpact itself throws
 * without a tenant. A constituency name does not say whose mentions it counted,
 * so an unscoped aggregate here would read as entirely normal while being one
 * tenant's table built from another's posts.
 *
 * ── WHAT IS MEASURED AND WHAT IS WRITTEN ───────────────────────────────────
 * Every figure comes from the database. Only `action` can be model-written, and
 * only when ADVICE_ENABLED is on; `action_source` records which it was on each
 * row, so the page can say so. Advice is opt-in per request (`?advice=1`) as
 * well, because it costs GPU time the ranking does not need.
 */

const { computeImpact, levelFromScore } = require('../services/politicalImpactService');
const { adviseAll, adviceStats } = require('../services/recommendationAdviceService');
const { getEngine } = require('../services/stance');
const { getTenantContext, getTenantId } = require('../config/tenantContext');
const Grievance = require('../models/Grievance');
const { ADVERSE_STANCES } = require('../services/politicalImpactService');

/** How many findings get quotes fetched and advice generated. */
const FINDING_LIMIT = 8;

/** Quotes per finding. Enough for the model to name the actual grievance. */
const QUOTES_PER_FINDING = 3;

const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());

/**
 * The written action line, which is what ships when generation is off, slow or
 * unusable. Deliberately generic: it is a fallback, not advice, and the honest
 * version of a fallback does not pretend to know the grievance.
 */
const templateAction = (row) => {
  const where = row.district ? `${row.ac} (${row.district})` : row.ac;
  if (row.level === 'critical' || row.level === 'high') {
    return `Put ${where} on today's list — read the posts behind this score before the office answers anything publicly.`;
  }
  if (row.adverse_mentions > 0) {
    const one = row.adverse_mentions === 1;
    return `Check what the ${row.adverse_mentions} critical ${one ? 'post' : 'posts'} from ${where} `
      + `${one ? 'is' : 'are'} about and whether one department owns ${one ? 'it' : 'all of them'}.`;
  }
  return `Watch ${where} — volume is up but nothing in it is hostile yet.`;
};

/**
 * Turn an impact row into the finding shape the advice service reads. The field
 * names are the service's, not ours: `headline`, `detail`, `evidence.anti`,
 * `quotes`.
 */
const toFinding = (row) => ({
  kind: 'constituency_pressure',
  topic: row.ac,
  severity: row.level,
  impact: row.impact_total,
  headline: `${row.ac}${row.district ? `, ${row.district}` : ''} is carrying the most political pressure in this window`,
  detail: `${row.complaint_volume} mentions, ${row.adverse_mentions} of them against us, `
    + `average effect on us ${row.avg_client_sentiment}. Impact score ${row.impact_total}/100 (${row.level}).`,
  evidence: {
    anti: row.adverse_mentions,
    adverse: row.adverse_mentions,
    volume: row.complaint_volume,
    engagement: row.engagement_total,
  },
  /**
   * The recurring subject, from the tenant's own agenda themes via the signal
   * layer. `term`/`posts` are the advice service's field names. Empty when the
   * tenant has configured no themes — the prompt then simply omits the line
   * rather than guessing a topic.
   */
  themes: (row.top_issues || []).map((i) => ({ term: i.issue, posts: i.posts })),
  quotes: [],
  action: templateAction(row),
  action_source: 'template',
  ac: row.ac,
  district: row.district,
});

/**
 * The posts behind the top findings, so the advice is written from what people
 * actually wrote rather than from the score. One query for all of them.
 */
const attachQuotes = async (findings, tenantId, cutoff) => {
  if (!findings.length) return;
  const acs = findings.map((f) => f.ac).filter(Boolean);
  if (!acs.length) return;

  const docs = await Grievance.find({
    tenant_id: tenantId,
    post_date: { $gte: cutoff },
    'detected_location.constituency': { $in: acs },
    'analysis.stance': { $in: [...ADVERSE_STANCES] },
    is_active: { $ne: false },
  })
    .select({ _id: 0, text: 1, 'detected_location.constituency': 1, engagement: 1 })
    // Loudest first — the posts that are actually driving the score.
    .sort({ 'engagement.likes': -1, post_date: -1 })
    .limit(acs.length * QUOTES_PER_FINDING * 4)
    .lean();

  const byAc = new Map();
  for (const d of docs) {
    const ac = d.detected_location?.constituency;
    if (!ac) continue;
    const list = byAc.get(ac) || [];
    if (list.length >= QUOTES_PER_FINDING) continue;
    const text = String(d.text || '').trim();
    if (text) list.push(text);
    byAc.set(ac, list);
  }
  for (const f of findings) f.quotes = byAc.get(f.ac) || [];
};

/** The tenant's own words for the prompt. Nothing about any client is hardcoded. */
const adviceContext = (tenantId, windowStr) => {
  const political = getTenantContext()?.tenant?.political_config || {};
  const m = String(windowStr || '24h').match(/^(\d+)\s*([hdw])$/i);
  const hours = m ? Number(m[1]) * (m[2].toLowerCase() === 'h' ? 1 : m[2].toLowerCase() === 'd' ? 24 : 168) : 24;
  return {
    tenantId,
    principal_title: political.position_title || political.politician_name || '',
    state: political.state || '',
    party: political.party_name || '',
    days: Math.max(1, Math.round(hours / 24)),
  };
};

/* ─── GET /api/intelligence-dashboard/political-impact ─────────────────── */

const getPoliticalImpact = async (req, res) => {
  try {
    const tenantId = getTenantId() || req.tenantId;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'No tenant in scope for this request.' });
    }

    // The engine carries this tenant's impact_config (weights and bucket
    // boundaries). A tenant that has not set any gets the defaults.
    let engine = null;
    try {
      engine = await getEngine();
    } catch (err) {
      console.warn(`[political-impact] engine unavailable, using default weights: ${err.message}`);
    }

    const windowStr = req.query.window || '24h';
    const data = await computeImpact({
      window: windowStr,
      minVolume: req.query.minVolume,
      limit: req.query.limit,
      tenantId,
      engine,
    });

    const wantAdvice = truthy(req.query.advice);
    const findings = data.rows.slice(0, FINDING_LIMIT).map(toFinding);

    if (wantAdvice && findings.length) {
      await attachQuotes(findings, tenantId, data.cutoff);
      await adviseAll(findings, adviceContext(tenantId, windowStr));
    }

    res.set('Cache-Control', 'private, max-age=15');
    return res.json({
      ok: true,
      ...data,
      findings,
      advice: {
        requested: wantAdvice,
        ...adviceStats(),
        // Says plainly how many lines on this page the model wrote.
        generated: findings.filter((f) => f.action_source === 'model').length,
      },
    });
  } catch (err) {
    console.error('[political-impact] failed:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
};

/* ─── GET /api/intelligence-dashboard/political-impact/status ──────────── */

/**
 * Diagnostics only: whether generation is on, whether the breaker has tripped,
 * and this tenant's weights. No scoring, no model call.
 */
const getPoliticalImpactStatus = async (req, res) => {
  try {
    const tenantId = getTenantId() || req.tenantId;
    let engine = null;
    try { engine = await getEngine(); } catch { /* defaults are fine here */ }
    const { resolveWeights, resolveLevels } = require('../services/politicalImpactService');
    return res.json({
      ok: true,
      tenant_id: tenantId,
      weights: resolveWeights(engine?.impactConfig),
      levels: resolveLevels(engine?.impactConfig),
      advice: adviceStats(),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};

module.exports = {
  getPoliticalImpact,
  getPoliticalImpactStatus,
  // exported for tests
  templateAction,
  toFinding,
  adviceContext,
  levelFromScore,
};
