const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * READ-ONLY view of the Web Articles keyword configuration.
 *
 * One document per tenant per language, each holding that language's keyword
 * list. Owned and written by the Python service (services/keywords_service.py),
 * which also owns the unique index on (tenant_id, language_key) — hence
 * autoIndex: false here, same reasoning as WebArticle.js.
 *
 * Node reads this only to keep the keyword list visible when the Python service
 * is down. Adding, removing and enabling keywords still go through that
 * service, because the validation and normalisation that make a keyword
 * well-formed live there and must not be reimplemented.
 */
const webArticleKeywordSchema = new mongoose.Schema({
  tenant_id: { type: String, required: true },

  // The display name, and its normalised form used for uniqueness.
  language: String,
  language_key: String,

  // A disabled section is still shown on the admin screen — it has to be, to
  // be re-enabled — but is excluded from the feed's keyword filtering.
  enabled: { type: Boolean, default: true },

  // The keywords themselves, stored as a plain array of strings upstream.
  keywords: [String],

  created_at: Date,
  updated_at: Date,
}, {
  strict: false,
  autoIndex: false,
  collection: 'web_articles_keywords',
});

module.exports = tenantModel('WebArticleKeyword', webArticleKeywordSchema);
