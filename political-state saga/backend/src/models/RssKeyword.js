const mongoose = require('mongoose');

const tenantModel = require('./tenantModel');
const rssKeywordSchema = new mongoose.Schema({
  tenant_id:  { type: String, required: true, index: true },
  // Unique PER TENANT (compound index below), not globally.
  keyword:    { type: String, required: true, trim: true, lowercase: true },
  // Language bucket this keyword is filed under. Free-form code (not an enum) so
  // languages can be added dynamically at runtime — validated against the
  // tenant's RssLanguage set in the controller, not the schema.
  language:   { type: String, default: 'en', trim: true, lowercase: true },
  is_active:  { type: Boolean, default: true },
  source:     { type: String, enum: ['user', 'config'], default: 'user' },
  added_by:   { type: String, default: '' },
  created_at: { type: Date, default: Date.now },
});

// Tenant-scoped uniqueness (replaces the old GLOBAL keyword unique index;
// index.js fixIndexes drops the stale keyword_1 at startup).
rssKeywordSchema.index({ tenant_id: 1, keyword: 1 }, { unique: true });
rssKeywordSchema.index({ tenant_id: 1, is_active: 1 });

module.exports = tenantModel('RssKeyword', rssKeywordSchema);