/**
 * confidenceGate.js — Stage 5 of the target-aware sentiment pipeline.
 *
 * Fuses three independent confidence signals into one score and a `needs_review` flag:
 *
 *   • llmConfidence      — how sure the Stage 3 extractor was
 *   • resolverConfidence — how cleanly the extracted actors/target resolved to roster
 *                          entities (an ambiguous surname scores low)
 *   • ruleConfidence     — whether the Stage 4 stance engine reached its verdict via a
 *                          specific rule or a fallback (stanceEngine.ruleConfidence)
 *
 * Deliberately conservative, but know the actual arithmetic before relying on it: the mean
 * is weighted 0.5 / 0.3 / 0.2, so ONE weak component does not by itself force review. An
 * unresolvable entity (resolver 0.25) alongside a confident LLM (0.9) and a specific rule
 * (0.9) still scores 0.705 and publishes. What the gate reliably catches is the realistic
 * shape of a bad verdict — an unresolved entity reached through a FALLBACK route, where the
 * rule signal is low too (0.7/0.25/0.4 = 0.505 → review).
 *
 * The weights are pinned by the regression suite. Do not retune them to make one case
 * behave; add a signal instead.
 *
 * PORTED FROM: clone src/services/confidenceGate.js — pure arithmetic, no roster, so it is
 * tenant-agnostic as written. The only addition is the optional per-tenant review floor:
 * a tenant that wants more or less human review sets it on its own config instead of
 * changing a process-wide env var for everybody.
 */

const clamp = (n) => Math.max(0, Math.min(1, Number(n) || 0));

/** Default floor below which a verdict is routed to a human instead of published. */
const REVIEW_THRESHOLD = Number(process.env.ANALYSIS_REVIEW_CONFIDENCE_FLOOR || 0.6);

const WEIGHTS = { llm: 0.5, resolver: 0.3, rule: 0.2 };

/**
 * @param {object} signals
 * @param {number} [signals.llmConfidence=0.7]
 * @param {number} [signals.resolverConfidence=0.6]
 * @param {number} [signals.ruleConfidence=0.7]
 * @param {number} [signals.threshold]  per-tenant override of REVIEW_THRESHOLD
 * @returns {{confidence:number, needs_review:boolean, threshold:number, components:object}}
 */
const fuse = ({
  llmConfidence = 0.7,
  resolverConfidence = 0.6,
  ruleConfidence = 0.7,
  threshold,
} = {}) => {
  const components = {
    llm: clamp(llmConfidence),
    resolver: clamp(resolverConfidence),
    rule: clamp(ruleConfidence),
  };
  const score = clamp(
    WEIGHTS.llm * components.llm
    + WEIGHTS.resolver * components.resolver
    + WEIGHTS.rule * components.rule,
  );
  const floor = Number.isFinite(Number(threshold)) ? clamp(threshold) : REVIEW_THRESHOLD;
  return { confidence: score, needs_review: score < floor, threshold: floor, components };
};

/**
 * Mean resolution confidence across the resolved actors plus the target. Unresolved
 * candidates carry 0.25 from the resolver, which is what drags an ambiguous post into
 * review — that is the intent, not a bug to round away.
 */
const resolverConfidenceOf = (resolvedActors = [], resolvedTarget = null) => {
  const all = [...(resolvedActors || []), ...(resolvedTarget ? [resolvedTarget] : [])]
    .filter(Boolean)
    .map((r) => clamp(r.confidence));
  if (!all.length) return 0.25;
  return all.reduce((a, b) => a + b, 0) / all.length;
};

module.exports = { fuse, resolverConfidenceOf, REVIEW_THRESHOLD, WEIGHTS };
