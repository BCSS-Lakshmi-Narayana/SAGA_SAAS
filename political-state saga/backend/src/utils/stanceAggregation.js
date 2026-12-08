/**
 * stanceAggregation.js — one definition of "count these posts by sentiment".
 *
 * WHY THIS EXISTS
 * ───────────────
 * Roughly twenty aggregations in this backend group by `analysis.sentiment`,
 * three of them through hand-written accumulator blocks that were copied and
 * then drifted (one folds 'moderate' into neutral, two do not). Every one of
 * them answers the WRONG QUESTION:
 *
 *   `sentiment`        — is the TEXT positive or negative?
 *   `client_sentiment` — is this GOOD OR BAD FOR THIS CLIENT?
 *
 * THE ONE RULE (services/stance/labels.js): neither is derived from the other.
 * "BJP has looted the treasury" is negative text. For a BJP client it is bad
 * news; for their opponent it is good news. A dashboard built on `sentiment`
 * shows both clients the same chart, which is the bug the whole stance pipeline
 * exists to fix.
 *
 * ── ADDITIVE, NOT A REPLACEMENT ────────────────────────────────────────────
 * This does NOT silently redefine the existing numbers. It returns the legacy
 * tone counts under the names callers already use, and adds the client-relative
 * and per-stance counts beside them. A screen then opts in, and during the
 * changeover both readings are visible at once — which is the only way to tell
 * a real shift from a change of definition.
 *
 * ── WHERE THE LABEL MAPPING COMES FROM ─────────────────────────────────────
 * `LABEL_TO_STANCES` is imported from utils/stanceFilter, never re-listed here.
 * A second copy of "which stances count as supportive" is exactly how a chart
 * comes to disagree with the filtered list beside it (tracker risk R23), and
 * `check-stance-writers` RULE D forbids re-deriving it.
 *
 * ── MISSING DATA IS REPORTED, NOT GUESSED ──────────────────────────────────
 * Records written before Stage 5 have no `client_sentiment`. Those fall back to
 * the legacy field, and the count of how many did is RETURNED, so a screen
 * showing odd numbers can be traced to un-backfilled rows rather than to the
 * formula.
 */

const { LABEL_TO_STANCES } = require('./stanceFilter');

/** Mongo treats 'moderate' as a historical spelling of neutral. */
const NEUTRAL_TONES = ['neutral', 'moderate'];

const field = (prefix, name) => `$${prefix}.${name}`;

const countIf = (expr) => ({ $sum: { $cond: [expr, 1, 0] } });

/**
 * The legacy tone counts, under the names the existing callers already read.
 *
 * Kept verbatim — including the 'moderate' fold, which only one of the three
 * copies had — so wiring this in cannot move a number that is already on a
 * screen.
 */
const toneCounts = (prefix = 'analysis') => ({
  positive: countIf({ $eq: [field(prefix, 'sentiment'), 'positive'] }),
  negative: countIf({ $eq: [field(prefix, 'sentiment'), 'negative'] }),
  neutral: countIf({ $in: [field(prefix, 'sentiment'), NEUTRAL_TONES] }),
});

/**
 * Effect on the client, with the legacy field as a fallback.
 *
 * `client_*` rather than `positive/negative` on purpose: a reader who sees
 * `positive` next to `client_positive` in the same object cannot mistake one
 * for the other, which is the whole failure mode.
 */
const clientSentimentCounts = (prefix = 'analysis') => {
  const effective = { $ifNull: [field(prefix, 'client_sentiment'), field(prefix, 'sentiment')] };
  return {
    client_positive: countIf({ $eq: [effective, 'positive'] }),
    client_negative: countIf({ $eq: [effective, 'negative'] }),
    client_neutral: countIf({ $in: [effective, NEUTRAL_TONES] }),

    // Provenance. Without these, a window of un-backfilled records produces a
    // chart that is wrong in a way nothing on the page can explain.
    from_client_sentiment: countIf({
      $and: [
        { $ne: [field(prefix, 'client_sentiment'), null] },
        { $ne: [{ $type: field(prefix, 'client_sentiment') }, 'missing'] },
      ],
    }),
    from_legacy_sentiment: countIf({
      $and: [
        {
          $or: [
            { $eq: [field(prefix, 'client_sentiment'), null] },
            { $eq: [{ $type: field(prefix, 'client_sentiment') }, 'missing'] },
          ],
        },
        { $ne: [field(prefix, 'sentiment'), null] },
        { $ne: [{ $type: field(prefix, 'sentiment') }, 'missing'] },
      ],
    }),
  };
};

/**
 * Counts per DISPLAY LABEL, expanded from stanceFilter's mapping so a chart and
 * the filtered list behind it can never disagree. The legacy `pro_target`
 * family is included because stanceFilter includes it.
 */
const labelCounts = (prefix = 'analysis') => {
  const out = {};
  for (const [label, stances] of Object.entries(LABEL_TO_STANCES)) {
    out[`stance_${label}`] = countIf({ $in: [field(prefix, 'stance'), stances] });
  }
  /**
   * Scored but unlabelled: a record whose stance is absent or empty. Counted
   * rather than folded into `neutral`, because "we have not scored this" and
   * "this is neutral" are different facts and a chart that merges them
   * overstates how much it knows.
   */
  out.stance_unscored = countIf({
    $or: [
      { $eq: [field(prefix, 'stance'), null] },
      { $eq: [field(prefix, 'stance'), ''] },
      { $eq: [{ $type: field(prefix, 'stance') }, 'missing'] },
    ],
  });
  return out;
};

/** Engagement, damped the same way politicalImpactService damps it. */
const engagementCount = () => ({
  $sum: {
    $add: [
      { $ifNull: ['$engagement.likes', 0] },
      { $ifNull: ['$engagement.retweets', 0] },
      { $ifNull: ['$engagement.replies', 0] },
      { $ifNull: ['$engagement.quotes', 0] },
      // Views run an order of magnitude higher and are inflated by autoplay, so
      // undamped they would be the only signal that ever moved.
      { $floor: { $divide: [{ $ifNull: ['$engagement.views', 0] }, 10] } },
    ],
  },
});

/**
 * One accumulator block for a `$group` stage.
 *
 * @param {object}  [opts]
 * @param {string}  [opts.prefix='analysis']   'analysis' for Grievance/NewsArticle,
 *                                             'political' for Content/Alert
 * @param {boolean} [opts.tone=true]           legacy positive/negative/neutral
 * @param {boolean} [opts.client=true]         client-relative counts + provenance
 * @param {boolean} [opts.stance=true]         per-label counts
 * @param {boolean} [opts.risk=false]          avg_risk_score
 * @param {boolean} [opts.engagement=false]    engagement total
 */
const sentimentAccumulators = ({
  prefix = 'analysis',
  tone = true,
  client = true,
  stance = true,
  risk = false,
  engagement = false,
} = {}) => ({
  total: { $sum: 1 },
  ...(tone ? toneCounts(prefix) : {}),
  ...(client ? clientSentimentCounts(prefix) : {}),
  ...(stance ? labelCounts(prefix) : {}),
  ...(risk ? { avg_risk_score: { $avg: { $ifNull: [field(prefix, 'risk_score'), 0] } } } : {}),
  ...(engagement ? { engagement: engagementCount() } : {}),
});

/**
 * Normalise one `$group` result row into a plain shape for an API response.
 *
 * Exists so a controller does not hand the raw accumulator names to the
 * frontend: `from_legacy_sentiment` is diagnostic, not a chart series, and it
 * belongs beside the numbers it explains rather than inside them.
 */
const readBucket = (row = {}) => {
  const total = row.total || 0;
  const fromClient = row.from_client_sentiment || 0;
  const fromLegacy = row.from_legacy_sentiment || 0;
  return {
    total,
    // what the TEXT said
    tone: {
      positive: row.positive || 0,
      negative: row.negative || 0,
      neutral: row.neutral || 0,
    },
    // what it meant FOR THIS CLIENT
    client: {
      positive: row.client_positive || 0,
      negative: row.client_negative || 0,
      neutral: row.client_neutral || 0,
    },
    stance: {
      supportive: row.stance_supportive || 0,
      opposing: row.stance_opposing || 0,
      neutral: row.stance_neutral || 0,
      unrelated: row.stance_unrelated || 0,
      unscored: row.stance_unscored || 0,
    },
    coverage: {
      // `total` is repeated here on purpose: callers pass `coverage` around on its own
      // (a UI guards on it before rendering a warning), and a coverage object that
      // cannot say what it is a fraction OF is unusable in isolation.
      total,
      from_client_sentiment: fromClient,
      from_legacy_sentiment: fromLegacy,
      unscored: Math.max(0, total - fromClient - fromLegacy),
      // Said out loud, because a mostly-legacy window is the one case where the
      // client-relative numbers should not be trusted as client-relative.
      client_relative_pct: total ? Math.round((fromClient / total) * 100) : 0,
    },
    ...(row.avg_risk_score !== undefined
      ? { avg_risk_score: Number((row.avg_risk_score || 0).toFixed(1)) } : {}),
    ...(row.engagement !== undefined ? { engagement: row.engagement || 0 } : {}),
  };
};

module.exports = {
  NEUTRAL_TONES,
  toneCounts,
  clientSentimentCounts,
  labelCounts,
  engagementCount,
  sentimentAccumulators,
  readBucket,
};
