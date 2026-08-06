const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const superAdminSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    email: { type: String, unique: true, required: true, index: true },
    password: { type: String, required: true },
    full_name: String,
    is_active: { type: Boolean, default: true },
    permissions: {
      manage_political_tenants: { type: Boolean, default: true },
      manage_police_tenants: { type: Boolean, default: true },
      manage_state_tenants: { type: Boolean, default: true },
      manage_influencers: { type: Boolean, default: true },
      manage_super_admins: { type: Boolean, default: false },
      view_analytics: { type: Boolean, default: true }
    },
    last_login: Date,
    otp_hash: { type: String },
    otp_expires: { type: Date },
    passwordResetToken: { type: String },
    passwordResetExpires: { type: Date },
    passwordChangedAt: { type: Date },
    created_at: { type: Date, default: Date.now }
  },
  { collection: 'superadmins' }
);

module.exports = mongoose.model('SuperAdmin', superAdminSchema);
