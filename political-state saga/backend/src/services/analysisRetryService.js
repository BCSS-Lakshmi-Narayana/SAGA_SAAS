/**
 * analysisRetryService — the retry half of the complete-or-pending pipeline.
 *
 * A record whose analysis did not complete keeps NO verdict. It is marked `pending`,
 * config/displayGate.js hides it (it has no stance to show), and this sweep
 * re-analyses it. After MAX_ANALYSIS_ATTEMPTS it becomes `failed` and is left alone.
 *
 * WHY THIS HAS TO EXIST AT ALL
 * ────────────────────────────
 * Before it, both failure paths in grievanceService.analyzeGrievanceContent — a null
 * result and a thrown error — did nothing but log. The record kept no verdict and
 * nothing ever looked at it again, so a model timeout meant a post was silently
 * dropped from every screen that reads a stance. With the display gate now in place
 * such a record would be hidden FOREVER, which is why the gate and this sweep are one
 * feature and not two.
 *
 * TENANCY
 * ───────
 * Every read and write here goes through a tenant model, so the sweep must run inside
 * a tenant context. `sweepAllTenants()` does that via forEachTenant; one tenant's
 * failure never stops the others. The `running` guard is process-wide on purpose: the
 * work is LLM calls on a GPU shared with the police saga, so two overlapping sweeps
 * would compete for it rather than go faster.
 *
 * ENV
 *   MAX_ANALYSIS_ATTEMPTS        attempts before a record is given up on (default 6)
 *   ANALYSIS_RETRY_INTERVAL_MS   sweep interval (default 5 min)
 *   ANALYSIS_RETRY_BATCH         records per tenant per tick (default 25)
 *   ANALYSIS_RETRY_CONCURRENCY   records in flight per tenant (default = Ollama slots)
 *   ANALYSIS_RETRY_ENABLED       'false' turns the sweep off (default on)
 */
const {
  STATUS,
  MAX_ANALYSIS_ATTEMPTS,
  retryQueueFilter,
} = require('../models/analysisState');
const { withTenantId } = require('../utils/tenantFilter');
const { getTenantId, forEachTenant } = require('../config/tenantContext');
const ollamaQueue = require('./pipeline/ollamaQueue');

const ENABLED = String(process.env.ANALYSIS_RETRY_ENABLED || 'true').toLowerCase() !== 'false';
const BATCH = Math.max(1, Number(process.env.ANALYSIS_RETRY_BATCH) || 25);
// A record attempted (or saved as pending) within this window is left to its first pass.
const RETRY_GRACE_MS = Math.max(0, Number(process.env.ANALYSIS_RETRY_GRACE_MS) || 10 * 60 * 1000);
// Enough to keep every Ollama slot busy; the queue itself caps the GPU load.
const CONCURRENCY = Math.max(1, Number(process.env.ANALYSIS_RETRY_CONCURRENCY) || ollamaQueue.MAX);

/** Keep an error readable in a log line without storing an essay. */
const trim = (reason) => String(reason === undefined || reason === null ? 'incomplete' : reason).slice(0, 300);

/**
 * Record that an analysis did not complete.
 *
 * Increments the attempt count, keeps the reason, and promotes the record to `failed`
 * once it has used up its attempts. Never throws: a bookkeeping failure must not take
 * down the ingest path that called it.
 *
 * @param {object} Model  a tenant model (Grievance, Content, NewsArticle)
 * @param {object} filter identifies the one record, e.g. { id }
 */
const markAnalysisPending = async (Model, filter, reason) => {
  try {
    const doc = await Model.findOneAndUpdate(
      filter,
      {
        $inc: { analysis_attempts: 1 },
        $set: {
          analysis_status: STATUS.PENDING,
          analysis_error: trim(reason),
          analysis_last_attempt_at: new Date(),
        },
      },
      { new: true, projection: { analysis_attempts: 1, id: 1 } },
    );
    if (!doc) return null;

    if ((doc.analysis_attempts || 0) >= MAX_ANALYSIS_ATTEMPTS) {
      await Model.updateOne(filter, { $set: { analysis_status: STATUS.FAILED } });
      console.warn(`[AnalysisRetry] ${Model.__modelName || 'record'} ${doc.id || ''} GIVEN UP after ${doc.analysis_attempts} attempts: ${trim(reason)}`);
      return STATUS.FAILED;
    }

    console.warn(`[AnalysisRetry] ${Model.__modelName || 'record'} ${doc.id || ''} pending (${trim(reason)}) — attempt ${doc.analysis_attempts}/${MAX_ANALYSIS_ATTEMPTS}`);
    return STATUS.PENDING;
  } catch (err) {
    console.error(`[AnalysisRetry] could not mark pending: ${err.message}`);
    return null;
  }
};

/**
 * Record that an analysis completed.
 *
 * Clears the error and stamps the completion time. The attempt count is deliberately
 * NOT reset: it is the record's history, and a post that needed five tries is worth
 * being able to find later.
 */
const markAnalysisComplete = async (Model, filter) => {
  try {
    await Model.updateOne(filter, {
      $set: {
        analysis_status: STATUS.COMPLETE,
        analysis_error: null,
        analysis_completed_at: new Date(),
      },
    });
    return STATUS.COMPLETE;
  } catch (err) {
    console.error(`[AnalysisRetry] could not mark complete: ${err.message}`);
    return null;
  }
};

/**
 * One tenant's worth of retries for one model.
 *
 * `reanalyse` is injected rather than imported so this service does not depend on the
 * analysis services (which already depend on it — importing both ways would be a
 * cycle). It returns truthy when the record was scored.
 */
const retryModel = async (Model, reanalyse, { limit = BATCH } = {}) => {
  const out = { picked: 0, completed: 0, failed: 0 };
  if (!ENABLED) return out;

  let candidates;
  try {
    candidates = await Model.find({
      ...withTenantId(getTenantId()),
      ...retryQueueFilter(),
      // Not one attempted in the last RETRY_GRACE_MS: a post saved as pending is being
      // analysed by its monitor right now, and taking it here too would analyse it
      // twice and raise its alert twice. Null (never attempted) still qualifies.
      analysis_last_attempt_at: { $not: { $gt: new Date(Date.now() - RETRY_GRACE_MS) } },
    })
      // Oldest attempt first, so a record cannot be starved by newer arrivals.
      .sort({ analysis_last_attempt_at: 1 })
      .limit(limit)
      // Content keeps its text in `text`, Grievance in `content.text`.
      .select({ id: 1, text: 1, 'content.text': 1, platform: 1 })
      .lean();
  } catch (err) {
    console.error(`[AnalysisRetry] could not read the queue: ${err.message}`);
    return out;
  }

  out.picked = candidates.length;

  const one = async (record) => {
    try {
      const ok = await reanalyse(record);
      if (ok === false) out.failed += 1;
      else out.completed += 1;
    } catch (err) {
      out.failed += 1;
      await markAnalysisPending(Model, { id: record.id }, err.message);
    }
  };

  // A small worker pool: sequential calls left all but one Ollama slot idle.
  let next = 0;
  const worker = async () => { while (next < candidates.length) await one(candidates[next++]); };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker));

  return out;
};

/** Process-wide, because the work is LLM calls on a shared GPU. */
let running = false;

/**
 * Sweep every tenant once.
 *
 * `handlers` maps a label to `{ model, reanalyse }`, injected by the caller (index.js)
 * so this file stays free of analysis-service imports.
 */
const sweepAllTenants = async (tenants, handlers, { limit = BATCH } = {}) => {
  if (!ENABLED) return { skipped: 'disabled' };
  if (running) return { skipped: 'already_running' };
  running = true;

  const totals = {};
  try {
    // Tenants run side by side; ollamaQueue round-robins their calls so none starves.
    await Promise.all(tenants.map((tenant) => forEachTenant([tenant], async () => {
      for (const [label, handler] of Object.entries(handlers)) {
        if (!handler || typeof handler.reanalyse !== 'function') continue;
        const res = await retryModel(handler.model, handler.reanalyse, { limit });
        const acc = totals[label] || (totals[label] = { picked: 0, completed: 0, failed: 0, more: false });
        acc.picked += res.picked;
        acc.completed += res.completed;
        acc.failed += res.failed;
        // A full batch that made progress means more is waiting: run again soon.
        if (res.picked >= limit && res.completed > 0) acc.more = true;
      }
    })));
  } finally {
    running = false;
  }

  return totals;
};

module.exports = {
  markAnalysisPending,
  markAnalysisComplete,
  retryModel,
  sweepAllTenants,
  _config: { ENABLED, BATCH, CONCURRENCY, MAX_ANALYSIS_ATTEMPTS },
};
