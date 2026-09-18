const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * READ-ONLY view of the Web Articles collection.
 *
 * The Web Articles Python service owns this collection: it defines the shape,
 * performs every write, and creates the indexes (DB/mongo_insert.py). This
 * model exists purely so that Node can still answer a read when that service is
 * unreachable — without it, a Python outage blanks the page even though the
 * articles are sitting in a database this process is already connected to.
 *
 * Two deliberate choices follow from Python owning the collection:
 *
 *   strict: false     Fields are not enumerated. The scraper adds fields over
 *                     time and a strict schema would silently drop whichever
 *                     ones Node had not been taught about, making the fallback
 *                     quietly lossier than the normal path.
 *
 *   autoIndex: false  Node must never create or alter indexes here. Python
 *                     already builds them, and two owners racing on the same
 *                     collection is how you get an index built with the wrong
 *                     options in production.
 */
const webArticleSchema = new mongoose.Schema({
  tenant_id: { type: String, required: true },

  // The scraper's stable id — sha256 of the canonical URL. Named article_id
  // rather than id upstream to avoid colliding with the usual _id alias.
  article_id: { type: String, required: true },

  // Declared because the fallback queries filter and sort on them; everything
  // else the scraper writes still comes through via strict: false.
  title: String,
  summary: String,
  content: String,
  source: String,
  source_id: String,
  country: String,
  language: String,
  state: String,
  district: String,
  url: String,
  image_url: String,
  published_at: Date,
}, {
  strict: false,
  autoIndex: false,
  collection: 'web_articles_newsarticles',
});

module.exports = tenantModel('WebArticle', webArticleSchema);
