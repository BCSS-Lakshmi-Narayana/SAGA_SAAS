const mongoose = require('mongoose');
const { analysisStateFields, addAnalysisStateIndexes } = require('./analysisState');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const contentSchema = new mongoose.Schema({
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
  source_id: {
    type: String,
    required: false,
    ref: 'Source'
  },
  platform: {
    type: String,
    enum: ['youtube', 'x', 'instagram', 'facebook'],
    required: true
  },
  content_type: {
    type: String,
    enum: ['post', 'reel', 'story', 'highlight', 'video', 'tweet'],
    default: 'post'
  },
  content_id: {
    type: String,
    required: true
  },
  content_url: {
    type: String,
    required: true
  },
  text: {
    type: String,
    required: true
  },
  scraped_content: {
    type: String
  },
  media: {
    type: [
      {
        type: { type: String, enum: ['photo', 'video', 'animated_gif'], default: 'photo' },
        url: String,
        video_url: String,
        preview: String,
        preview_url: String,
        // Original Instagram CDN URLs (kept for availability checks)
        original_url: { type: String, default: null },
        original_video_url: { type: String, default: null },
        original_preview: { type: String, default: null },
        original_preview_url: { type: String, default: null },
        // S3 permanent copies (survive CDN expiry / author deletion)
        s3_url: { type: String, default: null },
        s3_key: { type: String, default: null },
        s3_preview: { type: String, default: null },
        s3_preview_key: { type: String, default: null }
      }
    ],
    default: []
  },
  // Whether all media items have been archived to S3
  is_media_archived: {
    type: Boolean,
    default: false
  },
  // â”€â”€ Content Availability Tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Whether the original post/reel/story has been deleted by the author
  is_deleted: {
    type: Boolean,
    default: false
  },
  deleted_at: {
    type: Date,
    default: null
  },
  // Whether the content has expired (e.g. Instagram stories after 24h)
  is_expired: {
    type: Boolean,
    default: false
  },
  expired_at: {
    type: Date,
    default: null
  },
  // Last time we checked if the original URL is still live
  last_availability_check: {
    type: Date,
    default: null
  },
  // Status of the content on the original platform
  availability_status: {
    type: String,
    enum: ['available', 'deleted', 'expired', 'unknown'],
    default: 'available'
  },
  is_repost: {
    type: Boolean,
    default: false
  },
  original_author: {
    type: String // For Reposts: The handle
  },
  original_author_name: {
    type: String
  },
  original_author_avatar: {
    type: String
  },
  quoted_content: {
    type: {
      text: String,
      author_name: String,
      author_handle: String,
      profile_image_url: String,
      media: [{
        type: { type: String, enum: ['photo', 'video', 'animated_gif'], default: 'photo' },
        url: String,
        video_url: String,
        preview: String,
        preview_url: String,
        original_url: { type: String, default: null },
        original_video_url: { type: String, default: null },
        original_preview: { type: String, default: null },
        original_preview_url: { type: String, default: null },
        s3_url: { type: String, default: null },
        s3_key: { type: String, default: null },
        s3_preview: { type: String, default: null },
        s3_preview_key: { type: String, default: null }
      }],
      created_at: Date
    },
    default: null
  },
  // URL Card Previews (link unfurling)
  url_cards: [{
    url: String,
    expanded_url: String,
    display_url: String,
    title: String,
    description: String,
    image: String
  }],
  author: {
    type: String,
    required: true
  },
  author_handle: {
    type: String,
    required: true
  },
  published_at: {
    type: Date,
    required: true
  },

  // Optional linkage for event-based monitoring
  event_ids: {
    type: [String],
    default: []
  },
  // Video Metadata
  duration: { type: String }, // ISO 8601 duration
  thumbnails: {
    default: { url: String, width: Number, height: Number },
    medium: { url: String, width: Number, height: Number },
    high: { url: String, width: Number, height: Number }
  },
  tags: [String],
  category_id: String,

  // Intelligence & Risk
  risk_score: { type: Number, default: 0 }, // 0-100
  risk_level: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'low'
  },
  threat_intent: { type: String }, // e.g. Violence, Political, Neutral
  threat_reasons: [String],        // e.g. ["Detected 'kill'", "Violence detected"]
  risk_factors: [{
    keyword: String,
    weight: Number,
    category: String,
    context: String
  }],
  sentiment: {
    type: String,
    enum: ['positive', 'neutral', 'negative'],
    default: 'neutral'
  },

  /**
   * Where the post is about, resolved against THIS tenant's own assembly-segment /
   * village index — the same matcher Grievance and NewsArticle already use, never a
   * static keyword list.
   *
   * Content had no location at all, which meant the campaign engine could not honour
   * a constituency filter over social posts: passing one would have silently matched
   * nothing. `location_found: false` is a real answer (we could not tell) and is
   * distinct from the field being absent (never attempted).
   */
  // What the post says, in one English line, for the Narrative Brief (services/narrative/postReader).
  // Not returned by ordinary queries: only the brief asks for it.
  narrative_reading: { type: mongoose.Schema.Types.Mixed, default: undefined, select: false },
  detected_location: {
    location_found: { type: Boolean, default: false },
    district: { type: String, default: '' },
    city: { type: String, default: '' },
    state: { type: String, default: '' },
    constituency: { type: String, default: '' },
    keyword_matched: { type: String, default: '' },
  },

  /**
   * What KIND of post this is — the existing grievance taxonomy (Public Complaint,
   * Government Praise, Corruption Complaint…). Persisted here because it was already
   * being computed and discarded, same as the political block below.
   */
  grievance_type: { type: String },

  /**
   * What the post is ABOUT — the campaign topic taxonomy (Water Supply, Electricity,
   * Roads & Transport…), defined in services/llmService.js.
   *
   * Separate from grievance_type on purpose. grievance_type collapses water,
   * electricity, sanitation, hospitals and schools into one "Public Complaint"
   * value, so grouping on it yields a single mega-bucket instead of the per-issue
   * split a campaign needs. This field is the campaign aggregation's group key.
   *
   * Null means "no usable subject" — either the post genuinely has none (a greeting)
   * or the classifier returned something outside the taxonomy. Never guessed: a
   * wrong topic surfaces a phantom issue and a campaign gets written about it.
   */
  topic: { type: String },
  // Which version of the taxonomy produced `topic`. Lets a future taxonomy change
  // re-classify only stale rows instead of everything.
  topic_taxonomy_version: { type: Number },

  /**
   * Target-aware political classification — the same block Grievance already carries.
   *
   * analyzeContent() has always RETURNED these (analysisService consolidates them from
   * politicalSentimentService), but nothing declared them here, so Mongoose's strict
   * mode silently dropped every one of them on write. Content therefore kept only a
   * generic positive/neutral/negative sentiment, which cannot express the distinction
   * the campaign engine runs on: "negative about us" vs "positive about the opposition"
   * are opposite signals that both reduce to plain `negative`.
   *
   * `stance` + `beneficiary` are the routing keys. Everything else is evidence the
   * admin sees when reviewing why a campaign was suggested.
   *
   * Left undefined (not defaulted) so "never classified" stays distinguishable from
   * "classified as neutral" — the backfill selects on exactly that difference.
   */
  political: {
    client_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    generic_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
    stance: {
      type: String,
      enum: ['pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect', 'neutral', 'unrelated']
    },
    beneficiary: { type: String, enum: ['client', 'opposition', 'none'] },
    target_entity: { type: String },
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
    target_entity_canonical: { type: String },
    attack_target: { type: String },
    narrative_direction: { type: String },
    political_alignment: { type: String },
    client_relevance: { type: Number, default: 0 },
    relevance_score: { type: Number, default: 0 },
    language_detected: { type: String },
    reasoning: { type: String },
    // Which path produced this verdict: 'ollama' | 'github' | 'fallback'. A 'fallback'
    // verdict is a heuristic, not a model read — the campaign engine weights it lower
    // and the backfill can be re-run over just those.
    provider: { type: String },

    /* ── Stage 5 stance block (see utils/politicalBlock.js) ─────────────────
     * Mirrors Grievance.analysis's stance fields so a campaign rollup grouped on
     * stance can tell WHICH stage produced each verdict, and so a low-confidence
     * Content post can reach the same review queue a Grievance does.
     */
    target: {
      type: String,
      enum: ['client', 'client_party', 'ruling_party', 'opposition', 'institution', 'other'],
    },
    target_party: { type: String },
    // Null, never 'neutral', when the model returned no tone — THE ONE RULE.
    target_tone: { type: String, enum: ['positive', 'negative', 'neutral'] },
    emotion: { type: String },
    validation_status: { type: String, enum: ['passed', 'needs_review'], default: 'passed' },
    needs_review: { type: Boolean, default: false },
    review_reason: { type: String, default: '' },
    relevance_label: {
      type: String,
      enum: ['relevant', 'not_relevant', 'uncertain'],
      default: 'uncertain',
    },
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
    // Stamped on every successful classification. Its absence is the backfill's cursor.
    classified_at: { type: Date },
    // Bumped when the classification contract changes, so a future re-run can target
    // records produced by an older prompt without re-reading everything.
    classifier_version: { type: Number },
  },

  engagement: {
    views: { type: Number, default: 0 },
    likes: { type: Number, default: 0 },
    comments: { type: Number, default: 0 },
    retweets: { type: Number, default: 0 }
  },
  // Engagement History for Velocity Tracking
  engagement_history: [{
    timestamp: { type: Date, default: Date.now },
    views: Number,
    likes: Number,
    comments: Number
  }],
  raw_data: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  created_at: {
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

// NOTE: index will be migrated at runtime in backend/src/index.js (fixIndexes)
contentSchema.index({ platform: 1, content_id: 1 }, { unique: true });
// `id` (used by the alert $lookup pipelines) is already indexed by its
// `unique: true` field declaration — re-declaring it collided on the name id_1.
contentSchema.index({ content_id: 1 }); // Standalone for $expr lookups
contentSchema.index({ platform: 1, source_id: 1, published_at: -1 });
contentSchema.index({ platform: 1, risk_level: 1 });
contentSchema.index({ source_id: 1, risk_level: 1 });
contentSchema.index({ platform: 1, content_type: 1, published_at: -1 });
contentSchema.index({ platform: 1, source_id: 1, content_type: 1, published_at: -1 });
contentSchema.index({ is_deleted: 1 });

// ── Campaign engine ──────────────────────────────────────────────────────────
// Stage A of campaign generation is a single aggregation: match one tenant's posts
// in a date window, keep the ones with a stance worth campaigning on, group by
// topic. This index is what makes that O(matching docs) instead of a collection
// scan — at 20K+ posts per tenant the difference is the whole feature.
//
// Field order matters: tenant_id is the equality match and must lead, published_at
// is the range that bounds the scan, then topic (the group key) and stance (the
// filter) ride along so the aggregation can be served from the index rather than
// fetching every matched document. Do not reorder without re-checking explain().
contentSchema.index({ tenant_id: 1, published_at: -1, topic: 1, 'political.stance': 1 });

// The constituency-scoped variant of the same aggregation. Separate index rather
// than one wider one: a tenant-wide campaign never filters on constituency, and
// putting an optional equality after the published_at range would not help it.
contentSchema.index({ tenant_id: 1, 'detected_location.constituency': 1, published_at: -1, topic: 1 });

// The backfill's own cursor: find this tenant's unclassified posts, oldest first.
// Sparse because a fully classified collection should not carry an index entry per
// document for a field the backfill no longer queries.
contentSchema.index(
  { tenant_id: 1, 'political.classified_at': 1, published_at: -1 },
  { sparse: true }
);

// The retry sweep's work queue (models/analysisState.js).
addAnalysisStateIndexes(contentSchema);

module.exports = tenantModel('Content', contentSchema);