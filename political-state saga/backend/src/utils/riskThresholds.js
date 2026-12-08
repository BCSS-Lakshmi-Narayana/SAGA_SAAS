/**
 * ONE definition of what "high risk" means, for the whole pipeline.
 *
 * Before this module there were three, and they disagreed:
 *   • analysisService   elevated anti-client content to a hardcoded 75
 *   • monitorService    read the tenant's configured threshold (default 70)
 *   • velocityAlertService used a hardcoded 80
 *
 * So the same post could be `high` on one screen and `medium` on another, and a
 * tenant that raised its own threshold to 80 still got 75-scored posts filed as
 * high by analysisService — the setting silently did nothing. Everything that
 * turns a score into a level, or forces a floor, goes through here.
 *
 * Tracker: M1.16 / R8.
 */

/**
 * Used when a tenant has no Settings document yet. These match monitorService's
 * historical defaults, so existing tenants see no change in behaviour.
 */
const DEFAULT_THRESHOLDS = { critical: 85, high: 70, medium: 40 };

/**
 * Read a tenant's thresholds, accepting both key spellings that exist in the
 * Settings model (`high_risk_threshold` and the older `risk_threshold_high`).
 *
 * @param {object} [settings] a Settings document, or anything with those keys
 * @returns {{critical:number, high:number, medium:number}}
 */
const resolveRiskThresholds = (settings = {}) => {
  const s = settings || {};
  const num = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const high = num(
    s.high_risk_threshold ?? s.risk_threshold_high,
    DEFAULT_THRESHOLDS.high
  );
  const medium = num(
    s.medium_risk_threshold ?? s.risk_threshold_medium,
    DEFAULT_THRESHOLDS.medium
  );
  const critical = num(
    s.critical_risk_threshold ?? s.risk_threshold_critical,
    DEFAULT_THRESHOLDS.critical
  );
  /**
   * Keep the ordering medium <= high <= critical, because a mis-ordered config
   * would make `scoreToLevel` return 'medium' for a score that should be 'high'.
   *
   * `high` is treated as the anchor and is never moved: it is the knob operators
   * actually set, and the one every other floor in the pipeline derives from.
   * Sorting the three instead would silently swap which number means "high" —
   * a tenant setting high=90 while critical sat at its default 85 would have
   * come back with high=85, quietly ignoring the value they just chose.
   */
  const m = Math.min(medium, high);
  const c = Math.max(critical, high);
  return { medium: m, high, critical: c };
};

/**
 * Map a numeric score to a level using the tenant's own thresholds.
 * A score of 0 is 'low', not 'none' — callers that need "unscored" check for null.
 */
const scoreToLevel = (score, thresholds = DEFAULT_THRESHOLDS) => {
  const n = Number(score) || 0;
  if (n >= thresholds.critical) return 'critical';
  if (n >= thresholds.high) return 'high';
  if (n >= thresholds.medium) return 'medium';
  return 'low';
};

/**
 * Stances that must never be escalated by a RELEVANCE signal.
 *
 * A keyword match, or a burst of engagement, means "this post concerns the
 * client" — not "this post is dangerous to the client". monitorService used to
 * replace the model's score with the matched keyword's weight outright, so a
 * supportive post that happened to mention a high-weight tracked term was filed
 * as `high` risk. That put praise in the escalation queue.
 */
const NON_ESCALATING_STANCES = new Set([
  'pro_client',
  'pro_client_indirect',
  'neutral',
  'unrelated',
]);

/**
 * True when a relevance-driven score bump is allowed to raise this post's level.
 *
 * Moderation risk is independent of stance: a death threat is `high` whoever it
 * targets, and that path sets the score directly rather than asking here. This
 * gate only governs bumps that come from relevance (keyword weight, velocity).
 */
const mayEscalateForRelevance = (stance) =>
  !NON_ESCALATING_STANCES.has(String(stance || '').trim().toLowerCase());

/**
 * Apply a relevance-driven score, honouring the stance gate above.
 *
 * @param {number} currentScore the score the analysis produced
 * @param {number} relevanceScore the candidate bump (keyword weight, velocity base)
 * @param {string} stance        the post's stance
 * @param {{high:number}} thresholds
 * @returns {{score:number, capped:boolean}} `capped` is true when the bump was
 *          held below the high floor because of the stance.
 */
const applyRelevanceScore = (currentScore, relevanceScore, stance, thresholds = DEFAULT_THRESHOLDS) => {
  const base = Number(currentScore) || 0;
  const bump = Number(relevanceScore) || 0;
  if (bump <= base) return { score: base, capped: false };

  if (mayEscalateForRelevance(stance)) return { score: bump, capped: false };

  // Supportive or unrelated: let relevance raise the score, but not across the
  // high floor. The post still surfaces as notable; it does not become a threat.
  const ceiling = Math.max(base, thresholds.high - 1);
  return { score: Math.min(bump, ceiling), capped: bump > ceiling };
};

module.exports = {
  DEFAULT_THRESHOLDS,
  resolveRiskThresholds,
  scoreToLevel,
  mayEscalateForRelevance,
  applyRelevanceScore,
  NON_ESCALATING_STANCES,
};
