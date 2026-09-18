const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * A web document fetched from Bluweb and stored HERE.
 *
 * Bluweb crawls the page and keeps its own copy in its Postgres; this is our
 * copy, written once at ingestion. Every user-facing read and search goes
 * against this collection — nothing queries Bluweb at request time.
 *
 * Bluweb's own entity and story records are denormalised onto the document
 * rather than given collections of their own: the only questions asked of them
 * here are "which documents mention this entity" and "which documents belong to
 * this story", both of which are an indexed lookup on this collection. Two more
 * collections per tenant would buy nothing and cost real headroom against the
 * cluster's collection cap.
 */
const bluwebDocumentSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true,
  },

  // Bluweb's identifier. Stable across re-ingestion, which is what makes the
  // upsert idempotent.
  document_id: { type: String, required: true },

  url: { type: String, required: true },
  canonical_url: String,
  domain: { type: String, index: true },
  title: String,
  author: String,
  published_at: Date,
  language: String,
  content_type: String,
  page_type: String,

  // The extracted text. Bluweb exposes this only on a version record, so
  // ingestion fetches the current version to fill it — without this the stored
  // document would be metadata with nothing to search.
  content: String,
  content_hash: String,
  current_version: Number,

  extraction_method: String,
  extraction_confidence: Number,

  // Change tracking, as reported by Bluweb at ingestion time.
  latest_change_type: String,
  latest_change_severity: String,
  latest_change_at: Date,

  // Which crawl or monitored source produced it, for filtering.
  crawl_id: { type: String, index: true },
  source_id: { type: String, index: true },

  // Denormalised from Bluweb's entity records.
  entities: [{
    _id: false,
    entity_id: String,
    name: String,
    entity_type: String,
  }],

  // Denormalised from Bluweb's story record.
  story: {
    story_id: String,
    title: String,
    match_confidence: String,
  },

  // When Bluweb itself collected the page, as distinct from when we pulled it.
  collected_at: Date,

  fetched_at: { type: Date, default: Date.now, index: true },
  fetched_by: String,
}, {
  timestamps: true,
  collection: 'bluweb_documents',
});

// One copy of a given Bluweb document per tenant. Two tenants crawling the same
// site each keep their own, matching how Content.js scopes public posts.
bluwebDocumentSchema.index({ tenant_id: 1, document_id: 1 }, { unique: true });

// The list view: newest first, optionally narrowed by domain or source.
bluwebDocumentSchema.index({ tenant_id: 1, fetched_at: -1 });
bluwebDocumentSchema.index({ tenant_id: 1, domain: 1, published_at: -1 });
bluwebDocumentSchema.index({ tenant_id: 1, source_id: 1, published_at: -1 });
bluwebDocumentSchema.index({ tenant_id: 1, crawl_id: 1 });

// "Which documents mention this entity / belong to this story."
bluwebDocumentSchema.index({ tenant_id: 1, 'entities.name': 1 });
bluwebDocumentSchema.index({ tenant_id: 1, 'entities.entity_type': 1 });
bluwebDocumentSchema.index({ tenant_id: 1, 'story.story_id': 1 });

// Keyword search over what was actually extracted.
//
// language_override is redirected away from the default. Mongo treats a field
// literally named `language` as a per-document text-search language, and this
// schema has one holding the page's own language — which arrives null, or as an
// ISO code Mongo does not recognise as a language name. Either rejects the
// insert with "found language override field in document with non-string type".
// Pointing the override at a field nothing writes leaves `language` as ordinary
// data and indexes every document under one analyzer.
bluwebDocumentSchema.index(
  { title: 'text', content: 'text' },
  { language_override: 'text_index_language', default_language: 'english' },
);

module.exports = tenantModel('BluwebDocument', bluwebDocumentSchema);
