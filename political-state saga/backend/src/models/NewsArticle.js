const mongoose = require('mongoose');
const { analysisStateFields, addAnalysisStateIndexes } = require('./analysisState');

const tenantModel = require('./tenantModel');
const detectedLocationSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  location_found: { type: Boolean, default: false },
  district:       { type: String, default: '' },
  city:           { type: String, default: '' },
  state:          { type: String, default: '' },
  // Resolved against THIS tenant's own assembly-segment / village index (same
  // matcher the grievance feed uses), so news rolls up onto the constituency
  // map alongside mentions instead of using a static keyword list.
  constituency:   { type: String, default: '' },
  keyword_matched: { type: String, default: '' },
  confidence:     { type: Number, default: 0 },
  source:         { type: String, default: '' },
  lat:            { type: Number, default: null },
  lng:            { type: Number, default: null },
}, { _id: false });

// Sentiment/analysis produced by the SAME pipeline that powers mentions and
// alerts (analysisService.analyzeContent → Ollama, with this tenant's own AI
// context), so RSS news is scored identically and stays tenant-isolated.
const newsAnalysisSchema = new mongoose.Schema({
  /**
   * Legacy flattened field. Kept because existing rows and the news filters read it,
   * but `client_sentiment` below is the one that answers "is this good or bad for the
   * client" — see THE ONE RULE in services/stance/labels.js.
   */
  sentiment:   { type: String, enum: ['positive', 'negative', 'neutral'], default: null },
  risk_level:  { type: String, default: '' },
  risk_score:  { type: Number, default: 0 },
  category:    { type: String, default: '' },
  provider:    { type: String, default: '' },
  analyzed_at: { type: Date, default: null },

  /* ── Target-aware stance, identical to Grievance.analysis / Content.political ──
   * An RSS article runs the SAME analyzeContent() pipeline as a mention, but only six
   * fields were stored, so a news item could never be read through
   * lib/sentiment.js and never reached the review queue.
   */
  stance: {
    type: String,
    enum: [
      'pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect',
      'neutral', 'unrelated',
      // legacy vocabulary, read-only
      'pro_target', 'anti_target', 'pro_target_indirect', 'anti_target_indirect',
      '',
    ],
    default: '',
  },
  client_sentiment:  { type: String, enum: ['positive', 'negative', 'neutral'] },
  generic_sentiment: { type: String, enum: ['positive', 'negative', 'neutral'] },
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
  target_entity_canonical: { type: String, default: '' },
  client_relevance: { type: Number, default: 0 },

  target: {
    type: String,
    enum: ['client', 'client_party', 'ruling_party', 'opposition', 'institution', 'other'],
  },
  target_party: { type: String, default: '' },
  // Null, never 'neutral', when the model returned no tone — THE ONE RULE.
  target_tone: { type: String, enum: ['positive', 'negative', 'neutral'] },
  validation_status: { type: String, enum: ['passed', 'needs_review'], default: 'passed' },
  needs_review: { type: Boolean, default: false },
  review_reason: { type: String, default: '' },
  manual_override: { type: Boolean, default: false },
  manual_override_by: { type: String, default: null },
  manual_override_at: { type: Date, default: null },
  stance_rationale: { type: String, default: '' },
  roster_version: { type: String, default: null },
  stance_source: {
    type: String,
    enum: ['roster_matrix', 'llm_matrix_advisory', 'llm'],
    default: null,
  },
}, { _id: false });

const newsArticleSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  title:           { type: String, required: true },
  title_english:   { type: String, default: '' },
  summary:         { type: String, default: '' },
  summary_english: { type: String, default: '' },
  content:         { type: String, default: '' },
  // Unique PER TENANT (compound index below), not globally, so two tenants can
  // independently store the same article.
  source_url:      { type: String, required: true },
  source_name:     { type: String, default: '' },
  source_domain:   { type: String, default: '' },
  image_url:       { type: String, default: null },
  published_date:  { type: Date, default: Date.now },
  scraped_at:      { type: Date, default: Date.now },
  /**
   * Language code, from THIS TENANT'S configured list (services/tenantLanguageService).
   *
   * NO ENUM, deliberately. This carried ['en','pa','hi','unknown'] — Punjabi from an
   * earlier clone and no Telugu — while the tenant's own `monitoring_languages`
   * said otherwise. A fixed list in the schema can only contradict the client's
   * configuration, and the contradiction is invisible: nothing in src/ CREATES a
   * NewsArticle, so the ingester inserted 'te' rows outside mongoose and the
   * validator never fired. Validation belongs at the API boundary, against the
   * tenant's list, which is where it now happens.
   *
   * 'unknown' means detection failed and is NEVER rewritten to a real language.
   */
  language:        { type: String, default: 'en', trim: true, lowercase: true },
  category: {
    type: String,
    enum: ['crime', 'politics', 'development', 'agriculture', 'health', 'education', 'law_order', 'accident', 'sports', 'culture', 'general'],
    default: 'general',
  },
  source_type:      { type: String, enum: ['rss', 'keyword_search', 'domain'], default: 'rss' },
  relevance_score:  { type: Number, default: 0 },
  keywords_matched: [String],
  is_translated:    { type: Boolean, default: false },
  // What the post says, in one English line, for the Narrative Brief (services/narrative/postReader).
  // Not returned by ordinary queries: only the brief asks for it.
  narrative_reading: { type: mongoose.Schema.Types.Mixed, default: undefined, select: false },
  detected_location: { type: detectedLocationSchema, default: () => ({}) },
  analysis:          { type: newsAnalysisSchema, default: () => ({}) },
  /**
   * Complete-or-pending analysis state. A verdict is written only from a complete
   * analysis; until then this record stays 'pending', displayGate hides it, and
   * analysisRetryService re-analyses it. See models/analysisState.js.
   */
  ...analysisStateFields,
}, {
  timestamps: false,
  collection: 'newsarticles',
});

// Tenant-scoped uniqueness (replaces the old GLOBAL source_url unique index;
// index.js fixIndexes drops the stale source_url_1 at startup).
newsArticleSchema.index({ tenant_id: 1, source_url: 1 }, { unique: true });
newsArticleSchema.index({ scraped_at: -1 });
newsArticleSchema.index({ category: 1 });
newsArticleSchema.index({ language: 1 });
newsArticleSchema.index({ source_type: 1 });
newsArticleSchema.index({ 'detected_location.district': 1 });
newsArticleSchema.index({ tenant_id: 1, 'detected_location.constituency': 1 });
// Sentiment filtering + the worker's "not yet analysed" lookup.
newsArticleSchema.index({ tenant_id: 1, 'analysis.sentiment': 1 });
newsArticleSchema.index({ tenant_id: 1, 'analysis.analyzed_at': 1 });
// Geographic Intelligence: tenant-scoped district/city news counts within a date window
newsArticleSchema.index({ tenant_id: 1, 'detected_location.district': 1, published_date: -1 });
newsArticleSchema.index({ tenant_id: 1, 'detected_location.city': 1, published_date: -1 });

// The retry sweep's work queue (models/analysisState.js).
addAnalysisStateIndexes(newsArticleSchema);

module.exports = tenantModel('NewsArticle', newsArticleSchema);