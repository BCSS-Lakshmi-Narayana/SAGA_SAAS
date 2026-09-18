const UnifiedIngestionRun = require('../../models/UnifiedIngestionRun');

/**
 * Shared plumbing for pulling content out of the Unified API and into this
 * tenant's database.
 *
 * The four ingest modules differ entirely in what they fetch and how they
 * normalise it. What they share is this: open a run record, upsert a batch
 * keyed so a repeat pull updates rather than duplicates, close the run with
 * counts, and never let a partial failure look like a success.
 *
 * Every write here goes through a tenant-scoped model, so it lands in the
 * database belonging to the tenant in AsyncLocalStorage — entered by the
 * `protect` middleware before any of this runs.
 */

/**
 * Upsert a batch of already-normalised records.
 *
 * `keyFields` is the natural key that makes re-ingestion idempotent — the same
 * fields the model's unique index is built on. Anything missing a complete key
 * is counted as skipped rather than written under a partial one, which would
 * defeat the index and silently duplicate on the next run.
 *
 * `tenant_id` is stamped on every record even though per-tenant mode already
 * puts it in the tenant's own database. It is what keeps the data correct if
 * TENANT_DB_MODE is ever rolled back to shared, and it is how every other
 * model in this backend is written.
 */
async function upsertMany(Model, tenantId, records, keyFields) {
  const summary = { fetched: records.length, inserted: 0, updated: 0, skipped: 0 };
  if (!records.length) return summary;

  const operations = [];

  for (const record of records) {
    const filter = { tenant_id: tenantId };
    let incomplete = false;

    for (const field of keyFields) {
      const value = record[field];
      if (value === undefined || value === null || value === '') {
        incomplete = true;
        break;
      }
      filter[field] = value;
    }

    if (incomplete) {
      summary.skipped += 1;
      continue;
    }

    // `fetched_at` moves forward on every refresh; the moment this tenant first
    // saw the record is `createdAt`, which timestamps:true sets on insert and
    // never touches again.
    operations.push({
      updateOne: {
        filter,
        update: { $set: { ...record, tenant_id: tenantId } },
        upsert: true,
      },
    });
  }

  if (!operations.length) return summary;

  // ordered: false so one bad record does not abandon the rest of the batch.
  const result = await Model.bulkWrite(operations, { ordered: false });
  summary.inserted = result.upsertedCount || 0;
  summary.updated = result.matchedCount || 0;

  return summary;
}

/**
 * Run one ingestion, recording it.
 *
 * `fetch` receives { tenantId, user } and returns a summary — normally straight
 * from upsertMany, or several merged with mergeSummaries. A throw is recorded
 * on the run and re-thrown, so the caller still answers with a real error
 * rather than a success carrying zero counts.
 */
async function runIngestion({ req, service, operation, params, fetch }) {
  const tenantId = req.tenantId;
  const triggeredBy = req.user?.email || req.user?.id || 'unknown';
  const startedAt = Date.now();

  const run = await UnifiedIngestionRun.create({
    tenant_id: tenantId,
    service,
    operation,
    params,
    status: 'running',
    started_at: new Date(startedAt),
    triggered_by: triggeredBy,
  });

  try {
    const summary = await fetch({ tenantId, user: req.user });
    const durationMs = Date.now() - startedAt;

    await UnifiedIngestionRun.updateOne({ _id: run._id }, {
      $set: {
        status: 'completed',
        fetched: summary.fetched || 0,
        inserted: summary.inserted || 0,
        updated: summary.updated || 0,
        skipped: summary.skipped || 0,
        completed_at: new Date(),
        duration_ms: durationMs,
      },
    });

    return {
      run_id: String(run._id),
      service,
      operation,
      status: 'completed',
      duration_ms: durationMs,
      ...summary,
      ...(summary.notes ? { notes: summary.notes } : {}),
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    // Upstream failures carry a FastAPI `detail`; keep it rather than the
    // generic axios message, which says only that a 4xx happened.
    const detail = err.response?.data?.detail;
    const message = (typeof detail === 'string' ? detail : null) || err.message;

    await UnifiedIngestionRun.updateOne({ _id: run._id }, {
      $set: {
        status: 'failed',
        error: message,
        completed_at: new Date(),
        duration_ms: durationMs,
      },
    }).catch(() => { /* the original error matters more than this bookkeeping */ });

    throw err;
  }
}

/** Add up the summaries of several upsert batches into one. */
function mergeSummaries(...summaries) {
  return summaries.filter(Boolean).reduce((acc, s) => ({
    fetched: acc.fetched + (s.fetched || 0),
    inserted: acc.inserted + (s.inserted || 0),
    updated: acc.updated + (s.updated || 0),
    skipped: acc.skipped + (s.skipped || 0),
  }), { fetched: 0, inserted: 0, updated: 0, skipped: 0 });
}

/** The most recent run per service, for the "last fetched" line in each tool. */
async function lastRun(tenantId, service) {
  return UnifiedIngestionRun
    .findOne({ tenant_id: tenantId, service })
    .sort({ started_at: -1 })
    .lean();
}

/** Parse a date filter without turning an unparseable string into 1970. */
function asDate(value) {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

module.exports = { upsertMany, runIngestion, mergeSummaries, lastRun, asDate };
