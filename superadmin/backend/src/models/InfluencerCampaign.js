const mongoose = require('mongoose');

// Uploaded content the client wants trended (image/video file) or a referenced asset.
const assetSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    type: { type: String, default: 'file' }, // image | video | file
    originalName: { type: String, default: '' },
  },
  { _id: false }
);

// Per-platform creative override, carried over from the tenant's Viral Campaign
// request. The client can brief each platform differently — a reel with one caption on
// Instagram, a tweet with another on X — and the creator who actually publishes has to
// be told which brief applies where. Without this the influencer only ever sees the
// shared caption/hashtags below. Platforms absent here fall back to that shared creative.
const platformContentSchema = new mongoose.Schema(
  {
    platform: { type: String, default: '' },    // Instagram | X | YouTube | Facebook
    title: { type: String, default: '' },       // blank = the override runs under the campaign title
    contentType: { type: String, default: '' }, // platform-appropriate format
    caption: { type: String, default: '' },
    hashtags: { type: [String], default: [] },
    assets: { type: [assetSchema], default: [] },
  },
  { _id: false }
);

/**
 * InfluencerCampaign — an auction the super admin runs on behalf of a client tenant
 * ("trend this topic / image / video"). Tenant-scoped via tenantId + tenantType so
 * all admin listings and analytics roll up per client. Created by the super admin;
 * approved influencers bid on it once it is Published.
 */
const campaignSchema = new mongoose.Schema(
  {
    // Client tenant this campaign belongs to (the saga tenant id + its type).
    tenantId: { type: String, required: true, index: true },
    tenantType: { type: String, enum: ['political', 'state', 'police'], required: true, index: true },
    tenantName: { type: String, default: '' }, // denormalized for display

    title: { type: String, required: true },
    description: { type: String, default: '' },
    mediaType: { type: String, enum: ['topic', 'image', 'video'], default: 'topic' },
    platforms: { type: [String], default: [] },
    assets: { type: [assetSchema], default: [] },
    caption: { type: String, default: '' },   // copy the influencer should post
    hashtags: { type: [String], default: [] },
    referenceUrls: { type: [String], default: [] },
    platformContent: { type: [platformContentSchema], default: [] },

    budgetMax: { type: Number, default: 0 },
    // How many posts the awarded creator owes. 0 means "not stated", in which case
    // everything that needs a number falls back to one post per platform.
    deliverablesCount: { type: Number, default: 0, min: 0 },
    deadline: { type: Date },
    biddingStart: { type: Date },
    biddingEnd: { type: Date },

    status: {
      type: String,
      enum: ['Draft', 'Published', 'Awarded', 'Completed', 'Cancelled'],
      default: 'Draft',
      index: true,
    },

    awardedBidIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'InfluencerBid', default: [] },
    awardedInfluencerIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Influencer', default: [] },

    createdBy: { type: String, default: '' }, // super admin id

    // Set by the automatic closure sweep when the campaign passes its expiry.
    closedAt: { type: Date },
    closureReason: { type: String, default: '' },
    autoClosed: { type: Boolean, default: false },

    // Set when the campaign originated from a tenant's Viral Campaign request.
    offerType: { type: String, enum: ['auction', 'fixed'], default: 'auction' },
    fixedAmount: { type: Number, default: 0 }, // payout when offerType === 'fixed'
    targetReach: { type: Number, default: 0 },
    sourceType: { type: String, enum: ['political', 'state', 'police'] }, // which saga the request came from
    sourceRequestId: { type: String }, // the saga ViralCampaign.id (back-link)
  },
  { timestamps: true, collection: 'influencer_campaigns' }
);

module.exports = mongoose.model('InfluencerCampaign', campaignSchema);
