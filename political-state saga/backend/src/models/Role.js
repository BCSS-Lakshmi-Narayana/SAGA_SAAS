const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');

/**
 * A tenant-defined role.
 *
 * Roles used to be a fixed list of strings baked into the User model's enum and
 * the frontend's label maps. This collection makes them data: a tenant names its
 * own roles in Access Management > Role Master, and the user dropdowns read from
 * here instead of a hardcoded list.
 *
 * Two fields carry the weight:
 *
 *  - `slug` is what gets stored on User.role. It is generated once from the name
 *    and never changes, so renaming a role relabels every user holding it
 *    without a data migration. The two built-in roles keep the values the system
 *    already shipped with ('admin' and 'level-1'), which is why an existing
 *    Officer keeps working untouched.
 *
 *  - `base_role` is the role this one is treated as by the backend's route
 *    guards. Those guards name roles literally — authorize('admin', 'level-1', …)
 *    across the event/candidate/viral-campaign routes — so a brand new slug
 *    would be refused by them. Resolving a custom role to its base at request
 *    time means a new role is usable on day one without rewriting auth.
 *
 * `permissions` is the role's DEFAULT page/feature grant, in the same shape as
 * PagePermission.permissions. A user with no PagePermission document of their
 * own inherits it; assigning permissions to that user individually still wins.
 */
const roleSchema = new mongoose.Schema({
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
  // Display name, e.g. "Field Supervisor". Editable.
  name: {
    type: String,
    required: true,
    trim: true
  },
  // Stored on User.role. Immutable once created.
  slug: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  description: {
    type: String,
    default: ''
  },
  // Which built-in role's API access this role inherits. Internal only — the
  // Role Master does not ask for it and the API refuses to set it. Roles a
  // tenant creates are always staff roles; 'admin' belongs to the built-in Admin
  // role alone, which is what the last-admin checks count.
  base_role: {
    type: String,
    enum: ['admin', 'level-1'],
    default: 'level-1'
  },
  // Default page/feature grant: { '/alerts': { enabled: true, features: [...] } }
  permissions: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  // The two roles the product ships with. Protected: they cannot be deleted and
  // their slug/base cannot change, because the backend's own guards and the
  // "last active admin" checks refer to them.
  is_system: {
    type: Boolean,
    default: false
  },
  is_active: {
    type: Boolean,
    default: true
  },
  created_by: String,
  created_at: {
    type: Date,
    default: Date.now
  },
  updated_at: {
    type: Date,
    default: Date.now
  }
}, { collection: 'roles' });

roleSchema.index({ tenant_id: 1, slug: 1 }, { unique: true });

module.exports = tenantModel('Role', roleSchema);
