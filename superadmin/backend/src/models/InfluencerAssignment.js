const mongoose = require('mongoose');

/**
 * InfluencerAssignment — the work order created when the super admin awards a bid.
 * It links the chosen influencer to the campaign + winning bid, carries the final
 * agreed amount, and holds free-text coordination notes between admin and influencer.
 * The influencer reports posts (InfluencerPost) against this assignment.
 */
const assignmentSchema = new mongoose.Schema(
  {
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerCampaign', required: true, index: true },
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', required: true, index: true },
    bidId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerBid', required: true },

    // Denormalized tenant scope (mirrors the campaign) for cheap per-client queries.
    tenantId: { type: String, index: true },
    tenantType: { type: String, enum: ['political', 'state', 'police'] },

    finalAmount: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['Assigned', 'InProgress', 'Completed'],
      default: 'Assigned',
      index: true,
    },
    completedAt: { type: Date }, // set when the influencer marks the work delivered
    // Payout tracking — admin marks paid; influencer sees the status.
    paymentStatus: { type: String, enum: ['pending', 'paid'], default: 'pending', index: true },
    paidAt: { type: Date },
    notes: { type: String, default: '' },
  },
  { timestamps: true, collection: 'influencer_assignments' }
);

assignmentSchema.index({ campaignId: 1, influencerId: 1 }, { unique: true });

module.exports = mongoose.model('InfluencerAssignment', assignmentSchema);
