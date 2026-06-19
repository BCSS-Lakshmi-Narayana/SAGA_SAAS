const mongoose = require('mongoose');

/**
 * InfluencerBid — an influencer's offer on a campaign auction. The declared stats
 * (followers/likes/comments the influencer claims they can deliver) and the amount
 * are returned ONLY on the super-admin endpoints; the portal never exposes one
 * influencer's bid to another.
 */
const bidSchema = new mongoose.Schema(
  {
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerCampaign', required: true, index: true },
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', required: true, index: true },
    amount: { type: Number, required: true },
    note: { type: String, default: '' },

    // Influencer-declared reach metrics (admin-only visibility).
    declaredFollowers: { type: Number, default: 0 },
    declaredLikes: { type: Number, default: 0 },
    declaredComments: { type: Number, default: 0 },

    status: {
      type: String,
      enum: ['Active', 'Awarded', 'Lost', 'Withdrawn'],
      default: 'Active',
      index: true,
    },
  },
  { timestamps: true, collection: 'influencer_bids' }
);

// One bid per influencer per campaign.
bidSchema.index({ campaignId: 1, influencerId: 1 }, { unique: true });

module.exports = mongoose.model('InfluencerBid', bidSchema);
