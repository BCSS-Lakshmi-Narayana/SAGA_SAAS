const mongoose = require('mongoose');

/**
 * Super-Admin Tenant MIRROR.
 *
 * The authoritative tenant record (and everything the tenant app reads) lives in
 * each Saga backend's own database. This collection is a synced copy kept in the
 * Super Admin database so the orchestrator has its own persistent record of every
 * tenant it has provisioned — including the political_config / police_config and
 * branding entered at creation time. It is written on create/update/delete; the
 * Saga DB remains the source of truth the tenant application reads from.
 */
const tenantMirrorSchema = new mongoose.Schema(
  {
    // Tenant UUID as assigned by the Saga backend (the link between both DBs).
    id: { type: String, required: true, unique: true, index: true },
    slug: { type: String, index: true },
    type: { type: String, enum: ['political', 'police', 'state'], required: true, index: true },
    name: { type: String },
    status: { type: String },
    plan: { type: String },

    client_name: { type: String },
    client_email: { type: String },
    client_phone: { type: String },

    // Stored loosely (Mixed) so the mirror never rejects a shape the Saga accepts.
    branding: { type: mongoose.Schema.Types.Mixed, default: {} },
    political_config: { type: mongoose.Schema.Types.Mixed, default: {} },
    police_config: { type: mongoose.Schema.Types.Mixed, default: {} },
    state_config: { type: mongoose.Schema.Types.Mixed, default: {} },
    location_config: { type: mongoose.Schema.Types.Mixed, default: {} },
    ai_config: { type: mongoose.Schema.Types.Mixed, default: {} },

    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now },
    synced_at: { type: Date, default: Date.now }
  },
  { minimize: false }
);

module.exports = mongoose.model('Tenant', tenantMirrorSchema);
