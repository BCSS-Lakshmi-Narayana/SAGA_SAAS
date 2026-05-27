const mongoose = require('mongoose');

const policeNewsArticleSchema = new mongoose.Schema({
  title:             { type: String, required: true },
  title_english:     { type: String },
  summary:           { type: String },
  summary_english:   { type: String },
  content:           { type: String },
  source_url:        { type: String, required: true, unique: true },
  source_name:       { type: String },
  source_domain:     { type: String },
  source_type:       { type: String, default: 'rss' },
  image_url:         { type: String },
  language:          { type: String, default: 'en' },
  category:          { type: String, default: 'general' },
  detected_location: { type: mongoose.Schema.Types.Mixed },
  keywords_matched:  [{ type: String }],
  relevance_score:   { type: Number, default: 0 },
  published_date:    { type: Date },
  scraped_at:        { type: Date, default: Date.now },
  is_translated:     { type: Boolean, default: false },
}, { timestamps: false, collection: 'police_newsarticles' });

module.exports = mongoose.model('PoliceNewsArticle', policeNewsArticleSchema);
