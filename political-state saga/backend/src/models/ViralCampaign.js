const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const viralCampaignSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    tenant_id: { type: String, required: true, index: true },
    type: { type: String, enum: ['political', 'police'] },
    requested_by: String,
    // ── Audit / tracking ──────────────────────────────────────────────────────
    // Who raised the request and from where (a tenant user, or a Super Admin acting
    // on the tenant's behalf), who approved/rejected it and when, plus a full
    // chronological trail. Populated by both the tenant app and the Super Admin.
    created_by: String,
    created_by_role: { type: String, enum: ['tenant', 'superadmin'], default: 'tenant' },
    approved_by: String,
    approved_at: Date,
    rejected_by: String,
    rejected_at: Date,
    history: {
      type: [{
        action: { type: String },            // created | approved | rejected | sent_to_auction | cancelled | edited
        by: { type: String, default: '' },   // actor name/email
        role: { type: String, default: '' }, // tenant | superadmin
        note: { type: String, default: '' }, // e.g. rejection reason / budget
        at: { type: Date, default: Date.now },
      }],
      default: [],
    },
    title: String,
    description: String,          // internal brief / context for the reviewer
    content_url: String,          // legacy single reference URL (kept for back-compat)
    content_type: { type: String, enum: ['post', 'video', 'reel', 'story', 'tweet', 'short', 'image', 'audio', 'text'] },
    // ── Shared creative (the default handed to influencers for every platform) ──
    caption: { type: String, default: '' },        // the actual copy to post
    hashtags: { type: [String], default: [] },
    media: {                                        // uploaded (S3) or linked assets
      type: [{
        url: String,
        kind: { type: String, enum: ['image', 'video', 'audio', 'document', 'link'], default: 'link' },
        name: { type: String, default: '' },
      }],
      default: [],
    },
    // ── Optional per-platform overrides ── only the platforms the tenant tailors
    // appear here; the rest fall back to the shared creative above.
    platform_content: {
      type: [{
        platform: String,                            // Instagram | X | YouTube | Facebook
        // Optional: a platform whose angle differs from the campaign's can name
        // itself here. Left blank, the override simply runs under the campaign title.
        title: { type: String, default: '' },
        content_type: { type: String, default: '' }, // platform-appropriate format
        caption: { type: String, default: '' },
        hashtags: { type: [String], default: [] },
        media: {
          type: [{ url: String, kind: String, name: String }],
          default: [],
        },
      }],
      default: [],
    },
    target_platforms: [String],
    target_reach: Number,
    budget: Number,            // budget requested by the tenant
    location: String,          // optional geographic targeting the tenant wants
    deadline: Date,
    status: {
      type: String,
      enum: ['pending', 'open', 'assigned', 'in_progress', 'completed', 'cancelled', 'rejected'],
      default: 'pending'
    },
    // Super-admin review fields (set when the request is validated → auction).
    offer_type: { type: String, enum: ['auction', 'fixed'], default: 'auction' },
    approved_budget: Number,   // money the super admin sets (may differ from requested)
    approved_target_reach: Number, // reach the super admin actually approved (may differ from target_reach)
    approved_deadline: Date,   // deadline the super admin actually set (may differ from deadline)
    fixed_amount: Number,      // payout when offer_type === 'fixed'
    linked_campaign_id: String,// the Super Admin InfluencerCampaign _id once in auction
    rejection_reason: String,
    assigned_influencer_id: String,
    influencer_accepted_at: Date,
    results: {
      posts: Number,
      reach: Number,
      likes: Number,
      comments: Number,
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

module.exports = tenantModel('ViralCampaign', viralCampaignSchema);