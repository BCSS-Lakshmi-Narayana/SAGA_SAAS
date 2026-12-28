/**
 * The database login of one tenant (see services/tenantDbUsers.js).
 *
 * Lives in the control-plane database, in its own collection rather than on the
 * Tenant record: tenant records are read, listed and mirrored by many routes, and
 * a login must not travel with them. The password is stored encrypted
 * (utils/platformSecrets.js) and is left out of queries unless asked for.
 */
const mongoose = require('mongoose');

const tenantDbCredentialSchema = new mongoose.Schema({
  tenant_id: { type: String, required: true, unique: true },
  // Unique as well: two tenants must never point at one database.
  db_name: { type: String, required: true, unique: true },
  username: { type: String, required: true },
  password_enc: { type: String, required: true, select: false },
  created_at: { type: Date, default: Date.now },
  password_set_at: { type: Date, default: Date.now },
  // Who changed or looked at it from superadmin, newest last.
  history: [{ _id: false, at: Date, by: String, action: String }],
});

module.exports = mongoose.models.TenantDbCredential
  || mongoose.model('TenantDbCredential', tenantDbCredentialSchema, 'tenant_db_credentials');
