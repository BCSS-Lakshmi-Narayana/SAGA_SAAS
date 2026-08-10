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
    // The creator's pitch — "why my profile fits this campaign".
    note: { type: String, default: '' },

    // The rest of the proposal. These used to be concatenated into `note` as
    // "Proposal Pitch: …\nExpected Timeline: …\n…" and unpacked with a regex on the way
    // back out, which lost everything after the first newline of a multi-line pitch and
    // could be hijacked by a pitch that happened to contain one of the labels. Stored
    // as their own fields now; bids written before this change are still unpacked
    // client-side for display (see unpackLegacyNote in the portal).
    timeline: { type: String, default: '' },
    portfolio: { type: String, default: '' },
    similarCampaigns: { type: String, default: '' },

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
