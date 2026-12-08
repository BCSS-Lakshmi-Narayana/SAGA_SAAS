const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * An OSINT investigation and everything it turned up, stored HERE.
 *
 * The upstream service keeps its own copy in SQLite; this is ours, written when
 * a lookup is run and refreshed when the investigation is re-pulled. Analysts
 * read and search this collection, never the upstream database.
 *
 * Jobs, entities, relationships, evidence and pivots are embedded rather than
 * split out: they are only ever read as part of one investigation, they arrive
 * together in a single upstream response, and a document holding all of them
 * stays far below Mongo's 16MB limit in practice.
 */
const osintFindingSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true,
  },

  // The upstream investigation id — what makes re-ingestion idempotent.
  investigation_id: { type: String, required: true },

  // What was looked up, and what the service decided it was.
  input_identifier: { type: String, required: true, index: true },
  identifier_type: { type: String, index: true },
  normalized_identifier: { type: String, index: true },

  status: { type: String, index: true },
  mode: String,
  cancel_requested: Boolean,

  analyst_notes: String,

  // Collected results, exactly as the upstream reported them. Left as Mixed
  // because each adapter contributes a different shape and normalising them
  // here would discard detail the analyst may need.
  jobs: [mongoose.Schema.Types.Mixed],
  entities: [mongoose.Schema.Types.Mixed],
  relationships: [mongoose.Schema.Types.Mixed],
  evidence: [mongoose.Schema.Types.Mixed],
  pivots: [mongoose.Schema.Types.Mixed],
  technical_metadata: mongoose.Schema.Types.Mixed,

  // Derived views, pulled alongside the investigation when available so the
  // graph and timeline can be rendered without going back upstream.
  graph: mongoose.Schema.Types.Mixed,
  timeline: mongoose.Schema.Types.Mixed,
  report: mongoose.Schema.Types.Mixed,

  // Flattened for searching without unwinding the embedded arrays above.
  entity_values: { type: [String], index: true },

  upstream_created_at: Date,
  upstream_updated_at: Date,

  fetched_at: { type: Date, default: Date.now, index: true },
  fetched_by: String,
}, {
  timestamps: true,
  collection: 'osint_findings',
});

// One copy of a given investigation per tenant.
osintFindingSchema.index({ tenant_id: 1, investigation_id: 1 }, { unique: true });

// The list view, and "what have we already looked up about this identifier".
osintFindingSchema.index({ tenant_id: 1, fetched_at: -1 });
osintFindingSchema.index({ tenant_id: 1, identifier_type: 1, fetched_at: -1 });
osintFindingSchema.index({ tenant_id: 1, normalized_identifier: 1 });
osintFindingSchema.index({ tenant_id: 1, status: 1 });

osintFindingSchema.index({ input_identifier: 'text', analyst_notes: 'text' });

module.exports = tenantModel('OsintFinding', osintFindingSchema);
