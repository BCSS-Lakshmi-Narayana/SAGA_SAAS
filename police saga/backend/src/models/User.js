const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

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
  created_at: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('User', userSchema);
