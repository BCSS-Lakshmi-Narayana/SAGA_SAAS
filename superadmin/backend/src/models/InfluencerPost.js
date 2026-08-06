const mongoose = require('mongoose');

/**
 * InfluencerPost — a single post an influencer made for an assignment, with manually
 * entered performance counts (likes / comments / reach). tenantId + tenantType are
 * denormalized from the campaign so the admin Performance analytics can group per
 * client / platform without an extra join.
 */
const postSchema = new mongoose.Schema(
  {
    assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerAssignment', required: true, index: true },
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'InfluencerCampaign', required: true, index: true },
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', required: true, index: true },

    tenantId: { type: String, index: true },
    tenantType: { type: String, enum: ['political', 'state', 'police'] },

    platform: { type: String, default: '' },
    postUrl: { type: String, default: '' },
    caption: { type: String, default: '' },

    likes: { type: Number, default: 0 },
    comments: { type: Number, default: 0 },
    reach: { type: Number, default: 0 },
    views: { type: Number, default: 0 },
    shares: { type: Number, default: 0 },

    // Proof screenshot + how the numbers above were obtained. 'ocr' = auto-extracted
    // by PaddleOCR and submitted unchanged, 'ocr_edited' = OCR pre-filled then the
    // influencer corrected a value, 'manual' = typed in with no screenshot.
    screenshotUrl: { type: String, default: '' },
    metricsSource: { type: String, enum: ['manual', 'ocr', 'ocr_edited'], default: 'manual' },
    ocrText: { type: String, default: '' },

    postedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: 'influencer_posts' }
);

module.exports = mongoose.model('InfluencerPost', postSchema);
