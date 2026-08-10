const mongoose = require('mongoose');

/**
 * AutoApprovalConfig — a SINGLE, super-admin-owned document that drives automatic
 * approval of tenant viral-campaign requests. When `enabled` is false the whole
 * feature is inert and every request is approved/rejected by hand exactly as before.
 *
 * Each criterion is OPTIONAL: a 0 / empty-array value means "don't enforce this rule".
 * A request auto-approves only when it passes EVERY enforced rule. The thresholds are
 * fully editable from the UI, and every change is stamped into `history` for audit.
 */
const criteriaSchema = new mongoose.Schema(
    {
        budgetMin: { type: Number, default: 0 },            // requested budget must be >= (0 = off)
        budgetMax: { type: Number, default: 0 },            // requested budget must be <= (0 = off)
        minTargetReach: { type: Number, default: 0 },       // target reach must be >= (0 = off)
        allowedPlatforms: { type: [String], default: [] },  // every requested platform must be in here (empty = any)
        allowedContentTypes: { type: [String], default: [] }, // content_type must be in here (empty = any)
        requireMedia: { type: Boolean, default: false },    // at least one media asset attached
        requireCaption: { type: Boolean, default: false },  // caption must be non-empty
        allowedTenantTypes: { type: [String], default: [] }, // political|state|police (empty = any)
        tenantScope: { type: String, enum: ['all', 'allowlist'], default: 'all' },
        tenantAllowlist: { type: [String], default: [] },   // tenant_ids auto-approval may act on
    },
    { _id: false },
);

const historySchema = new mongoose.Schema(
    {
        action: { type: String, default: 'updated' }, // updated | enabled | disabled
        by: { type: String, default: '' },
        note: { type: String, default: '' },
        at: { type: Date, default: Date.now },
    },
    { _id: false },
);

const schema = new mongoose.Schema(
    {
        // Fixed key keeps this a singleton — only one config row ever exists.
        key: { type: String, default: 'singleton', unique: true, index: true },
        enabled: { type: Boolean, default: false },
        // How auto-approved auctions are set up. 'auction' = open bidding (default),
        // 'fixed' = a fixed payout equal to the requested budget.
        offerType: { type: String, enum: ['auction', 'fixed'], default: 'auction' },
        criteria: { type: criteriaSchema, default: () => ({}) },
        updated_by: { type: String, default: '' },
        updated_at: { type: Date, default: Date.now },
        // Running totals for a bit of visibility on the dashboard.
        total_auto_approved: { type: Number, default: 0 },
        last_run_at: { type: Date },
        history: { type: [historySchema], default: [] },
    },
    { collection: 'auto_approval_config', timestamps: true },
);

// Always work with the one-and-only config document.
schema.statics.getSingleton = async function getSingleton() {
    let doc = await this.findOne({ key: 'singleton' });
    if (!doc) doc = await this.create({ key: 'singleton' });
    return doc;
};

module.exports = mongoose.model('AutoApprovalConfig', schema);