const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const viralCampaignSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    tenant_id: { type: String, required: true, index: true },
    type: { type: String, enum: ['political', 'police'] },
    requested_by: String,
    title: String,
    description: String,
    content_url: String,
    content_type: { type: String, enum: ['post', 'video', 'reel', 'story'] },
    target_platforms: [String],
    target_reach: Number,
    budget: Number,
    deadline: Date,
    status: { 
      type: String, 
      enum: ['pending', 'open', 'assigned', 'in_progress', 'completed', 'cancelled'], 
      default: 'pending' 
    },
    assigned_influencer_id: String,
    influencer_accepted_at: Date,
    results: {
      actual_reach: Number,
      impressions: Number,
      engagement_rate: Number,
      completed_at: Date
    },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now }
  },
  { collection: 'viralcampaigns' }
);

viralCampaignSchema.pre('save', function (next) {
  this.updated_at = Date.now();
  next();
});

module.exports = mongoose.model('ViralCampaign', viralCampaignSchema);
