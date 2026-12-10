/**
 * analysisState — the shared "did the pipeline finish scoring this?" fields.
 *
 * THE CONTRACT (complete-or-pending)
 * ──────────────────────────────────
 * A verdict is written ONLY from a complete analysis. A record whose analysis failed
 * or fell back — model timeout, Ollama busy, malformed reply — keeps no verdict at
 * all. It stays `pending`, config/displayGate.js hides it from the UI because it has
 * no stance, and services/analysisRetryService.js re-analyses it. After
 * MAX_ANALYSIS_ATTEMPTS it becomes `failed` and is left alone.
 *
 * These two halves only work together. Without the retry sweep, the display gate hides
 * an unscored record FOREVER; without the gate, a half-scored card appears blank and
 * then changes under the operator. Neither should ship without the other.
 *
 * WHY THE FIELDS LIVE IN ONE MODULE
 * ─────────────────────────────────
 * Three schemas carry them (Grievance, Content, NewsArticle) and one sweep queries
 * them generically. Copy-pasting the definitions would let the three drift — a
 * different default or a missing index on one model is invisible until the sweep
 * silently skips that collection. Defined once here, spread into each schema.
 *
 * `analysis_status` deliberately defaults to `undefined`, not `'pending'`: every
 * record already in the database predates this field, and defaulting to 'pending'
 * would declare the whole existing corpus unscored and queue all of it for
 * re-analysis on the shared GPU. Absent means "from before this existed" — the same
 * legacy-line principle the display gate uses.
 */

/** Terminal and non-terminal states. */
const STATUS = {
  PENDING: 'pending',
  COMPLETE: 'complete',
  FAILED: 'failed',
};

const STATUSES = Object.values(STATUS);

/** How many times a record is re-analysed before it is given up on. */
const MAX_ANALYSIS_ATTEMPTS = Math.max(1, Number(process.env.MAX_ANALYSIS_ATTEMPTS) || 6);

/**
 * Spread into a schema definition:
 *
 *   const mySchema = new mongoose.Schema({ ...myFields, ...analysisStateFields });
 */
const analysisStateFields = {
  analysis_status: { type: String, enum: STATUSES, default: undefined },
  analysis_attempts: { type: Number, default: 0 },
  analysis_error: { type: String, default: null },
  analysis_last_attempt_at: { type: Date, default: null },
  analysis_completed_at: { type: Date, default: null },
};

/**
 * Add the index the retry sweep reads.
 *
 * Sparse on purpose: only records that have actually been through the pipeline carry
 * a status, so indexing the absent majority would be dead weight. tenant_id leads
 * because the sweep is always scoped to one tenant.
 */
const addAnalysisStateIndexes = (schema) => {
  schema.index(
    { tenant_id: 1, analysis_status: 1, analysis_attempts: 1 },
    { sparse: true, name: 'analysis_retry_queue' },
  );
  return schema;
};

/**
 * The sweep's work queue, as a filter fragment.
 *
 * Reads as: records this pipeline has tried and not finished, that have not yet run
 * out of attempts. `$not: { $gte: max }` rather than `$lt: max` so a record whose
 * attempts field is missing still qualifies — `$lt` would exclude it and the record
 * would never be retried at all.
 */
const retryQueueFilter = (max = MAX_ANALYSIS_ATTEMPTS) => ({
  analysis_status: STATUS.PENDING,
  analysis_attempts: { $not: { $gte: max } },
});

module.exports = {
  STATUS,
  STATUSES,
  MAX_ANALYSIS_ATTEMPTS,
  analysisStateFields,
  addAnalysisStateIndexes,
  retryQueueFilter,
};
