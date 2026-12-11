const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const alertSchema = new mongoose.Schema({
  id: {
    type: String,
    default: uuidv4,
    unique: true
  },
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  // State‑party product: candidate this belongs to (optional; scoped beneath tenant_id).
  candidate_id: { type: String, default: null, index: true },
  content_id: {
    type: String,
    required: true,
    ref: 'Content'
  },
  source_id: {
    type: String,
    required: false,
    ref: 'Source'
  },
  content_ref_id: {
    type: String,
    default: null
  },
  source_category: {
    type: String,
    default: null
  },
  matched_keywords: [{
    keyword_id: { type: String },
    keyword: { type: String },
    category: { type: String },
    language: { type: String },
    weight: { type: Number }
  }],
  matched_keywords_normalized: {
    type: [String],
    default: []
  },
  event_id: {
    type: String,
    default: null
  },
  analysis_id: {
    type: String,
    ref: 'Analysis'
  },
  // Alert type classification
  alert_type: {
    type: String,
    enum: ['keyword_risk', 'ai_risk', 'velocity', 'new_post'],
    default: 'keyword_risk'
  },
  // Priority classification for velocity alerts
  priority: {
    type: String,
    enum: ['LOW', 'MEDIUM', 'HIGH'],
    default: 'MEDIUM'
  },
  // Velocity-specific data
  velocity_data: {
    metric: { type: String },
    current_value: { type: Number },
    previous_value: { type: Number },
    velocity: { type: Number },
    time_window_minutes: { type: Number },
    threshold_triggered: { type: Number }
  },
  risk_level: {
    type: String,
    enum: ['low', 'medium', 'high'],
    required: true,
    lowercase: true
  },
  // Threat detection details for display
  threat_details: {
    intent: { type: String },           // e.g., "Violence", "Political"
    reasons: [{ type: String }],         // Array of reasons why flagged
    highlights: [{ type: String }],      // Flagged keywords/phrases
    risk_score: { type: Number },        // 0-100
    confidence: { type: Number }         // AI confidence
  },
  violated_policies: {
    type: mongoose.Schema.Types.Mixed,
    default: []
  },
  legal_sections: {
    type: mongoose.Schema.Types.Mixed,
    default: []
  },
  complaint_text: {
    type: String
  },
  classification_explanation: {
    type: String
  },
  title: {
    type: String,
    required: true
  },
  description: {
    type: String,
    required: true
  },
  content_url: {
    type: String,
    required: true
  },
  platform: {
    type: String,
    enum: ['youtube', 'x', 'instagram', 'facebook'],
    required: true
  },
  author: {
    type: String,
    required: true
  },
  author_handle: {
    type: String
  },
  status: {
    type: String,
    enum: ['active', 'acknowledged', 'resolved', 'false_positive', 'escalated', 'all'],
    default: 'active'
  },
  created_at: {
    type: Date,
    default: Date.now
  },
  // Denormalized from Content.published_at — used as the primary sort key
  // ("posted time on platform"). Falls back to created_at when missing.
  published_at: {
    type: Date,
    default: null
  },
  acknowledged_by: {
    type: String,
    ref: 'User'
  },
  acknowledged_at: {
    type: Date
  },
  is_read: {
    type: Boolean,
    default: false
  },
  is_priority: {
    type: Boolean,
    default: false
  },
  priority_reason: {
    type: String,
    default: ''
  },
  notes: {
    type: String
  },
  is_investigation: {
    type: Boolean,
    default: false
  },
  // Side-by-side analysis results for verification
  ml_analysis: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  llm_analysis: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  // LEGACY lineage from the single-client pipeline. NOTHING WRITES THIS any more — the
  // live path is tenantAwareAlertsService, which stamps `tenant_pipeline.<tenantId>` and
  // `processed_by_tenants`. Kept only because existing documents carry it; read it for
  // history, never for "has this been processed".
  //
  // Renamed from `bsk_pipeline`. Documents written before that rename still hold the old
  // key: run `node src/scripts/migrate-rename-alert-pipeline-field.js` to move them, or
  // their `topic` falls back to `source_category` in reports.
  relevance_pipeline: {
    processed:    { type: Boolean, default: false },
    decision:     { type: String, enum: ['promoted', 'rejected', 'skipped', null], default: null },
    grievance_id: { type: String, default: null },   // Grievance.id once promoted
    confidence:   { type: Number, default: null },
    stance:       { type: String, default: null },
    target:       { type: String, default: null },
    topic:        { type: String, default: null },
    reason:       { type: String, default: null },
    heuristic:    { type: Boolean, default: false },
    processed_at: { type: Date,   default: null }
  },
  /**
   * Where the post this alert is about happened — COPIED FROM
   * Content.detected_location when the alert is raised, exactly as `political`
   * below is, and deliberately never re-classified here.
   *
   * THE BUG THIS FIXES: controllers/leaderPopularityController unions
   * Grievance + Alert + NewsArticle and matches every arm on
   * `detected_location.constituency`. Grievances are placed at ingest and
   * articles by rssAnalysisService, but alerts had no such field at all — so
   * the alerts arm of that union returned zero rows for every constituency,
   * every time, while reporting a successful aggregation.
   *
   * Copied rather than re-matched because the alert's post has already been
   * through the classifier: re-running it would spend a second translation /
   * lookup to answer a question already answered, and any drift between the two
   * runs would put an alert in a different constituency from the very post it
   * is about.
   *
   * Same six fields as Content.detected_location and nothing more. `confidence`
   * and `source` are NOT mirrored from NewsArticle's wider shape, because
   * Content does not persist them — the fields would be permanently empty here
   * and read as "no confidence" rather than "not recorded".
   *
   * Absent on alerts raised from a post the location pass never saw (velocity
   * spikes on unanalysed content). An empty constituency means UNPLACED, never
   * "not in a constituency".
   */
  detected_location: {
    location_found: { type: Boolean, default: false },
    district: { type: String, default: '' },
    city: { type: String, default: '' },
    state: { type: String, default: '' },
    constituency: { type: String, default: '' },
    keyword_matched: { type: String, default: '' },
  },

  /**
   * The target-aware verdict for the post this alert is about, copied from
   * Content.political when the alert is raised.
   *
   * Same shape as Content.political and Grievance.analysis's stance block, so one
   * read order in services/stance/labels.js (and its frontend mirror) serves all
   * three. Absent on alerts from producers that never run the political pipeline
   * (velocity spikes on unanalysed posts, captured stories) — getAlertStance returns
   * `inferred: true` for those, which is RULE 2: an unanalysed post must not be
   * painted as good news.
   */
  political: {
    stance: {
      type: String,
      enum: [
        'pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect',
        'neutral', 'unrelated',
        'pro_target', 'anti_target', 'pro_target_indirect', 'anti_target_indirect',
      ],
    },
    beneficiary: { type: String, enum: ['client', 'opposition', 'none'] },
    /**
     * The stance this record held before a re-score sweep replaced it.
     *
     * `scripts/rescore-stance.js` can relabel thousands of records in one run,
     * and nothing else holds the old value — so a sweep run on a wrong
     * assumption was unrecoverable without a database restore. It is written
     * once, only when there WAS a previous stance, so a second sweep cannot
     * overwrite the original with its own output.
     *
     * DELIBERATELY NO ENUM. This is an archival copy and has to accept whatever
     * was actually stored, including the legacy `pro_target`/`anti_target`
     * vocabulary and the empty string. An enum here would make the write fail
     * validation on exactly the old records it exists to protect.
     */
    stance_previous: { type: String, default: null },
    client_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    generic_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    target_entity_canonical: { type: String },
    client_relevance: { type: Number, default: 0 },
    target: {
      type: String,
      enum: ['client', 'client_party', 'ruling_party', 'opposition', 'institution', 'other'],
    },
    target_party: { type: String },
    // Null, never 'neutral', when the model returned no tone — THE ONE RULE.
    target_tone: { type: String, enum: ['positive', 'negative', 'neutral'] },
    validation_status: { type: String, enum: ['passed', 'needs_review'], default: 'passed' },
    needs_review: { type: Boolean, default: false },
    review_reason: { type: String, default: '' },
    stance_rationale: { type: String, default: '' },
    roster_version: { type: String, default: null },
    /**
     * A human corrected this verdict. The pipeline MUST NOT overwrite it — re-running
     * the engine over a reviewed item silently discards the review, which is how a
     * reviewer's work disappears and the same item reappears in the queue.
     *
     * Required by PUT /grievances/:id/review: without these fields strict mode drops
     * the write and the item can never leave the review queue.
     */
    manual_override: { type: Boolean, default: false },
    manual_override_by: { type: String, default: null },
    manual_override_at: { type: Date, default: null },
    stance_source: {
      type: String,
      enum: ['roster_matrix', 'llm_matrix_advisory', 'llm'],
      default: null,
    },
    classified_at: { type: Date },
    classifier_version: { type: Number },
  },

  // Multi-tenant pipeline tracking — which tenants have processed this alert
  processed_by_tenants: {
    type: [String],
    default: [],
    index: true
  },
  // Per-tenant processing results from tenantAwareAlertsService
  tenant_pipeline: {
    type: Map,
    of: {
      processed: Boolean,
      processed_at: Date,
      decision: String,
      reason: String,
      confidence: Number,
      matched_keywords: [String],
      grievance_id: String
    },
    default: {}
  }
});

// Always have a sortable published_at — fall back to created_at when caller forgot.
alertSchema.pre('save', function (next) {
  if (!this.published_at) this.published_at = this.created_at || new Date();
  next();
});

// Pipeline lookup index — find unprocessed alerts fast
alertSchema.index({ 'relevance_pipeline.processed': 1, created_at: -1 });

// Multi-tenant pipeline index — find alerts not yet processed by any tenant
// processed_by_tenants is already indexed by its field declaration above.

// ─── Sort by published_at (posted time on platform) — primary sort key ───
alertSchema.index({ published_at: -1, id: -1 });
alertSchema.index({ status: 1, published_at: -1, id: -1 });
alertSchema.index({ platform: 1, published_at: -1, id: -1 });
alertSchema.index({ risk_level: 1, published_at: -1, id: -1 });
alertSchema.index({ alert_type: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, platform: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, alert_type: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, risk_level: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, source_category: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, matched_keywords_normalized: 1, published_at: -1, id: -1 });
alertSchema.index({ status: 1, platform: 1, alert_type: 1, published_at: -1, id: -1 });
alertSchema.index({ 'llm_analysis.grievance_type': 1, status: 1, published_at: -1 });

// ─── Gate filter: matched_keywords for reports and filtering ───
// Index on matched_keywords for checking if alert has keywords (gate filter)
alertSchema.index({ matched_keywords: 1 });

// ─── Alert data lookup + filtering for reports ───
// Compound indexes for report lookups (lookups join on id, then filter by these fields)
alertSchema.index({ id: 1, matched_keywords: 1 });  // Gate filter during report lookups
alertSchema.index({ id: 1, risk_level: 1 });        // Risk level filtering in reports
alertSchema.index({ id: 1, alert_type: 1 });        // Alert type filtering in reports
alertSchema.index({ id: 1, content_id: 1 });        // Content lookup chaining

// ─── Legacy sort by created_at — kept for endpoints still using it ───
alertSchema.index({ created_at: -1, id: -1 });
alertSchema.index({ status: 1, created_at: -1, id: -1 });

// ─── Lookup / join indexes ───
// leaderPopularityController matches on this field for every constituency it
// reports, and the backfill script scans for rows that still lack it.
alertSchema.index({ 'detected_location.constituency': 1 });
alertSchema.index({ content_id: 1 });
alertSchema.index({ content_ref_id: 1 });
alertSchema.index({ source_id: 1 });
// `id` is indexed by its `unique: true` field declaration; re-declaring it here
// as non-unique generated a second spec with the same auto name (id_1), which
// makes syncIndexes fail on a fresh database.

// ─── Utility ───
alertSchema.index({ is_read: 1, published_at: -1 });

module.exports = tenantModel('Alert', alertSchema);