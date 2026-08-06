const mongoose = require('mongoose');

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
  sentiment:   { type: String, enum: ['positive', 'negative', 'neutral'], default: null },
  risk_level:  { type: String, default: '' },
  risk_score:  { type: Number, default: 0 },
  category:    { type: String, default: '' },
  stance:      { type: String, default: '' },
  provider:    { type: String, default: '' },
  analyzed_at: { type: Date, default: null },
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
  language:        { type: String, enum: ['en', 'pa', 'hi', 'unknown'], default: 'en' },
  category: {
    type: String,
    enum: ['crime', 'politics', 'development', 'agriculture', 'health', 'education', 'law_order', 'accident', 'sports', 'culture', 'general'],
    default: 'general',
  },
  source_type:      { type: String, enum: ['rss', 'keyword_search', 'domain'], default: 'rss' },
  relevance_score:  { type: Number, default: 0 },
  keywords_matched: [String],
  is_translated:    { type: Boolean, default: false },
  detected_location: { type: detectedLocationSchema, default: () => ({}) },
  analysis:          { type: newsAnalysisSchema, default: () => ({}) },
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

module.exports = tenantModel('NewsArticle', newsArticleSchema);