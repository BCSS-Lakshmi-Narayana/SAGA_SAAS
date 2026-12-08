/**
 * qualityGate — the cross-check between the model's first read and the
 * deterministic stance matrix, and the blocking `needs_review` decision.
 *
 * confidenceGate.js answers "how sure is the matrix?". This answers a different
 * question: "do the two independent reads of this post AGREE?". Both feed
 * `needs_review`, and they catch different failures — a confident matrix verdict
 * that flatly contradicts the model is exactly the case a human should see.
 *
 * ── WHAT A DISAGREEMENT MEANS ───────────────────────────────────────────────
 * The subtle part is that a mismatch is only sometimes a problem, and it
 * depends on whether the model's first pass had identified a side:
 *
 *   • target_party OUR_GROUP / OPPOSITION → Pass A applied its own
 *     CLIENT-RELATIVE reading, so two independent client-relative verdicts now
 *     contradict each other. One of them is wrong about whether this post helps
 *     or hurts the client. That is a real red flag → block.
 *
 *   • target_party NEUTRAL / absent → Pass A fell through to raw tone, so we
 *     are comparing the tone of the text against a client-relative verdict.
 *     These are SUPPOSED to differ: an attack on the opposition is negative in
 *     tone and positive for the client. → audit warning, never blocking.
 *
 * A missing `target_party` is deliberately treated as the non-blocking case.
 * Over-flagging is not a safe default here: every downstream pool that excludes
 * `needs_review` records shrinks, so a gate that cries wolf quietly removes
 * posts from the dashboards it was supposed to protect.
 */

const { normalizeSentiment } = require('./labels');

const ANALYSIS_REVIEW_CONFIDENCE_FLOOR = Number(
  process.env.ANALYSIS_REVIEW_CONFIDENCE_FLOOR || 0.6,
);

/**
 * Stances that are ABOUT THE CLIENT CAMP directly, in both vocabularies.
 *
 * The legacy `*_target` family is included on purpose: a record written before
 * the D1 rename, or a cached verdict from that era, must still be recognised as
 * a direct-stance post. Dropping it would silently downgrade those to the
 * non-blocking branch.
 */
const DIRECT_STANCES = new Set(['pro_client', 'anti_client', 'pro_target', 'anti_target']);

const clamp01 = (n, fallback = 0) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(1, v));
};

/**
 * @param {object}  args
 * @param {object}  args.llmResult       Pass A output (category, sentiment, confidence…)
 * @param {object}  args.political       the political/stance block
 * @param {string}  args.finalSentiment  the client-relative verdict being saved
 * @param {number} [args.reviewFloor]    tenant override for the confidence floor
 */
const buildQualityGate = ({ llmResult, political, finalSentiment, reviewFloor } = {}) => {
  const llmSentiment = normalizeSentiment(llmResult?.sentiment);
  const targetSentiment = normalizeSentiment(finalSentiment);

  const passAWasClientRelative = ['OUR_GROUP', 'OPPOSITION'].includes(
    String(llmResult?.target_party || '').toUpperCase(),
  );

  const stance = String(political?.stance || '').trim().toLowerCase();

  // A post the model placed inside the campaign taxonomy is a confidently
  // topiced post, whatever the stance stage made of its politics.
  const topicFallback = llmResult?.campaign_topic || llmResult?.topic
    ? 0.7
    : (stance === 'unrelated' ? 0.7 : 0.45);

  const confidence = {
    relevance: clamp01(
      political?.confidence?.relevance,
      political?.client_relevance === 'uncertain' ? 0.45 : 0.7,
    ),
    sentiment: clamp01(
      political?.confidence?.sentiment,
      clamp01(llmResult?.confidence?.sentiment, 0.65),
    ),
    stance: clamp01(political?.confidence?.stance, 0.65),
    topic: clamp01(llmResult?.confidence?.topic, topicFallback),
    emotion: clamp01(political?.confidence?.emotion, 0.6),
    classification: clamp01(llmResult?.confidence?.classification, 0.65),
  };
  confidence.overall = Math.min(
    confidence.sentiment,
    confidence.relevance,
    confidence.stance,
    confidence.topic,
    confidence.emotion,
    confidence.classification,
  );

  const sentimentDisagreement = llmSentiment !== targetSentiment;
  const reasons = [];
  const warnings = [];

  const floor = Number.isFinite(Number(reviewFloor))
    ? Number(reviewFloor)
    : ANALYSIS_REVIEW_CONFIDENCE_FLOOR;

  // A post that is plainly not about this tenant's politics (a festival
  // greeting, a sports result) scores low confidence only because it names no
  // rostered politician. Sending those to human review buries the posts that
  // matter, so the confidence reasons apply to political posts only.
  const clearlyNotPolitical = stance === 'unrelated' && political?.client_relevance === 'not_relevant';
  if (!clearlyNotPolitical) {
    // Review is about the VERDICT, so only the dimensions that decide it count.
    // Topic, emotion and the Pass A category stay in `overall` for display but
    // must not send a confidently-scored post to review on their own.
    const verdictConfidence = Math.min(confidence.sentiment, confidence.relevance, confidence.stance);
    if (verdictConfidence < floor) reasons.push('low_confidence');
    if (political?.client_relevance === 'uncertain') reasons.push('uncertain_client_relevance');
    if (political?.needs_review) reasons.push('stage3_low_confidence');
  }

  // Pass A's sentiment is a rough first read; the deterministic matrix is
  // authoritative. Pass A most often reports the RAW tone on posts about the
  // opposition ("they looted the state" = negative) where the matrix correctly
  // says positive for the client, so a mismatch there is expected rather than a
  // conflict. Only opposite verdicts on a post directly about the client camp
  // go to a human.
  const directStance = DIRECT_STANCES.has(stance);
  const oppositeVerdicts = (llmSentiment === 'positive' && targetSentiment === 'negative')
    || (llmSentiment === 'negative' && targetSentiment === 'positive');

  // "Pass A found nothing" (neutral) is NOT the same as "Pass A agrees" on a
  // direct-stance post: a strict positive/negative test alone would wave a
  // neutral-vs-confident mismatch through as a non-blocking warning.
  const passAFoundNothing = llmSentiment === 'neutral' && targetSentiment !== 'neutral';

  if (sentimentDisagreement) {
    if (directStance && ((passAWasClientRelative && oppositeVerdicts) || passAFoundNothing)) {
      reasons.push('client_sentiment_conflict');
    } else {
      warnings.push('sentiment_disagreement');
    }
  }

  if (political?.provider === 'fallback') reasons.push('llm_fallback');

  return {
    confidence,
    validation: {
      status: reasons.length ? 'needs_review' : 'passed',
      method: 'stage4_deterministic_stance',
      sentiment: {
        pass_a: llmSentiment,
        target_aware: targetSentiment,
        generic: normalizeSentiment(political?.generic_sentiment),
        // NOT normalized to 'neutral': the matrix must be able to tell "the tone
        // toward this actor is neutral" from "no tone was extracted".
        target_tone: political?.target_tone == null
          ? null
          : normalizeSentiment(political.target_tone),
        agrees: !sentimentDisagreement,
      },
      client_relevance: political?.client_relevance || 'uncertain',
      target: political?.target || 'unknown',
      reasons,
      warnings,
    },
    needs_review: reasons.length > 0,
  };
};

module.exports = {
  buildQualityGate,
  DIRECT_STANCES,
  ANALYSIS_REVIEW_CONFIDENCE_FLOOR,
};
