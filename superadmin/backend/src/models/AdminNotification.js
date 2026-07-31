const mongoose = require('mongoose');

/**
 * AdminNotification — an in-app feed item for the SUPER ADMIN bell (the mirror of
 * Notification, which is influencer-scoped). Raised by things that happen on the
 * creator side and need someone on the platform team to look: an influencer
 * marking an assignment delivered, submitting documents for review, and so on.
 *
 * Not addressed to one admin: every super admin sees the same queue, and `read`
 * means "handled by the team".
 */
const adminNotificationSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['assignment_completed', 'deliverable', 'document', 'onboarding', 'system'],
      default: 'system',
      index: true,
    },
    title: { type: String, required: true },
    body: { type: String, default: '' },
    link: { type: String, default: '' }, // in-admin route to open on click

    // Context, so the UI can show who/what it is about.
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', index: true },
    influencerName: { type: String, default: '' },
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerCampaign' },
    assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerAssignment' },

    read: { type: Boolean, default: false, index: true },
    readAt: { type: Date },
  },
  { timestamps: true, collection: 'admin_notifications' }
);

adminNotificationSchema.index({ read: 1, createdAt: -1 });

module.exports = mongoose.model('AdminNotification', adminNotificationSchema);
