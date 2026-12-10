const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const sourceSchema = new mongoose.Schema({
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
  // State‑party product: the candidate this record belongs to (optional; scoped beneath tenant_id).
  candidate_id: { type: String, default: null, index: true },

  /* ── Ownership (tracker T5.4) ───────────────────────────────────────────────
   * Mirrors the same three fields on Keyword, so one ownership filter serves both.
   *
   * `owner_user_id: null` means SHARED, not orphaned — every source that existed
   * before these fields has null, and treating null as private would hide the
   * whole existing set from every scoped user. Only an explicit owner is private.
   */
  owner_user_id: { type: String, default: null, index: true },
  is_party_wide: { type: Boolean, default: false },
  /** Which seat this source belongs to, when it belongs to one. */
  constituency: { type: String, default: null, index: true },
  platform: {
    type: String,
    enum: ['youtube', 'x', 'instagram', 'facebook'],
    required: true
  },
  identifier: {
    type: String,
    required: true
  },
  // Stable platform-side user/page id. Handles change; this does not — it is what
  // lets monitoring survive a rename (see services/platformIdentityService.js).
  platform_user_id: {
    type: String,
    default: null,
    index: true
  },
  // Handles this source was previously known by, kept so a renamed account can
  // still be matched against already-ingested content.
  old_identifiers: {
    type: [String],
    default: []
  },
  last_identity_refresh_at: {
    type: Date,
    default: null
  },
  display_name: {
    type: String,
    required: true
  },
  profile_image_url: {
    type: String
  },
  category: {
    type: String,
    default: 'unknown'
  },
  priority: {
    type: String,
    enum: ['high', 'medium', 'low'],
    default: 'medium'
  },
  is_active: {
    type: Boolean,
    default: true
  },
  is_verified: {
    type: Boolean,
    default: false
  },
  created_by: {
    type: String,
    required: true
  },
  created_at: {
    type: Date,
    default: Date.now
  },
  risk_level: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'low'
  },
  last_checked: {
    type: Date
  },
  follower_count: {
    type: String,
    default: ''
  },
  joined_date: {
    type: String,
    default: ''
  },
  // YouTube Specific Metadata
  youtube_metadata: {
    upload_playlist_id: String,
    channel_branding_settings: mongoose.Schema.Types.Mixed,
    default_language: String,
    country: String
  },
  // Statistics Tracking
  statistics: {
    subscriber_count: { type: Number, default: 0 },
    video_count: { type: Number, default: 0 },
    view_count: { type: Number, default: 0 },
    hidden_subscriber_count: { type: Boolean, default: false }
  },
  // Historic Stats for Growth Tracking
  history: [{
    date: { type: Date, default: Date.now },
    subscriber_count: Number,
    video_count: Number,
    view_count: Number
  }]
});

// Compound index to prevent duplicates within a tenant
sourceSchema.index({ tenant_id: 1, platform: 1, identifier: 1 }, { unique: true });
// `id` (used by the alert $lookup pipelines) is already indexed by its
// `unique: true` field declaration — re-declaring it collided on the name id_1.
sourceSchema.index({ category: 1 }); // Used by source category filter
sourceSchema.index({ created_at: -1 }); // Default sort for getSources
sourceSchema.index({ is_active: 1, created_at: -1 }); // is_active filter + default sort
sourceSchema.index({ platform: 1, created_at: -1 }); // platform filter + default sort
// Tenant-leading indexes for fast tenant-scoped listing & pagination (admin + app)
sourceSchema.index({ tenant_id: 1, created_at: -1 }); // tenant list sorted (paginated)
sourceSchema.index({ tenant_id: 1, platform: 1, created_at: -1 }); // tenant + platform list (paginated)
sourceSchema.index({ tenant_id: 1, category: 1 }); // tenant + category filter
// Identity lookups stay tenant-scoped — the same account may be monitored by
// more than one tenant, so this must not be globally unique.
sourceSchema.index({ tenant_id: 1, platform: 1, platform_user_id: 1 });

module.exports = tenantModel('Source', sourceSchema);