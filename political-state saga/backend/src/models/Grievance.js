const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const createGrievanceMediaItemDefinition = () => ({
  type: { type: String, enum: ['photo', 'video', 'animated_gif'] },
  url: { type: String },
  video_url: { type: String },
  preview_url: { type: String },
  original_url: { type: String, default: null },
  original_video_url: { type: String, default: null },
  original_preview_url: { type: String, default: null },
  s3_url: { type: String, default: null },
  s3_key: { type: String, default: null },
  s3_preview: { type: String, default: null },
  s3_preview_key: { type: String, default: null }
});

/**
 * Grievance Model
 * Stores grievance posts from monitored X/Facebook government sources
 */
const grievanceSchema = new mongoose.Schema({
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
  complaint_code: {
    type: String
  },
  // Canonical external post ID.
  // For X: raw tweet id.
  // For Facebook: prefixed ids (e.g., facebook:post:<id>, facebook:comment:<id>).
  tweet_id: {
    type: String,
    required: true
  },
  // The government account that was tagged
  tagged_account: {
    type: String,
    required: true
  },
  tagged_account_normalized: {
    type: String,
    default: ''
  },
  // Reference to GrievanceSource
  grievance_source_id: {
    type: String,
    ref: 'GrievanceSource'
  },
  // Source platform
  platform: {
    type: String,
    enum: ['x', 'facebook', 'whatsapp', 'instagram', 'youtube'],
    default: 'x'
  },
  complainant_phone: {
    type: String
  },
  source_ref: {
    type: String
  },
  whatsapp_message_sid: {
    type: String
  },
  // Author information
  posted_by: {
    handle: { type: String, required: true },
    display_name: { type: String },
    profile_image_url: { type: String },
    is_verified: { type: Boolean, default: false },
    follower_count: { type: Number, default: 0 }
  },
  // Post content
  content: {
    text: { type: String, required: true },
    full_text: { type: String },
    media: [createGrievanceMediaItemDefinition()],
    archived_video_url: { type: String }
  },
  // Context about the original post when this grievance is a reply/quote.
  // This enables showing both the tagged reply and the original post in the UI.
  context: {
    in_reply_to: {
      tweet_id: { type: String },
      tweet_url: { type: String },
      posted_by: {
        handle: { type: String },
        display_name: { type: String },
        profile_image_url: { type: String },
        is_verified: { type: Boolean, default: false }
      },
      content: {
        text: { type: String },
        full_text: { type: String },
        media: [createGrievanceMediaItemDefinition()]
      },
      post_date: { type: Date }
    },
    reposted_from: {
      tweet_id: { type: String },
      tweet_url: { type: String },
      posted_by: {
        handle: { type: String },
        display_name: { type: String },
        profile_image_url: { type: String },
        is_verified: { type: Boolean, default: false }
      },
      content: {
        text: { type: String },
        full_text: { type: String },
        media: [createGrievanceMediaItemDefinition()]
      },
      post_date: { type: Date }
    },
    quoted: {
      tweet_id: { type: String },
      tweet_url: { type: String },
      posted_by: {
        handle: { type: String },
        display_name: { type: String },
        profile_image_url: { type: String },
        is_verified: { type: Boolean, default: false }
      },
      content: {
        text: { type: String },
        full_text: { type: String },
        media: [createGrievanceMediaItemDefinition()]
      },
      post_date: { type: Date }
    }
  },
  // Tweet URL
  tweet_url: {
    type: String,
    required: true
  },
  // Engagement metrics
  engagement: {
    likes: { type: Number, default: 0 },
    retweets: { type: Number, default: 0 },
    replies: { type: Number, default: 0 },
    views: { type: Number, default: 0 },
    quotes: { type: Number, default: 0 }
  },
  // Timestamps
  post_date: {
    type: Date,
    required: true
  },
  detected_date: {
    type: Date,
    default: Date.now
  },
  workflow_status: {
    type: String,
    enum: ['received', 'reviewed', 'action_taken', 'closed', 'converted_to_fir'],
    default: 'received'
  },
  workflow_history: [{
    from: { type: String },
    to: { type: String, enum: ['received', 'reviewed', 'action_taken', 'closed', 'converted_to_fir'] },
    at: { type: Date, default: Date.now },
    by: { type: String },
    note: { type: String }
  }],
  workflow_timestamps: {
    received_at: { type: Date },
    reviewed_at: { type: Date },
    action_taken_at: { type: Date },
    closed_at: { type: Date },
    fir_converted_at: { type: Date }
  },
  escalation_count: {
    type: Number,
    default: 0
  },
  escalation_history: [{
    reason: { type: String },
    note: { type: String },
    by: { type: String },
    at: { type: Date, default: Date.now }
  }],
  fir_converted_at: {
    type: Date
  },
  fir_converted_by: {
    type: String
  },
  fir_number: {
    type: String
  },
  // Classification status
  classification: {
    type: String,
    enum: ['unclassified', 'acknowledged', 'complaint'],
    default: 'unclassified'
  },
  // For acknowledged items - reason for acknowledgment
  acknowledgment: {
    reason: { type: String },
    acknowledged_by: { type: String },
    acknowledged_at: { type: Date },
    notes: { type: String }
  },
  // For complaints - action details
  complaint: {
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical'],
      default: 'medium'
    },
    status: {
      type: String,
      enum: ['pending', 'sent', 'reviewed', 'case_booked'],
      default: 'pending'
    },
    // Unique report number: X-GRV-DD-MM-YY-SERIAL
    report_number: { type: String },
    // PDF report path/URL
    report_url: { type: String },
    // Action details
    action_taken: { type: String },
    action_taken_by: { type: String },
    action_taken_at: { type: Date },
    // Sharing history
    shared_with: [{
      contact_number: { type: String },
      shared_at: { type: Date },
      shared_by: { type: String },
      method: { type: String, enum: ['whatsapp', 'download'] }
    }],
    // Internal notes
    notes: { type: String },
    // Category of complaint
    category: { type: String }
  },
  // Criticism workflow tracking
  criticism: {
    report_id: { type: String },
    unique_code: { type: String },
    category: { type: String },
    remarks: { type: String },
    message: { type: String },
    media_s3_urls: [{ type: String }],
    action_taken_at: { type: Date },
    shared_at: { type: Date },
    shared_via: { type: String },
    informed_to: {
      name: { type: String },
      phone: { type: String },
      department: { type: String }
    }
  },
  // Grievance (G) workflow tracking
  grievance_workflow: {
    report_id: { type: String },
    unique_code: { type: String },
    status: { type: String, enum: ['PENDING', 'ESCALATED', 'CLOSED'], default: 'PENDING' },
    category: { type: String },
    shared_at: { type: Date },
    informed_to: {
      type: {
        name: { type: String, default: '' },
        phone: { type: String, default: '' },
        department: { type: String, default: '' }
      },
      default: () => ({})
    }
  },
  // Query (Q) workflow tracking
  query_workflow: {
    report_id: { type: String },
    unique_code: { type: String },
    status: { type: String, enum: ['PENDING', 'CLOSED'], default: 'PENDING' },
    category: { type: String },
    shared_at: { type: Date },
    informed_to: {
      type: {
        name: { type: String, default: '' },
        phone: { type: String, default: '' },
        department: { type: String, default: '' }
      },
      default: () => ({})
    }
  },
  // Suggestion (S) workflow tracking
  suggestion: {
    report_id: { type: String },
    unique_code: { type: String },
    category: { type: String },
    remarks: { type: String },
    message: { type: String },
    media_s3_urls: [{ type: String }],
    action_taken_at: { type: Date },
    shared_at: { type: Date },
    shared_via: { type: String },
    informed_to: {
      name: { type: String },
      phone: { type: String },
      department: { type: String }
    }
  },
  // AI Analysis (full pipeline results)
  analysis: {
    sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    risk_level: { type: String, enum: ['low', 'medium', 'high', 'critical'] },
    risk_score: { type: Number, default: 0 },
    category: { type: String },
    grievance_type: { type: String },
    grievance_topic_reasoning: { type: String },
    /**
     * Campaign topic — the real-world SUBJECT of the post, from the 16-value taxonomy in
     * llmService.CAMPAIGN_TOPICS. Orthogonal to `category` (a moderation label) and to
     * `grievance_type` (whose "Public Complaint" merges water, power, roads, schools and
     * pensions into one bucket, which is too coarse to build a campaign on).
     *
     * analyzeContent() has always returned this, but it was dropped twice on the way in:
     * buildAnalysisPayload did not list it, and this schema did not declare it, so
     * Mongoose strict mode stripped whatever survived. Both are fixed together — either
     * alone still silently writes nothing.
     *
     * Null means "not classified", never "no topic": the aggregation excludes nulls
     * rather than filing them under a guess.
     */
    topic: { type: String, default: null },
    topic_taxonomy_version: { type: Number, default: null },
    intent: { type: String },
    explanation: { type: String },
    triggered_keywords: [{ type: String }],
    violated_policies: [{ type: mongoose.Schema.Types.Mixed }],
    legal_sections: [{ type: mongoose.Schema.Types.Mixed }],
    reasons: [{ type: String }],
    highlights: [{ type: String }],
    llm_analysis: { type: mongoose.Schema.Types.Mixed },
    forensic_results: { type: mongoose.Schema.Types.Mixed },
    video_transcript: { type: String },
    analyzed_at: { type: Date },
    // Target-aware political intelligence (client-relative, tenant-driven)
    client_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    generic_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    target_entity: { type: String },
    target_entity_canonical: { type: String },
    client_relevance: { type: Number, default: 0 },
    relevance_score: { type: Number, default: 0 },
    stance: {
      type: String,
      enum: ['pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect', 'neutral', 'unrelated']
    },
    beneficiary: { type: String, enum: ['client', 'opposition', 'none'] },
    attack_target: { type: String },
    narrative_direction: { type: String },
    political_alignment: { type: String },
    political_mode: { type: String },
    mentioned_entities: [{ type: mongoose.Schema.Types.Mixed }],
    toxicity_level: { type: String, enum: ['none', 'low', 'medium', 'high'] },
    hate_speech: { type: Boolean, default: false },
    propaganda_probability: { type: Number, default: 0 },
    sarcasm_detected: { type: Boolean, default: false },
    emotional_intensity: { type: Number, default: 0 },
    misinformation_probability: { type: Number, default: 0 },
    language_detected: { type: String },
    political_reasoning: { type: String },
    political_provider: { type: String }
  },
  // Detected location from tweet text/user profile/hashtags
  detected_location: {
    location_found: { type: Boolean, default: false },
    city: { type: String },
    district: { type: String },
    constituency: { type: String },
    keyword_matched: { type: String },
    lat: { type: Number },
    lng: { type: Number },
    confidence: { type: String },
    source: { type: String }
  },
  /**
   * Retrieval embedding — the dense half of the hybrid RAG the campaign engine runs on.
   *
   * Stored on the document rather than in a side collection so a post and its vector can
   * never drift apart, and so Atlas Vector Search can filter by tenant_id/stance/date in
   * the same stage it searches (a separate store would force a second round-trip and a
   * join the isolation rules would have to be re-applied to).
   *
   * `embedding_model` and `embedding_dims` are stored per document ON PURPOSE. Vectors
   * from two different models are not comparable, so mixing them silently poisons the
   * index — the backfill and the query path both refuse to use a vector whose model is
   * not the configured one, which makes a model change a visible re-index rather than a
   * quiet degradation.
   */
  embedding: { type: [Number], default: undefined, select: false },
  embedding_model: { type: String },
  embedding_dims: { type: Number },
  embedded_at: { type: Date },
  // The exact text that was embedded, hashed. Lets the backfill skip a document whose
  // text has not changed and re-embed one that has, without storing the text twice.
  embedding_text_hash: { type: String },

  // Is this grievance currently visible/active
  is_active: {
    type: Boolean,
    default: true
  },
  created_at: {
    type: Date,
    default: Date.now
  },
  updated_at: {
    type: Date,
    default: Date.now
  }
});

// Pre-save middleware
grievanceSchema.pre('save', function (next) {
  this.updated_at = new Date();
  this.tagged_account_normalized = String(this.tagged_account || '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase();
  next();
});

// Compound unique: one tweet_id per tenant (allows same tweet across tenants)
grievanceSchema.index({ tweet_id: 1, tenant_id: 1 }, { unique: true });

// Indexes for efficient queries
grievanceSchema.index({ platform: 1 });
grievanceSchema.index({ tagged_account: 1 });
grievanceSchema.index({ classification: 1 });
grievanceSchema.index({ 'complaint.status': 1 });
grievanceSchema.index({ complaint_code: 1 }, { unique: true, sparse: true });
grievanceSchema.index({ workflow_status: 1, post_date: -1 });
grievanceSchema.index({ platform: 1, workflow_status: 1, post_date: -1 });
grievanceSchema.index({ whatsapp_message_sid: 1 }, { unique: true, sparse: true });
grievanceSchema.index({ post_date: -1 });
grievanceSchema.index({ detected_date: -1 });
grievanceSchema.index({ 'posted_by.handle': 1 });
grievanceSchema.index({ 'complaint.report_number': 1 });
grievanceSchema.index({ is_active: 1, workflow_status: 1, post_date: -1, id: -1 });
grievanceSchema.index({ is_active: 1, platform: 1, workflow_status: 1, post_date: -1, id: -1 });
// State-party candidate dashboard: per-constituency / per-district sentiment rollups, tenant-scoped.
grievanceSchema.index({ tenant_id: 1, 'detected_location.constituency': 1 });
grievanceSchema.index({ tenant_id: 1, 'detected_location.district': 1 });
grievanceSchema.index({ tenant_id: 1, 'posted_by.handle': 1 });
grievanceSchema.index({ is_active: 1, grievance_source_id: 1, workflow_status: 1, post_date: -1, id: -1 });
grievanceSchema.index({ is_active: 1, classification: 1, 'complaint.status': 1, post_date: -1 });
grievanceSchema.index({ is_active: 1, tagged_account_normalized: 1, post_date: -1 });
grievanceSchema.index({ 'criticism.unique_code': 1 }, { sparse: true });
grievanceSchema.index({ 'grievance_workflow.status': 1, post_date: -1 });
grievanceSchema.index({ is_active: 1, 'grievance_workflow.status': 1, post_date: -1, id: -1 });
grievanceSchema.index({ 'query_workflow.unique_code': 1 }, { sparse: true });
grievanceSchema.index({ 'query_workflow.status': 1, post_date: -1 });
grievanceSchema.index({ 'suggestion.unique_code': 1 }, { sparse: true });
grievanceSchema.index({ 'detected_location.district': 1 }, { sparse: true });
grievanceSchema.index({ 'detected_location.constituency': 1 }, { sparse: true });
grievanceSchema.index({ 'detected_location.city': 1 }, { sparse: true });
// Compound indexes matching getLocationStats $match (is_active + location field present)
grievanceSchema.index({ is_active: 1, 'detected_location.city': 1 }, { sparse: true });
grievanceSchema.index({ is_active: 1, 'detected_location.district': 1 }, { sparse: true });
grievanceSchema.index({ is_active: 1, 'detected_location.constituency': 1 }, { sparse: true });
// Sentiment $group during list fetch â€” speeds up the pill counts aggregation
grievanceSchema.index({ is_active: 1, 'analysis.sentiment': 1 });
// Geographic Intelligence: tenant-scoped, date-filtered + sentiment-filtered district/city rollups
grievanceSchema.index({ tenant_id: 1, is_active: 1, 'detected_location.district': 1, post_date: -1 });
grievanceSchema.index({ tenant_id: 1, is_active: 1, 'detected_location.city': 1, post_date: -1 });
grievanceSchema.index({ tenant_id: 1, is_active: 1, 'detected_location.district': 1, 'analysis.sentiment': 1, post_date: -1 });
grievanceSchema.index({ tenant_id: 1, is_active: 1, 'detected_location.city': 1, 'analysis.sentiment': 1, post_date: -1 });

// ── Retrieval (hybrid RAG) ───────────────────────────────────────────────────
// The backfill cursor: "this tenant's posts that still need a vector", newest first.
// Sparse because most documents have no embedded_at until the backfill reaches them,
// and a sparse index keeps that scan proportional to the work left rather than the
// size of the collection.
grievanceSchema.index({ tenant_id: 1, embedded_at: 1, post_date: -1 });
// Stage A of the campaign engine: group a tenant's recent posts by topic and stance
// without touching the text. This is the aggregation that decides WHICH topic gets a
// campaign; retrieval only runs inside the topic it picks.
grievanceSchema.index({ tenant_id: 1, is_active: 1, post_date: -1, 'analysis.stance': 1 });
// The lexical fallback when Atlas Search is unavailable. Weighted so a hit in the post
// body outranks one in the classifier's own words.
grievanceSchema.index(
  { 'content.text': 'text', 'analysis.grievance_type': 'text', 'analysis.category': 'text' },
  { weights: { 'content.text': 10, 'analysis.grievance_type': 3, 'analysis.category': 1 }, name: 'grievance_lexical_text' },
);

// Virtual for generating report number
grievanceSchema.methods.generateReportNumber = async function () {
  const date = new Date();
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear()).slice(-2);

  // Get serial number for today
  const startOfDay = new Date(date);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(date);
  endOfDay.setHours(23, 59, 59, 999);

  const count = await mongoose.model('Grievance').countDocuments({
    'complaint.report_number': { $exists: true, $ne: null },
    'complaint.action_taken_at': { $gte: startOfDay, $lte: endOfDay }
  });

  const serial = String(count + 1).padStart(3, '0');
  return `X-GRV-${day}-${month}-${year}-${serial}`;
};

// Keep new posts retrievable. One hook covers all six creation paths; it schedules the
// vector after the save resolves and never blocks or fails ingest.
require('../services/rag/embedOnIngest').attach(grievanceSchema);

module.exports = tenantModel('Grievance', grievanceSchema);