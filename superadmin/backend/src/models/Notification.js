const mongoose = require('mongoose');

/**
 * Notification — an in-app feed item for a single influencer (the portal's bell/feed).
 * Lives in the Super Admin DB and is always scoped to one influencerId, so an
 * influencer only ever reads their own. Emitted from the admin side when a campaign is
 * published (new offer), a bid is awarded, or onboarding is approved/rejected.
 */
const notificationSchema = new mongoose.Schema(
  {
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', required: true, index: true },
    type: {
      type: String,
      enum: ['auction', 'award', 'approval', 'rejection', 'assignment', 'chat'],
      default: 'auction',
    },
    title: { type: String, required: true },
    body: { type: String, default: '' },
    link: { type: String, default: '' }, // in-portal route to open on click
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerCampaign' },
    read: { type: Boolean, default: false, index: true },
    readAt: { type: Date },
  },
  { timestamps: true, collection: 'influencer_notifications' }
);

notificationSchema.index({ influencerId: 1, read: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
