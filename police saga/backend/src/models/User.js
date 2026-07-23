const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// Single active session for a District Officer (role 'level-1'). Populated only
// for enforced roles; null/absent for admins and superadmins. `_id: false` — it
// is a plain embedded record, not its own document.
const activeSessionSchema = new mongoose.Schema({
  session_id: { type: String, default: null },      // also embedded in the JWT as `sid`
  device: { type: String, default: '' },            // "Chrome on Windows" (best-effort UA parse)
  user_agent: { type: String, default: '' },        // raw UA (truncated), for support/audit
  ip: { type: String, default: '' },
  login_at: { type: Date, default: null },
  last_active_at: { type: Date, default: null },
  expires_at: { type: Date, default: null },         // mirrors the access-token 24h lifetime
}, { _id: false });

const userSchema = new mongoose.Schema({
  id: {
    type: String,
    default: uuidv4,
    unique: true
  },
  email: {
    type: String,
    required: true,
    unique: true
  },
  password: {
    type: String,
    required: true
  },
  full_name: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['superadmin', 'admin', 'level-1'],
    default: 'level-1'
  },
  tenant_id: {
    type: String,
    index: true
  },
  // State + districts this officer is scoped to, from the tenant's assignment
  // (police_config.state / police_config.districts). Blank for admins, who see
  // the whole tenant.
  state: {
    type: String,
    default: ''
  },
  districts: {
    type: [String],
    default: []
  },
  is_active: {
    type: Boolean,
    default: true
  },
  // id of the User who created this account (via the admin-facing "New Officer" /
  // Access Management flow). Blank for the tenant's original onboarding admin.
  created_by: {
    type: String,
    default: ''
  },
  updated_by: {
    type: String,
    default: ''
  },
  updated_at: {
    type: Date,
    default: Date.now
  },
  refreshToken: {
    type: String,
    default: ''
  },
  refreshTokenExpiresAt: {
    type: Date
  },
  passwordResetToken: {
    type: String,
    default: null
  },
  passwordResetExpires: {
    type: Date,
    default: null
  },
  passwordChangedAt: {
    type: Date
  },
  // The user's single active session (District Officers only). `select: false`
  // keeps it OUT of every normal query result by default — so it can never leak
  // through getMe, admin user-lists, or any existing controller. The three
  // places that genuinely need it (login, the refresh flow, and the auth
  // middlewares) opt in explicitly with `.select('+active_session')`.
  active_session: {
    type: activeSessionSchema,
    default: null,
    select: false
  },
  created_at: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('User', userSchema);
