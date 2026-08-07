const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// Embedded social handle, with the follower count and a screenshot proof URL the
// influencer enters during onboarding (verified manually by the super admin).
const socialHandleSchema = new mongoose.Schema(
  {
    platform: { type: String, default: '' },
    url: { type: String, default: '' },
    followerCount: { type: Number, default: 0 },
    screenshotUrl: { type: String, default: '' },
    engagementRate: { type: Number, default: 0 },
    avgImpressions: { type: Number, default: 0 },
    lastSyncDate: { type: Date, default: Date.now },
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
    // incomplete → (profile submitted) pending → (admin) approved | rejected
    status: {
      type: String,
      enum: ['incomplete', 'pending', 'approved', 'rejected'],
      default: 'incomplete',
      index: true,
    },
    rejectionReason: { type: String, default: '' },
    last_login: Date,
    otp_hash: String,
    otp_expires: Date,
    isVerified: { type: Boolean, default: false },
    passwordResetToken: String,
    passwordResetExpires: Date,
    passwordChangedAt: Date,
  },
  { timestamps: true, collection: 'influencers' }
);

influencerSchema.virtual('totalFollowers').get(function () {
  return (this.socialHandles || []).reduce((sum, h) => sum + (h.followerCount || 0), 0);
});

influencerSchema.set('toJSON', { virtuals: true });
influencerSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('Influencer', influencerSchema);
