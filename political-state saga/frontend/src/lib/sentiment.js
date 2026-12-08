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
    return { ...known, stance, inferred: false, indirect: isIndirect(stance) };
  }

  // No stance stored. Describe it from the client sentiment if there is one, and SAY that
  // it is inferred — never present it as a verdict the pipeline reached.
  const tone = normalizeSentiment(fallbackSentiment);
  if (tone === 'positive') {
    return { label: 'supportive', tone, stance: null, inferred: true, indirect: false };
  }
  if (tone === 'negative') {
    return { label: 'opposing', tone, stance: null, inferred: true, indirect: false };
  }

  // RULE 2: unknown is neutral, never positive.
  return { label: 'neutral', tone: 'neutral', stance: null, inferred: true, indirect: false };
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
  tallyByLabel,
  toneClasses,
  stanceBadgeText,
  stanceSourceText,
};
