/**
 * politicalImpactService — which constituency is under the most political
 * pressure right now (tracker T4.4).
 *
 * Four measured signals per assembly constituency over a time window:
 *
 *   1. Volume      how many mentions landed in the constituency
 *   2. Sentiment   the average effect on the client (negative raises impact)
 *   3. Engagement  likes + reposts + replies + quotes, with views dampened
 *   4. Virality    the single biggest post, as a proxy for one taking off
 *
 * Each raw signal is normalised 0..1 against the strongest constituency IN THE
 * SAME WINDOW, then weighted and summed into a 0..100 score with a level
 * bucket for colouring.
 *
 * ── THE NORMALISATION IS RELATIVE, AND THAT MATTERS ────────────────────────
 * Scores compare constituencies to each other within one window. They are NOT
 * comparable across windows or across tenants: a quiet week rescales
 * everything, so the top constituency always scores near 100 even when nothing
 * much happened. Read it as a ranking, never as a level of alarm. That is why
 * the raw counts are returned alongside every score — a reader who needs to
 * know whether this is a busy week looks at `complaint_volume`, not at the
 * score.
 *
 * ── IMPACT IS NOT RISK ─────────────────────────────────────────────────────
 * The level buckets here are deliberately NOT the risk thresholds from
 * utils/riskThresholds. Risk answers "is this content a threat"; impact answers
 * "where is the political pressure". A constituency can be noisy, engaged and
 * entirely benign. Folding the two together would file ordinary political
 * argument as a safety problem, so they stay separate scales with separate
 * configuration.
 *
 * ── WHICH SENTIMENT ────────────────────────────────────────────────────────
 * Impact reads `client_sentiment` — the effect on the client — not the tone of
 * the text. An attack on the opposition is negative in tone and good for the
 * client; counting it as pressure would point the dashboard at the
 * constituencies where things are going WELL. The generic tone is only a
 * fallback for records written before the stance work, and the response says
 * when that happened.
 */

const { getTenantId } = require('../config/tenantContext');

/* ── defaults ───────────────────────────────────────────────────────────── */

const envNum = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) ? v : fallback;
};

const DEFAULT_WEIGHTS = {
  volume: envNum('IMPACT_WEIGHT_VOLUME', 0.30),
  sentiment: envNum('IMPACT_WEIGHT_SENTIMENT', 0.25),
  engagement: envNum('IMPACT_WEIGHT_ENGAGEMENT', 0.25),
  virality: envNum('IMPACT_WEIGHT_VIRALITY', 0.20),
};

const DEFAULT_LEVELS = {
  critical: envNum('IMPACT_LEVEL_CRITICAL', 75),
  high: envNum('IMPACT_LEVEL_HIGH', 50),
  medium: envNum('IMPACT_LEVEL_MEDIUM', 25),
};

/**
 * Resolve this tenant's weights, normalised to sum to 1.
 *
 * Normalising is not cosmetic: an operator who raises one weight without
 * lowering the others would otherwise push every score past 100 and flatten the
 * ranking at the top, where it matters most.
 */
const resolveWeights = (impactConfig = {}) => {
  const pick = (key, envKey) => {
    const v = Number(impactConfig[`weight_${key}`]);
    return Number.isFinite(v) && v >= 0 ? v : DEFAULT_WEIGHTS[key];
  };
  const raw = {
    volume: pick('volume'),
    sentiment: pick('sentiment'),
    engagement: pick('engagement'),
    virality: pick('virality'),
  };
  const sum = raw.volume + raw.sentiment + raw.engagement + raw.virality;
  if (!(sum > 0)) return { ...DEFAULT_WEIGHTS };
  return {
    volume: raw.volume / sum,
    sentiment: raw.sentiment / sum,
    engagement: raw.engagement / sum,
    virality: raw.virality / sum,
  };
};

/** Resolve this tenant's buckets, keeping them ordered whatever was configured. */
const resolveLevels = (impactConfig = {}) => {
  const pick = (key) => {
    const v = Number(impactConfig[`level_${key}`]);
    return Number.isFinite(v) ? v : DEFAULT_LEVELS[key];
  };
  const critical = pick('critical');
  const high = Math.min(pick('high'), critical);
  const medium = Math.min(pick('medium'), high);
  return { critical, high, medium };
};

/** How many issues and tags a row reports. More than this is a report, not a row. */
const TOP_N = 3;

/** The busiest entries of a count map, largest first. */
const topN = (counts, n = TOP_N) => [...counts.entries()]
  .map(([key, posts]) => ({ issue: key, posts }))
  .sort((a, b) => b.posts - a.posts)
  .slice(0, n);

const levelFromScore = (score, levels = DEFAULT_LEVELS) => {
  const s = Number(score) || 0;
  if (s >= levels.critical) return 'critical';
  if (s >= levels.high) return 'high';
  if (s >= levels.medium) return 'medium';
  return 'low';
};

const parseWindow = (windowStr) => {
  const s = String(windowStr || '24h').trim().toLowerCase();
  const m = s.match(/^(\d+)\s*([hdw])$/);
  const DAY = 24 * 60 * 60 * 1000;
  if (!m) return DAY;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n <= 0) return DAY;
  if (m[2] === 'h') return n * 60 * 60 * 1000;
  if (m[2] === 'd') return n * DAY;
  if (m[2] === 'w') return n * 7 * DAY;
  return DAY;
};

/**
 * Stances that count as pressure on the client.
 *
 * Both vocabularies, because a record written before the rename still carries
 * the old words and dropping them would under-report the history.
 */
const ADVERSE_STANCES = new Set([
  'anti_client', 'anti_client_indirect', 'anti_target', 'anti_target_indirect',
]);

/* ── the computation ────────────────────────────────────────────────────── */

/**
 * @param {object}  opts
 * @param {string} [opts.window]     '24h' | '7d' | '30d' (default '24h')
 * @param {number} [opts.minVolume]  drop constituencies below N mentions
 * @param {number} [opts.limit]      return the top N
 * @param {string} [opts.tenantId]   defaults to the tenant in scope
 * @param {object} [opts.engine]     the tenant's engine, for its impact config
 */
const computeImpact = async (opts = {}) => {
  const Grievance = require('../models/Grievance');

  const tenantId = opts.tenantId || getTenantId();
  if (!tenantId) {
    /**
     * Fail closed. Without a tenant this would aggregate every tenant's
     * mentions into one table and attribute the result to whoever asked — and
     * the output would look entirely normal, because a constituency name does
     * not say whose it is.
     */
    throw new Error('[politicalImpactService] computeImpact requires a tenant. '
      + 'Call it inside runWithTenant, or pass opts.tenantId.');
  }

  const windowStr = opts.window || '24h';
  const cutoff = new Date(Date.now() - parseWindow(windowStr));
  const minVolume = Math.max(1, Number(opts.minVolume) || 1);
  const limit = Math.min(Math.max(1, Number(opts.limit) || 200), 1000);

  const weights = resolveWeights(opts.engine?.impactConfig || opts.impactConfig);
  const levels = resolveLevels(opts.engine?.impactConfig || opts.impactConfig);

  const docs = await Grievance.find({
    tenant_id: tenantId,
    post_date: { $gte: cutoff },
    'detected_location.constituency': { $ne: null },
    is_active: { $ne: false },
  }).select({
    _id: 0,
    id: 1,
    'detected_location.constituency': 1,
    'detected_location.district': 1,
    'analysis.client_sentiment': 1,
    'analysis.stance': 1,
    'analysis.sentiment': 1,
    'analysis.risk_level': 1,
    'analysis.severity': 1,
    // The signal layer's advisory read (T4.5). Rolled up below so the table can
    // say WHAT a constituency is angry about, not only how loudly.
    'analysis.signals.issues': 1,
    'analysis.signals.stance_hashtags': 1,
    engagement: 1,
  }).lean();

  const buckets = {};
  const issuesOverall = new Map();
  let scoredFromStance = 0;
  let scoredFromLegacy = 0;

  for (const d of docs) {
    const ac = d.detected_location?.constituency;
    if (!ac) continue;

    const b = buckets[ac] = buckets[ac] || {
      ac,
      district: d.detected_location?.district || null,
      count: 0,
      sentSum: 0,
      sentCount: 0,
      engSum: 0,
      engMax: 0,
      adverse: 0,
      sevCounts: { low: 0, medium: 0, high: 0, critical: 0 },
      issueCounts: new Map(),
      tagCounts: new Map(),
    };
    b.count += 1;

    /**
     * Effect on the client first; the legacy tone field only as a fallback.
     * Which one was used is reported, so a dashboard showing odd numbers can be
     * traced to un-backfilled records rather than to the formula.
     */
    let sent = d.analysis?.client_sentiment;
    if (sent) scoredFromStance += 1;
    else { sent = d.analysis?.sentiment; if (sent) scoredFromLegacy += 1; }

    if (sent === 'negative') { b.sentSum -= 1; b.sentCount += 1; }
    else if (sent === 'positive') { b.sentSum += 1; b.sentCount += 1; }
    else if (sent === 'neutral') { b.sentCount += 1; }

    if (ADVERSE_STANCES.has(String(d.analysis?.stance || '').toLowerCase())) b.adverse += 1;

    const e = d.engagement || {};
    const eng = (e.likes || 0)
      + (e.retweets || 0)
      + (e.replies || 0)
      + (e.quotes || 0)
      // Views are an order of magnitude larger than any other count and are
      // inflated by autoplay, so undamped they would be the only signal that
      // ever moved.
      + Math.floor((e.views || 0) / 10);

    b.engSum += eng;
    if (eng > b.engMax) b.engMax = eng;

    const sev = d.analysis?.severity || d.analysis?.risk_level || 'low';
    if (b.sevCounts[sev] !== undefined) b.sevCounts[sev] += 1;

    /**
     * Issues come from the tenant's own agenda themes, so one post filed under
     * three overlapping themes still counts once per ISSUE. Counted per post,
     * not per theme hit, or a tenant with more themes would appear angrier.
     */
    const seenIssues = new Set();
    for (const i of (d.analysis?.signals?.issues || [])) {
      if (!i?.issue || seenIssues.has(i.issue)) continue;
      seenIssues.add(i.issue);
      b.issueCounts.set(i.issue, (b.issueCounts.get(i.issue) || 0) + 1);
      issuesOverall.set(i.issue, (issuesOverall.get(i.issue) || 0) + 1);
    }
    for (const h of (d.analysis?.signals?.stance_hashtags || [])) {
      if (!h?.tag) continue;
      const k = String(h.tag).toLowerCase();
      const prev = b.tagCounts.get(k) || { tag: h.tag, effect: h.effect || 'unknown', posts: 0 };
      prev.posts += 1;
      b.tagCounts.set(k, prev);
    }
  }

  const acs = Object.values(buckets);

  const meta = {
    window: windowStr,
    cutoff,
    weights,
    levels,
    tenant_id: tenantId,
    sentiment_source: {
      client_sentiment: scoredFromStance,
      legacy_sentiment: scoredFromLegacy,
      none: Math.max(0, docs.length - scoredFromStance - scoredFromLegacy),
    },
    // Said out loud, because a relative score read as an absolute one is the
    // easiest way to misuse this table.
    scoring: 'relative — each signal is normalised against the strongest constituency in this window',
    // The window's issues across every constituency, for a heading above the table.
    issues: [],
  };

  meta.issues = topN(issuesOverall, 10);

  if (!acs.length) {
    return { ...meta, rows: [], totals: { ac_count: 0, mention_count: 0 } };
  }

  const maxVol = Math.max(1, ...acs.map((b) => b.count));
  const maxEng = Math.max(1, ...acs.map((b) => b.engSum));
  const maxVir = Math.max(1, ...acs.map((b) => b.engMax));

  const rows = acs
    .filter((b) => b.count >= minVolume)
    .map((b) => {
      const volNorm = b.count / maxVol;
      const engNorm = b.engSum / maxEng;
      const virNorm = b.engMax / maxVir;

      // Average effect in [-1, +1], inverted and shifted to [0, 1] so 1 means
      // strongly adverse (high pressure) and 0 means strongly favourable.
      const avgSent = b.sentCount ? (b.sentSum / b.sentCount) : 0;
      const sentNorm = Math.max(0, Math.min(1, (1 - avgSent) / 2));

      const total = Math.round(100 * (
        weights.volume * volNorm
        + weights.sentiment * sentNorm
        + weights.engagement * engNorm
        + weights.virality * virNorm
      ));

      return {
        ac: b.ac,
        district: b.district,
        complaint_volume: b.count,
        adverse_mentions: b.adverse,
        avg_client_sentiment: Number(avgSent.toFixed(3)),
        engagement_total: b.engSum,
        virality_max_post: b.engMax,
        severity_breakdown: b.sevCounts,
        scores: {
          volume: Number(volNorm.toFixed(3)),
          sentiment: Number(sentNorm.toFixed(3)),
          engagement: Number(engNorm.toFixed(3)),
          virality: Number(virNorm.toFixed(3)),
        },
        impact_total: total,
        level: levelFromScore(total, levels),

        /**
         * WHAT it is about, from this tenant's own themes and campaign tags.
         * Advisory and may be empty — a tenant with no themes configured, or a
         * window of posts from before the signal layer existed, legitimately
         * has nothing here. Empty means "no theme matched", never "no issue".
         */
        top_issues: topN(b.issueCounts),
        stance_hashtags: [...b.tagCounts.values()]
          .sort((x, y) => y.posts - x.posts)
          .slice(0, TOP_N),
      };
    })
    .sort((a, b) => b.impact_total - a.impact_total)
    .slice(0, limit);

  return {
    ...meta,
    totals: { ac_count: rows.length, mention_count: docs.length },
    rows,
  };
};

module.exports = {
  computeImpact,
  levelFromScore,
  resolveWeights,
  resolveLevels,
  parseWindow,
  DEFAULT_WEIGHTS,
  DEFAULT_LEVELS,
  ADVERSE_STANCES,
};
