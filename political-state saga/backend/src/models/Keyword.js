const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const keywordSchema = new mongoose.Schema({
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
  keyword: {
    type: String,
    required: true
  },
  category: {
    type: String,
    enum: ['violence', 'threat', 'hate', 'other'],
    required: true
  },
  language: {
    type: String,
    enum: ['en', 'hi', 'te', 'all'],
    default: 'en'
  },
  is_active: {
    type: Boolean,
    default: true
  },
  weight: {
    type: Number,
    default: 50
  },
  created_at: {
    type: Date,
    default: Date.now
  }
});

// Keyword uniqueness is PER TENANT (not global) — two tenants may use the same
// keyword. Requires dropping the legacy global `keyword_1` unique index (see
// scripts/migrate-keyword-tenant-unique-index.js).
keywordSchema.index({ tenant_id: 1, keyword: 1 }, { unique: true });
keywordSchema.index({ tenant_id: 1, category: 1 }); // tenant + category filter

module.exports = tenantModel('Keyword', keywordSchema);