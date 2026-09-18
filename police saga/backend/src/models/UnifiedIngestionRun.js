const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * One record per ingestion from the Unified API into this tenant's database.
 *
 * Ingestion is user-triggered and hits rate-limited, quota-metered upstreams
 * (Telegram's daily search quota, Reddit's ~1 request/minute RSS budget), so
 * "who pulled what, when, and how much came back" has to be answerable after
 * the fact. It is also what lets the tool show "last fetched 10 minutes ago,
 * 43 new" instead of leaving the analyst guessing whether the data is stale.
 */
const unifiedIngestionRunSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true,
  },

  service: {
    type: String,
    required: true,
    enum: ['bluweb', 'osint', 'reddit', 'telegram'],
    index: true,
  },

  // Which ingestion was run, e.g. 'crawl', 'documents', 'subreddit_posts',
  // 'source_messages'. Named by the ingest module that owns it.
  operation: { type: String, required: true },

  // What it was asked to fetch. Echoed back so a run can be repeated, and so a
  // surprising result can be explained by what was actually requested.
  params: mongoose.Schema.Types.Mixed,

  status: {
    type: String,
    enum: ['running', 'completed', 'failed'],
    default: 'running',
    index: true,
  },

  // fetched  — records the upstream returned
  // inserted — new records written here
  // updated  — records that already existed and were refreshed
  // skipped  — returned but not storable (missing an id, wrong shape)
  fetched: { type: Number, default: 0 },
  inserted: { type: Number, default: 0 },
  updated: { type: Number, default: 0 },
  skipped: { type: Number, default: 0 },

  error: String,

  started_at: { type: Date, default: Date.now },
  completed_at: Date,
  duration_ms: Number,

  triggered_by: String,
}, {
  timestamps: true,
  collection: 'unified_ingestion_runs',
});

// "What was the last run for this service" — the query behind every tool
// header, so it is worth its own compound index.
unifiedIngestionRunSchema.index({ tenant_id: 1, service: 1, started_at: -1 });
unifiedIngestionRunSchema.index({ tenant_id: 1, started_at: -1 });

module.exports = tenantModel('UnifiedIngestionRun', unifiedIngestionRunSchema);
