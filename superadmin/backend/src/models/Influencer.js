const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// Embedded social handle, with the follower count and a screenshot proof URL the
// influencer enters during onboarding (verified manually by the super admin).
const socialHandleSchema = new mongoose.Schema(
  {
    platform: { type: String, default: '' },
    url: { type: String, default: '' },
    username: { type: String, default: '' },       // @handle read from the profile
    displayName: { type: String, default: '' },     // profile display name (readable words)
    bio: { type: String, default: '' },             // bio lines read by OCR (emojis dropped)
    postsCount: { type: Number, default: 0 },       // total posts shown on the profile
    followerCount: { type: Number, default: 0 },
    followingCount: { type: Number, default: 0 },
    screenshotUrl: { type: String, default: '' },
    engagementRate: { type: Number, default: 0 },
    avgImpressions: { type: Number, default: 0 },
    lastSyncDate: { type: Date, default: Date.now },
  },
  { _id: false }
);

// KYC / credential document the influencer uploads from the portal (government ID,
// PAN, bank proof…). The file lives on disk under public/uploads/influencer-docs;
// only the public URL and the admin review status are stored here.
const verificationDocumentSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4 },
    name: { type: String, default: '' },
    type: { type: String, default: 'file-text' }, // icon key: id-card | file-text | landmark | map-pin
    url: { type: String, default: '' },
    originalName: { type: String, default: '' },
    mimeType: { type: String, default: '' },
    size: { type: Number, default: 0 },
    // Set by the super admin when the document is reviewed.
    status: {
      type: String,
      enum: ['Pending Review', 'Verified', 'Rejected'],
      default: 'Pending Review',
    },
    reviewNote: { type: String, default: '' }, // why it was rejected, shown to the influencer
    reviewedAt: { type: Date },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

// Portal preferences the influencer sets on the Settings screen. Embedded rather
// than a separate collection because they are read on every /me call.
const preferencesSchema = new mongoose.Schema(
  {
    language: { type: String, default: 'English' },
    emailNotifications: { type: Boolean, default: true },
    smsNotifications: { type: Boolean, default: false },
    marketingEmails: { type: Boolean, default: true },
  },
  { _id: false }
);

/**
 * Influencer — a self-service portal account that ALSO carries the onboarding
 * profile and approval status in a single document. Lives in the Super Admin DB.
 * Influencers are a platform-global pool (they may bid on campaigns from any client
 * tenant); the per-client scoping lives on InfluencerCampaign / InfluencerPost.
 */
const influencerSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, index: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    niche: { type: String, default: '' },
    location: { type: String, default: '' },
    bio: { type: String, default: '' },
    socialHandles: { type: [socialHandleSchema], default: [] },
    verificationDocuments: { type: [verificationDocumentSchema], default: [] },
    // Defaulted so accounts created before this field existed still read back a
    // complete object instead of undefined.
    preferences: { type: preferencesSchema, default: () => ({}) },
    // incomplete → (profile submitted) pending → (admin) approved | rejected
    status: {
      type: String,
      enum: ['incomplete', 'pending', 'approved', 'rejected'],
      default: 'incomplete',
      index: true,
    },
    rejectionReason: { type: String, default: '' },
    last_login: Date,
  },
  { timestamps: true, collection: 'influencers' }
);

influencerSchema.virtual('totalFollowers').get(function () {
  return (this.socialHandles || []).reduce((sum, h) => sum + (h.followerCount || 0), 0);
});

influencerSchema.set('toJSON', { virtuals: true });
influencerSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Influencer', influencerSchema);
