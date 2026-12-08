/**
 * sentiment.js — the ONE place a stored stance becomes the word a user reads.
 *
 * MIRROR OF: backend `src/services/stance/labels.js`. The two MUST agree. A divergence
 * shows up as a PDF/export that contradicts the screen it was generated from, which is
 * exactly the class of bug the backend module's header documents.
 *
 * If you change a label or a tone here, change it there in the same commit.
 *
 * ═══ THE TWO RULES, BOTH WRITTEN AFTER REAL BUGS ═════════════════════════════════════
 *
 * RULE 1 — ONE READ ORDER, EVERYWHERE.
 *   Three components once derived one record's verdict three different ways, so a single
 *   alert could display three verdicts at once depending on which card you looked at.
 *   Every component must call this module. Do not re-derive a label in a component.
 *
 * RULE 2 — A MISSING VALUE IS NOT GOOD NEWS.
 *   Alerts that never ran the political pipeline (velocity spikes, new_post, captured
 *   stories) carry no stance at all. Falling through to a default painted them green
 *   "POSITIVE" — actively misleading, because an unanalysed post is the one you most
 *   need to look at. Unknown resolves to `neutral` and carries `inferred: true`, so the
 *   UI can mark it as not-yet-judged rather than as a verdict.
 * ═════════════════════════════════════════════════════════════════════════════════════
 *
 * THE ONE RULE (why `generic_sentiment` is absent from every read order below):
 *   `generic_sentiment` is the tone of the TEXT. `client_sentiment` is its effect on the
 *   CLIENT. "BJP looted the state" is generic-negative and, for a Congress tenant,
 *   client-positive. Reading one as the other is the bug this subsystem keeps having.
 */

/** The three tones the UI colours by. `unrelated` is a label, not a tone. */
export const SENTIMENTS = ['positive', 'neutral', 'negative'];

/**
 * Normalise anything that has ever been written into a sentiment field in either app.
 * 'moderate' is the retired name of 'neutral'; 'high'/'medium'/'low' leaked in from a
 * risk-level field being read as a sentiment.
 */
export const normalizeSentiment = (raw) => {
  const v = String(raw || '').toLowerCase().trim();
  if (v === 'negative' || v === 'high' || v === 'medium') return 'negative';
  if (v === 'positive' || v === 'low') return 'positive';
  if (v === 'neutral' || v === 'moderate') return 'neutral';
  return null;
};

/**
 * The canonical vocabulary. The older `pro_target` family is accepted read-only, because
 * rows written before the rename still carry it — dropping those would silently relabel
 * history as `neutral`.
 */
export const STANCE_LABELS = {
  // ── canonical ──
  pro_client: { label: 'supportive', tone: 'positive' },
  pro_client_indirect: { label: 'supportive', tone: 'positive' },
  anti_client: { label: 'opposing', tone: 'negative' },
  anti_client_indirect: { label: 'opposing', tone: 'negative' },
  neutral: { label: 'neutral', tone: 'neutral' },
  unrelated: { label: 'unrelated', tone: 'neutral' },

  // ── legacy vocabulary, read-only compatibility ──
  pro_target: { label: 'supportive', tone: 'positive' },
  pro_target_indirect: { label: 'supportive', tone: 'positive' },
  anti_target: { label: 'opposing', tone: 'negative' },
  anti_target_indirect: { label: 'opposing', tone: 'negative' },
};

/**
 * Bordered classes for the stance chip, keyed by tone. Same shape Karnataka puts on
 * `stance.cls`, so the chip reads identically in both apps.
 */
export const STANCE_CLASSES = {
  positive: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
  negative: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
  neutral: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

export const stanceClasses = (tone) => STANCE_CLASSES[tone] || STANCE_CLASSES.neutral;

/** True when the stance says the post helps the client only by hurting the opposition. */
export const isIndirect = (stance) => /_indirect$/.test(String(stance || ''));

/**
 * Resolve a stored stance to a label.
 *
 * @param {string} rawStance
 * @param {string} [fallbackSentiment] client_sentiment, used ONLY to describe a record
 *                                     with no stance — the result is marked `inferred`.
 * @returns {{label: string, tone: string, stance: string|null,
 *            inferred: boolean, indirect: boolean}}
 */
export const resolveStance = (rawStance, fallbackSentiment) => {
  const stance = String(rawStance || '').toLowerCase().trim();
  const known = STANCE_LABELS[stance];
  if (known) {
    // `cls` mirrors Karnataka's stance.cls so a consumer can render the chip without
    // also importing the class table.
    return {
      ...known, stance, inferred: false, indirect: isIndirect(stance),
      cls: STANCE_CLASSES[known.tone],
    };
  }

  // No stance stored. Describe it from the client sentiment if there is one, and SAY that
  // it is inferred — never present it as a verdict the pipeline reached.
  const tone = normalizeSentiment(fallbackSentiment);
  if (tone === 'positive') {
    return { label: 'supportive', tone, stance: null, inferred: true, indirect: false, cls: STANCE_CLASSES[tone] };
  }
  if (tone === 'negative') {
    return { label: 'opposing', tone, stance: null, inferred: true, indirect: false, cls: STANCE_CLASSES[tone] };
  }

  // RULE 2: unknown is neutral, never positive.
  return { label: 'neutral', tone: 'neutral', stance: null, inferred: true, indirect: false, cls: STANCE_CLASSES.neutral };
};

/**
 * THE read order for a Grievance. Fixed, and shared by every consumer (RULE 1).
 *
 * `analysis.stance` first; `client_sentiment` only as the inferred fallback.
 */
export const getGrievanceStance = (grievance) => {
  const a = (grievance && grievance.analysis) || {};
  return resolveStance(a.stance || a.political_stance, a.client_sentiment);
};

/** THE read order for a Content row (the Content.political mirror). */
export const getContentStance = (content) => {
  const p = (content && content.political) || {};
  return resolveStance(p.stance, p.client_sentiment);
};

/**
 * THE read order for an Alert. Alerts come from several producers, only some of which run
 * the political pipeline — this is the path RULE 2 exists for.
 */
export const getAlertStance = (alert) => {
  const a = (alert && alert.analysis) || {};
  return resolveStance(
    a.stance || alert?.political?.stance,
    a.client_sentiment || alert?.political?.client_sentiment,
  );
};

/* ════════════════════════════════════════════════════════════════════════════════════
 * RAW SENTIMENT — the tone of the TEXT.
 *
 * Ported from the Karnataka app's lib/sentiment.js, which is the reference for how
 * these labels read on screen. This half was missing here: we had stance readers only,
 * so a record with no stored stance had nothing to fall back to and every card showed
 * the same flat "neutral (not analysed)".
 *
 * `generic_sentiment` is checked BEFORE `sentiment`: it is the field the stance pipeline
 * writes for "tone of the text", while the flat `sentiment` is the older pre-stance
 * field. Reading the legacy one first would show a stale verdict on a re-scored record.
 *
 * RULE 2 APPLIES HERE TOO. The risk_level fallback maps medium/high/critical to negative
 * but deliberately does NOT map `low` to positive: low risk is shared by positive AND
 * neutral posts, so it cannot claim good news.
 * ════════════════════════════════════════════════════════════════════════════════════ */

/** Raw tone of an alert. The client-relative verdict is getAlertStance. */
export const getAlertSentiment = (alert, content) => {
  const raw = alert?.analysis?.generic_sentiment
    || alert?.political?.generic_sentiment
    || alert?.llm_analysis?.generic_sentiment
    || alert?.llm_analysis?.sentiment
    || alert?.analysis?.sentiment
    || alert?.political?.sentiment
    || content?.analysis?.generic_sentiment
    || content?.political?.generic_sentiment
    || content?.analysis?.sentiment
    || content?.political?.sentiment
    || '';

  const direct = normalizeSentiment(raw);
  if (direct) return direct;

  // Nothing tone-shaped stored. Risk follows tone, so a raised risk level implies a
  // negative post — but `low` cannot imply a positive one (RULE 2).
  const level = String(alert?.risk_level || '').toLowerCase();
  if (level === 'medium' || level === 'high' || level === 'critical') return 'negative';
  return 'neutral';
};

/** Raw tone of a mention/grievance. */
export const getGrievanceSentiment = (grievance) => {
  const a = (grievance && grievance.analysis) || {};
  const raw = a.generic_sentiment
    || a.sentiment
    || a.llm_analysis?.generic_sentiment
    || a.llm_analysis?.sentiment
    || '';
  return normalizeSentiment(raw) || 'neutral';
};

/**
 * Raw tone of a news article.
 *
 * Returns null rather than defaulting to 'neutral' when nothing is stored, so a card can
 * omit the badge entirely instead of asserting a tone it does not have — the Karnataka
 * news card does the same via its 'unknown' bucket.
 */
export const getNewsSentiment = (article) => {
  const a = (article && article.analysis) || {};
  return normalizeSentiment(a.generic_sentiment || a.sentiment);
};

/**
 * The rationale that actually produced the badge.
 *
 * Ported from Karnataka, where its docblock records why it exists: the generic
 * `reasoning` field is Pass A's output — a separate, earlier LLM call whose own
 * political read is NOT what the badge shows. Printing Pass A's text under Stage 5's
 * label is what made the explanation contradict the verdict above it.
 *
 * Read order, most authoritative first:
 *   1. `stance_rationale`     — the Stage 5 matrix's own reasoning. This is the only
 *                               field that explains the stance the badge displays, and
 *                               it is the one field present on Grievance, Content AND
 *                               Alert (see each model's schema).
 *   2. `political_reasoning`  — the model's political read (Grievance / Content only).
 *   3. nested llm_analysis copies, for older records.
 *
 * Returns '' when there is no political rationale, so a caller can fall back to its own
 * generic explanation rather than showing nothing. NewsArticle has no rationale field at
 * all, so articles always take that fallback.
 */
export const getReasoning = (record) => (
  record?.analysis?.stance_rationale
  || record?.political?.stance_rationale
  || record?.stance_rationale
  || record?.analysis?.political_reasoning
  || record?.political?.reasoning
  || record?.political_reasoning
  || record?.analysis?.llm_analysis?.political_reasoning
  || record?.llm_analysis?.political_reasoning
  || ''
);

/** True when the pipeline routed this record to a human rather than publishing it. */
export const needsReview = (record) => Boolean(
  record?.analysis?.needs_review
  || record?.political?.needs_review
  || record?.needs_review,
);

/**
 * THE read order for a NewsArticle.
 *
 * Same shape as a Grievance (`analysis.stance` + `analysis.client_sentiment`), but given
 * its own function on purpose: a reader looking at a news card should not have to know
 * that news happens to share Grievance's layout, and if the two ever diverge this is the
 * one line that changes.
 *
 * Note the stored default for news `stance` is `''`, not null — resolveStance treats both
 * as "no stance", so an un-analysed article is marked `inferred` rather than shown as a
 * confident neutral (RULE 2).
 */
export const getNewsStance = (article) => {
  const a = (article && article.analysis) || {};
  return resolveStance(a.stance, a.client_sentiment);
};

/** Counts by label, for rollups. Unanalysed records land in `neutral`, never `positive`. */
export const tallyByLabel = (records = [], reader = getGrievanceStance) => {
  const out = { supportive: 0, opposing: 0, neutral: 0, unrelated: 0, inferred: 0 };
  for (const r of records) {
    const { label, inferred } = reader(r);
    if (out[label] === undefined) out[label] = 0;
    out[label] += 1;
    if (inferred) out.inferred += 1;
  }
  return out;
};

/* ════════════════════════════════════════════════════════════════════════════════════
 * Display helpers. Frontend-only — the backend has no use for Tailwind classes, which is
 * the one legitimate reason this file is not a byte-for-byte copy of labels.js.
 * ════════════════════════════════════════════════════════════════════════════════════ */

/** Tailwind classes per tone. Keyed by TONE, not by stance, so the two cannot drift. */
export const TONE_CLASSES = {
  positive: {
    text: 'text-emerald-600 dark:text-emerald-400',
    bg: 'bg-emerald-50 dark:bg-emerald-950/40',
    border: 'border-emerald-200 dark:border-emerald-900',
    badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300',
  },
  negative: {
    text: 'text-rose-600 dark:text-rose-400',
    bg: 'bg-rose-50 dark:bg-rose-950/40',
    border: 'border-rose-200 dark:border-rose-900',
    badge: 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-300',
  },
  neutral: {
    text: 'text-slate-600 dark:text-slate-400',
    bg: 'bg-slate-50 dark:bg-slate-900/40',
    border: 'border-slate-200 dark:border-slate-800',
    badge: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
};

export const toneClasses = (tone) => TONE_CLASSES[tone] || TONE_CLASSES.neutral;


/** Solid badge for the RAW sentiment. Neutral carries no risk, so grey - not amber. */
export const sentimentBadgeClass = (sentiment) => {
  switch (sentiment) {
    case 'negative': return 'bg-red-600 text-white';
    case 'positive': return 'bg-emerald-500 text-white';
    default: return 'bg-slate-500 text-white';
  }
};

/** The card's left accent bar - coloured by TONE, not by risk level. */
export const sentimentBorderClass = (sentiment) => {
  switch (sentiment) {
    case 'negative': return 'bg-red-500';
    case 'positive': return 'bg-emerald-500';
    default: return 'bg-slate-400';
  }
};

/** Capitalised tone label, as the mention and news cards render it. */
export const SENTIMENT_LABELS = { positive: 'Positive', negative: 'Negative', neutral: 'Neutral' };
export const sentimentLabel = (sentiment) => SENTIMENT_LABELS[sentiment] || 'Neutral';

/** Human-facing text for the stance badge, including the inferred caveat (RULE 2). */
export const stanceBadgeText = (resolved) => {
  if (!resolved) return 'not analysed';
  if (resolved.inferred) return `${resolved.label} (not analysed)`;
  if (resolved.indirect) return `${resolved.label} (indirect)`;
  return resolved.label;
};

/**
 * Where a verdict came from, for the provenance chip.
 * Mirrors `analysis.stance_source` — see utils/politicalBlock.js on the backend.
 */
export const STANCE_SOURCE_TEXT = {
  roster_matrix: 'roster matrix',
  llm_matrix_advisory: 'model (matrix advisory)',
  llm: 'model only',
};

export const stanceSourceText = (src) => STANCE_SOURCE_TEXT[src] || 'unknown';

export default {
  SENTIMENTS,
  STANCE_LABELS,
  TONE_CLASSES,
  normalizeSentiment,
  resolveStance,
  isIndirect,
  getGrievanceStance,
  getContentStance,
  getAlertStance,
  getNewsStance,
  getAlertSentiment,
  getGrievanceSentiment,
  getNewsSentiment,
  needsReview,
  getReasoning,
  stanceClasses,
  sentimentBadgeClass,
  sentimentBorderClass,
  sentimentLabel,
  tallyByLabel,
  toneClasses,
  stanceBadgeText,
  stanceSourceText,
};
