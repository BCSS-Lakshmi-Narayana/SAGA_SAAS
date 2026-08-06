const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const userSchema = new mongoose.Schema({
  id: {
    type: String,
    default: uuidv4,
    unique: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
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
    enum: ['superadmin', 'super_admin', 'admin', 'level-1', 'level-2', 'analyst', 'viewer', 'dial100'],
    default: 'level-1'
  },
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  is_active: {
    type: Boolean,
    default: true
  },
  otp_hash: {
    type: String
  },
  otp_expires: {
    type: Date
  },
  passwordResetToken: {
    type: String
  },
  passwordResetExpires: {
    type: Date
  },
  passwordChangedAt: {
    type: Date
  },
  created_at: {
    type: Date,
    default: Date.now
  }
});

module.exports = tenantModel('User', userSchema);