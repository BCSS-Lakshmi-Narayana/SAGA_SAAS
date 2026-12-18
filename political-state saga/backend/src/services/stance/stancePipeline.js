/**
 * stancePipeline.js — Stages 3→5 assembled into the analysis payload.
 *
 * Takes the Stage 3 extractor's raw output plus the Stage 2 context, resolves the actors
 * against THIS TENANT's roster, computes the stance deterministically, fuses the confidence
 * signals, and returns the exact object that goes into `Grievance.analysis`.
 *
 * PURE: engine in, payload out. No DB, no LLM call, no clock except the one explicit
 * `analyzed_at` the caller may pass. That is what makes the two-tenant isolation test
 * possible — run the same text through two engines and compare.
 *
 * WHERE THIS SITS
 * ───────────────
 *   Stage 1  translate                      (existing: llmService)
 *   Stage 2  pre-scan / context             (existing: politicalContextService)
 *   Stage 3  LLM extraction                 (existing: politicalSentimentService)
 *   Stage 4  stance matrix                  stanceEngine.compute      ← deterministic
 *   Stage 5  confidence fusion              confidenceGate.fuse
 *   ─────── this file runs 3's output through 4 and 5 and shapes the result ───────
 *   write    Grievance.analysis (master) + Content.political (mirror)   mirror.js
 */

const { resolve, resolveOne } = require('./entityResolver');
const { compute, ruleConfidence } = require('./stanceEngine');
const { fuse, resolverConfidenceOf } = require('./confidenceGate');
const { resolveStance } = require('./labels');

const VALID_TONES = ['positive', 'negative', 'neutral'];

const cleanTone = (v) => {
  const t = String(v || '').toLowerCase().trim();
  if (t === 'moderate') return 'neutral'; // retired name (tracker D1b)
  return VALID_TONES.includes(t) ? t : null;
};

const EMOTIONS = ['anger', 'joy', 'fear', 'sadness', 'frustration', 'hope', 'pride', 'sarcasm', 'concern', 'neutral'];

/**
 * Which broad thing the post is aimed at, for rollups that need a category rather than a
 * named entity. Derived from the resolved target, never from the text.
 */
/**
 * CAMP IS NOT OFFICE.
 *
 * The clone's vocabulary was ruling_party | opposition, which worked only because its client
 * held power: 'ally' and 'ruling party' were the same set. For an out-of-power client they
 * are not, and collapsing an ally into 'other' puts every post about the client's OWN party
 * in the same bucket as the police - so a rollup grouped on this field shows the client no
 * coverage at all. Both live state tenants are out of power, so that is the normal case here,
 * not an edge case.
 *
 * 'ruling_party' is kept for a client that does govern, so the clone's reading survives.
 */
const sideCategory = (engine, side) => {
  if (side === 'ally') return engine.clientInPower ? 'ruling_party' : 'client_party';
  if (side === 'opposition') return 'opposition';
  return null;
};

const categoriseTarget = (engine, resolvedTarget, verdict) => {
  if (!resolvedTarget || !resolvedTarget.canonical) {
    return sideCategory(engine, verdict.scored_side) || 'unknown';
  }
  const key = engine.resolveEntityKey(resolvedTarget.key || resolvedTarget.canonical);
  const ent = key ? engine.entities[key] : null;
  if (!ent) return 'other';
  if (ent.type === 'institution') return 'other';
  if (key === 'state_government') return 'state_government';
  if (ent.alignment === 'ally') return sideCategory(engine, 'ally');
  if (ent.alignment === 'opposition') return 'opposition';
  return 'other';
};

/**
 * @param {object} engine                      per-tenant roster (tenantEngineContext)
 * @param {object} stage3                      the extractor's output
 * @param {Array}  stage3.candidate_actors     [{text, span}]
 * @param {string} stage3.sentiment_target     who the tone is aimed at
 * @param {string} stage3.target_tone          the tone aimed at that target
 * @param {string} stage3.generic_sentiment    the tone of the text as a whole
 * @param {string} stage3.emotion
 * @param {number} stage3.confidence           the extractor's own confidence
 * @param {Array}  stage3.candidate_subjects   beneficiary groups
 * @param {object} ctx                         politicalContextService snapshot
 * @param {object} [opts]
 * @param {Date}   [opts.analyzedAt]           injected, so the output is deterministic
 * @returns {object} the Grievance.analysis payload (stance fields only)
 */
const analyze = (engine, stage3 = {}, ctx = {}, opts = {}) => {
  if (!engine) {
    throw new Error('[stancePipeline] analyze() called without a tenant engine. '
      + 'Get one from tenantEngineContext.getEngine() inside a tenant context.');
  }

  const resolvedActors = resolve(engine, stage3.candidate_actors || [], ctx);
  const resolvedTarget = stage3.sentiment_target
    ? resolveOne(engine, stage3.sentiment_target, ctx)
    : null;

  const targetTone = cleanTone(stage3.target_tone);
  const genericSentiment = cleanTone(stage3.generic_sentiment) || 'neutral';

  /**
   * The matrix consumes the tone aimed AT THE TARGET. `generic_sentiment` is passed only
   * when no target tone was extracted — and even then the engine treats it as the tone of
   * the thing it scores, which is why the engine's own `raw_sentiment` argument exists to
   * carry the post's overall tone separately.
   *
   * THE ONE RULE lives here: these two are different values and the output keeps both.
   */
  const verdict = compute(engine, {
    resolvedActors,
    resolvedTarget,
    candidateSubjects: stage3.candidate_subjects || [],
    generic_sentiment: targetTone || 'neutral',
    raw_sentiment: genericSentiment,
    tone_explicit: !!targetTone,
    ctx,
  });

  /**
   * client_sentiment follows the STANCE, not the text.
   *
   * pro_client / pro_client_indirect  → good for the client → positive
   * anti_client / anti_client_indirect → bad for the client → negative
   *
   * This is the derivation that must never run the other way. "BJP looted the state" has
   * generic_sentiment=negative and client_sentiment=positive for an INC tenant.
   */
  const clientSentiment = (() => {
    if (verdict.stance === 'pro_client' || verdict.stance === 'pro_client_indirect') return 'positive';
    if (verdict.stance === 'anti_client' || verdict.stance === 'anti_client_indirect') return 'negative';
    return 'neutral';
  })();

  const resolverConfidence = resolverConfidenceOf(resolvedActors, resolvedTarget);
  const rule = ruleConfidence(verdict);
  const gate = fuse({
    llmConfidence: Number.isFinite(Number(stage3.confidence)) ? Number(stage3.confidence) : 0.7,
    resolverConfidence,
    ruleConfidence: rule,
    threshold: engine.reviewConfidenceFloor === null ? undefined : engine.reviewConfidenceFloor,
  });

  /**
   * The cross-camp prior and the author-is-target correction both DOWNGRADE rather than
   * assert. When either fired, the verdict is a deliberate "we are not sure", so it goes to
   * review regardless of what the arithmetic said.
   */
  const correctionFired = /cross-camp prior|author-is-target correction/.test(verdict.rationale || '');
  const needsReview = gate.needs_review || correctionFired;
  const reviewReason = (() => {
    if (correctionFired) return verdict.rationale;
    if (gate.needs_review) return `fused confidence ${gate.confidence.toFixed(2)} below floor ${gate.threshold}`;
    return '';
  })();

  /**
   * Relevance: is this post about this tenant's political universe at all?
   * `unrelated` is the engine saying no. An indirect verdict IS relevant — it is about the
   * opposition, which is part of the universe.
   */
  const relevant = verdict.stance !== 'unrelated';
  const targetParty = (() => {
    if (!resolvedTarget) return null;
    const key = engine.resolveEntityKey(resolvedTarget.key || resolvedTarget.canonical);
    const ent = key ? engine.entities[key] : null;
    return ent && ent.party ? ent.party : null;
  })();

  const label = resolveStance(verdict.stance, clientSentiment);

  return {
    /* ── the verdict ────────────────────────────────────────────────────── */
    stance: verdict.stance,
    beneficiary: verdict.beneficiary,
    attack_target: verdict.attack_target || '',
    stance_rationale: verdict.rationale || '',

    /* ── the two sentiments, kept separate (THE ONE RULE) ───────────────── */
    client_sentiment: clientSentiment,
    generic_sentiment: genericSentiment,
    target_tone: targetTone || 'neutral',

    /* ── who it is about ───────────────────────────────────────────────── */
    target_entity: verdict.scored_entity || (resolvedTarget ? resolvedTarget.canonical : ''),
    target_entity_canonical: verdict.scored_entity || '',
    target: categoriseTarget(engine, resolvedTarget, verdict),
    target_party: targetParty,
    mentioned_entities: (ctx.mentioned_entities || []).map((e) => ({
      key: e.key, canonical: e.canonical, alignment: e.alignment,
    })),

    /* ── quality ───────────────────────────────────────────────────────── */
    emotion: EMOTIONS.includes(String(stage3.emotion || '').toLowerCase())
      ? String(stage3.emotion).toLowerCase()
      : 'neutral',
    confidence: {
      score: gate.confidence,
      components: gate.components,
      threshold: gate.threshold,
    },
    validation_status: needsReview ? 'needs_review' : 'passed',
    needs_review: needsReview,
    review_reason: reviewReason,

    relevance_label: relevant ? 'relevant' : 'not_relevant',
    client_relevance: relevant ? gate.confidence : 0,
    relevance_score: relevant ? gate.confidence : 0,

    /* ── provenance ────────────────────────────────────────────────────── */
    political_mode: ctx.mode || null,
    roster_version: engine.rosterAsOf ? new Date(engine.rosterAsOf).toISOString() : null,
    analyzed_at: opts.analyzedAt || null,

    /* ── display, computed here so every consumer agrees (labels RULE 1) ── */
    _label: label.label,
    _tone: label.tone,
  };
};

module.exports = { analyze, cleanTone, categoriseTarget, EMOTIONS };
