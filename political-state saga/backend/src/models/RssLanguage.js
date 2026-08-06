const mongoose = require('mongoose');

const tenantModel = require('./tenantModel');
// RSS keyword language buckets — fully DB-managed and tenant-scoped, exactly
// like the keywords themselves. Each RssKeyword carries a `language` code that
// points at one of these; the UI renders one section per language.
const rssLanguageSchema = new mongoose.Schema({
  tenant_id:  { type: String, required: true, index: true },
  // Stable identifier stored on each RssKeyword.language — lowercase, no spaces.
  code:       { type: String, required: true, trim: true, lowercase: true },
  label:      { type: String, required: true, trim: true },
  is_active:  { type: Boolean, default: true },
  created_at: { type: Date, default: Date.now },
});

// One language code per tenant (two tenants may both define 'te').
rssLanguageSchema.index({ tenant_id: 1, code: 1 }, { unique: true });

module.exports = tenantModel('RssLanguage', rssLanguageSchema);