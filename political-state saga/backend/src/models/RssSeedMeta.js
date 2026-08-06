const mongoose = require('mongoose');

const tenantModel = require('./tenantModel');
// Persistent per-tenant marker recording that the one-time starter seed for a
// given scope ('keywords' | 'languages') has already run for that tenant.
//
// Its presence is what makes seeding idempotent: the shipped default keywords /
// languages are inserted exactly once into an empty set and then NEVER merged
// back in. This is the fix for the old behaviour where the config defaults were
// re-seeded on every fetch, so deleting a default keyword/language had no
// effect — the next load simply re-added it at the end of the list.
const rssSeedMetaSchema = new mongoose.Schema({
  tenant_id:  { type: String, required: true, index: true },
  scope:      { type: String, enum: ['keywords', 'languages', 'config_purged'], required: true },
  created_at: { type: Date, default: Date.now },
});

rssSeedMetaSchema.index({ tenant_id: 1, scope: 1 }, { unique: true });

module.exports = tenantModel('RssSeedMeta', rssSeedMetaSchema);