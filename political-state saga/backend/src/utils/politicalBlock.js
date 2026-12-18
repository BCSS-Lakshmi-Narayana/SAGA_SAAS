/**
 * Builds the `political` sub-document that Content stores, from an analyzeContent()
 * result.
 *
 * Shared deliberately: the live monitoring path (monitorService) and the backfill
 * script (scripts/backfill-content-political.js) MUST write the identical shape, or
 * the campaign engine's aggregation sees two different vocabularies depending on
 * whether a post was classified when it arrived or months later. Anything that needs
 * to change about the stored shape changes here, once.
 */

/**
 * Bump when the meaning of a stored field changes — a new stance value, a different
 * prompt that shifts how `beneficiary` is decided, etc. The backfill can then target
 * `political.classifier_version < CLASSIFIER_VERSION` and re-read only stale records
 * instead of the whole collection.
 */
// v2 adds the Stage 5 stance block (target_tone, needs_review, stance_source, ...).
// Records at v1 carry a stance but no provenance, so the backfill can target
// `political.classifier_version < 2` and fill them in without a full re-read.
// v3 = client-context fixes of 18 Dec 2026; `--restale` re-reads v2 posts.
const CLASSIFIER_VERSION = 3;

const STANCES = new Set([
  'pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect', 'neutral', 'unrelated',
]);
const SENTIMENTS = new Set(['positive', 'negative', 'neutral']);
const BENEFICIARIES = new Set(['client', 'opposition', 'none']);
const TARGETS = new Set([
  'client', 'client_party', 'ruling_party', 'opposition', 'institution', 'other',
]);
const VALIDATION_STATUSES = new Set(['passed', 'needs_review']);
const RELEVANCE_LABELS = new Set(['relevant', 'not_relevant', 'uncertain']);
const STANCE_SOURCES = new Set(['roster_matrix', 'llm_matrix_advisory', 'llm']);

// An enum value the schema does not accept fails the whole write, taking the risk
// scores down with it. The LLM occasionally returns a near-miss ("anti-client",
// "Opposition"), so normalise, then drop anything still unrecognised rather than
// letting one bad token discard the entire analysis.
const enumOr = (allowed, v) => {
  const s = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return allowed.has(s) ? s : undefined;
};

const text = (v, max = 500) => {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, max) : undefined;
};

const unit = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
};

/**
 * @param {object} analysisData result of analyzeContent()
 * @param {Date}   [now]        classification timestamp (injectable for tests)
 * @returns {object} the `political` sub-document
 */
const buildPoliticalBlock = (analysisData = {}, now = new Date()) => ({
  // The two routing keys the campaign engine groups on.
  stance: enumOr(STANCES, analysisData.stance),
  beneficiary: enumOr(BENEFICIARIES, analysisData.beneficiary),

  client_sentiment: enumOr(SENTIMENTS, analysisData.client_sentiment),
  generic_sentiment: enumOr(SENTIMENTS, analysisData.generic_sentiment),

  // Evidence shown to the admin reviewing a suggested campaign.
  target_entity: text(analysisData.target_entity, 200),
  target_entity_canonical: text(analysisData.target_entity_canonical, 200),
  attack_target: text(analysisData.attack_target, 200),
  narrative_direction: text(analysisData.narrative_direction, 200),
  political_alignment: text(analysisData.political_alignment, 100),
  language_detected: text(analysisData.language_detected, 100),
  reasoning: text(analysisData.political_reasoning, 2000),

  client_relevance: unit(analysisData.client_relevance),
  relevance_score: unit(analysisData.relevance_score),

  provider: text(analysisData.political_provider, 40),

  /* ── Stage 5: the deterministic stance pipeline ─────────────────────────────
   * analyzeContent() has always returned these. They were missing here, so the
   * Content/Alert path stored a stance with no provenance and no review flag -
   * a `neutral` from an empty roster looked identical to one the matrix reasoned
   * to, and the confidence gate's verdict was discarded on every post.
   *
   * `target_tone` is left undefined, never coerced to 'neutral': the matrix must
   * distinguish "neutral tone" from "no tone extracted".
   */
  target: enumOr(TARGETS, analysisData.target),
  target_party: text(analysisData.target_party, 120),
  target_tone: enumOr(SENTIMENTS, analysisData.target_tone),
  emotion: text(analysisData.emotion, 60),
  validation_status: enumOr(VALIDATION_STATUSES, analysisData.validation_status) || 'passed',
  needs_review: !!analysisData.needs_review,
  review_reason: text(analysisData.review_reason, 500),
  relevance_label: enumOr(RELEVANCE_LABELS, analysisData.relevance_label) || 'uncertain',
  stance_rationale: text(analysisData.stance_rationale, 500),
  roster_version: text(analysisData.roster_version, 120),
  stance_source: enumOr(STANCE_SOURCES, analysisData.stance_source),
  /* ─────────────────────────────────────────────────────────────────────────── */

  classified_at: now,
  classifier_version: CLASSIFIER_VERSION,
});

/**
 * True when a verdict is worth storing at all.
 *
 * A run that produced no stance told us nothing — writing `classified_at` for it
 * would mark the post done and permanently exclude it from the backfill, so these
 * are left untouched to be retried on the next pass.
 */
const isUsableVerdict = (analysisData) =>
  !!analysisData && !!enumOr(STANCES, analysisData.stance);

module.exports = { buildPoliticalBlock, isUsableVerdict, CLASSIFIER_VERSION };
