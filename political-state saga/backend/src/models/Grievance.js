const mongoose = require('mongoose');
const { analysisStateFields, addAnalysisStateIndexes } = require('./analysisState');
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
    political_provider: { type: String },

    /**
     * The signal layer's advisory read (T4.5): hashtags, the tenant's own
     * campaign tags and which way each cuts, agenda themes, the issues they
     * roll up into, whether the source is on the tenant's watchlist.
     *
     * Mixed because the shape is the tenant's configuration, not ours — a
     * tenant with no themes configured stores an empty list, not a null.
     * Declared here because Mongoose strict mode drops undeclared fields
     * SILENTLY: without this line the pipeline would compute signals on every
     * post and persist none of them, with nothing in any log to say so.
     */
    signals: { type: mongoose.Schema.Types.Mixed, default: null },

    /* ═══ target-aware stance pipeline — the fields MT did not have ═══════════════════
     * Added by the Karnataka port (tracker D1). Everything above this line already
     * existed; these eleven are what the clone's 5-stage pipeline produces and this app
     * previously had nowhere to put, so Mongoose strict mode silently dropped them.
     *
     * This block is the MASTER record for stance (tracker D2). Four of these fields are
     * mirrored onto Content.political by the pipeline's mirror step — see
     * services/stance/mirror.js. Nothing else may write that mirror.
     */

    /**
     * The tone aimed AT THE TARGET, which is what the stance matrix consumes — as opposed
     * to `generic_sentiment`, the tone of the text as a whole.
     *
     * THE ONE RULE: these are different values and neither is derived from the other.
     * "BJP looted the state" is generic-negative and, for a Congress tenant,
     * client-positive. Every historical bug in this subsystem was that rule being broken.
     */
    target_tone: { type: String, enum: ['positive', 'negative', 'neutral'] },

    /** What the post is directed at, in categories, when no specific entity resolved. */
    target: {
      type: String,
      /**
       * 'client_party' is the client's own camp while OUT of power; 'ruling_party' is the
       * client's own camp while IN power. Camp and office are separate questions, and one
       * enum that only names offices cannot express an opposition-bench client.
       */
      enum: ['ruling_party', 'client_party', 'state_government', 'opposition', 'other',
        'unknown', 'none'],
      default: 'unknown'
    },
    /** Party code of the resolved target ('inc', 'bjp'). Drives party-level rollups. */
    target_party: { type: String, default: null },

    emotion: {
      type: String,
      enum: ['anger', 'joy', 'fear', 'sadness', 'frustration', 'hope', 'pride', 'sarcasm', 'concern', 'neutral'],
      default: 'neutral'
    },

    /**
     * Stage 5 output. Mixed because it carries the fused score alongside its components
     * ({ confidence, components: { llm, resolver, rule }, threshold }) — the breakdown is
     * what makes a disputed verdict diagnosable months later.
     */
    confidence: { type: mongoose.Schema.Types.Mixed },
    validation: { type: mongoose.Schema.Types.Mixed },
    validation_status: { type: String, enum: ['passed', 'needs_review'], default: 'passed' },

    /**
     * Routed to a human instead of published. Set by the confidence gate, or by a
     * deterministic correction that downgraded a verdict rather than asserting it (the
     * cross-camp prior does exactly this).
     */
    needs_review: { type: Boolean, default: false },
    review_reason: { type: String, default: '' },

    /**
     * A human corrected this verdict. The pipeline MUST NOT overwrite an analysis with
     * this set — re-running the engine over a reviewed post silently discards the review,
     * which is how a reviewer's work disappears and the same post reappears in the queue.
     */
    manual_override: { type: Boolean, default: false },
    manual_override_by: { type: String, default: null },
    manual_override_at: { type: Date, default: null },

    /**
     * The clone's String relevance label, kept SEPARATE from the numeric
     * `client_relevance` above (tracker D1a). The clone used one field name for both a
     * score and a label; merging them here would have silently coerced a number to a
     * string or vice versa on every ported write.
     */
    relevance_label: {
      type: String,
      enum: ['relevant', 'not_relevant', 'uncertain'],
      default: 'uncertain'
    },

    /** Which rule the Stage 4 matrix reached its verdict through. Feeds ruleConfidence. */
    stance_rationale: { type: String, default: '' },
    /** Roster snapshot identity, so a verdict can be tied to the roster that produced it. */
    roster_version: { type: String, default: null },

    /**
     * Which stage produced `stance`, so a verdict is always traceable:
     *   roster_matrix        - target_tone was present, the matrix is authoritative
     *   llm_matrix_advisory  - no target_tone; Stage 4's answer kept, matrix advisory only
     *   llm                  - no engine or an empty roster, so no matrix ran at all
     * Without this, a `neutral` from an empty roster is indistinguishable from a
     * `neutral` the matrix actually reasoned to.
     */
    stance_source: {
      type: String,
      enum: ['roster_matrix', 'llm_matrix_advisory', 'llm'],
      default: null,
    }
  },
  // Detected location from tweet text/user profile/hashtags
  // What the post says, in one English line, for the Narrative Brief (services/narrative/postReader).
  // Not returned by ordinary queries: only the brief asks for it.
  narrative_reading: { type: mongoose.Schema.Types.Mixed, default: undefined, select: false },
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
  },
  /**
   * Complete-or-pending analysis state. A verdict is written only from a complete
   * analysis; until then this record stays 'pending', displayGate hides it, and
   * analysisRetryService re-analyses it. See models/analysisState.js.
   */
  ...analysisStateFields,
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
/**
 * The human review queue: a tenant's posts the confidence gate was not sure about, newest
 * first. Without this the queue is a collection scan on every page load.
 */
grievanceSchema.index(
  { tenant_id: 1, 'analysis.needs_review': 1, post_date: -1 },
  { name: 'review_queue' }
);
/** Re-score sweeps must skip human-corrected posts; this makes that filter cheap. */
grievanceSchema.index({ tenant_id: 1, 'analysis.manual_override': 1 }, { sparse: true });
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

// The retry sweep's work queue (models/analysisState.js).
addAnalysisStateIndexes(grievanceSchema);

module.exports = tenantModel('Grievance', grievanceSchema);