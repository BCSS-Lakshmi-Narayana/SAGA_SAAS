const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

/**
 * Candidate — a party candidate/leader monitored by a STATE‑party tenant (CM / MP / MLA / …).
 * Tenant‑scoped (tenant_id). Each candidate owns its OWN constituency‑geo and monitoring
 * identity; content/alerts/grievances are tagged with candidate_id so the dashboard can
 * filter everything per candidate. The `constituency` sub‑doc mirrors the tenant
 * `location_config` shape and is populated from mapReferenceService.resolveConstituency().
 */
const candidateSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, index: true },
    tenant_id: { type: String, required: true, index: true },

    name: { type: String, required: true, trim: true },
    photo_url: { type: String, default: '' },
    // cm = Chief Minister (whole state) | mp = Lok Sabha (a PC) | mla = Assembly (an AC)
    position: { type: String, enum: ['cm', 'mp', 'mla', 'mlc', 'minister', 'other'], default: 'mla' },
    party_name: { type: String, default: '' },
    aliases: { type: [String], default: [] },
    is_active: { type: Boolean, default: true },
    // Shows this candidate's photo/name/position in the dashboard header's small
    // "featured leaders" row. Off by default — a tenant can have many candidates
    // but the header only has room for a handful of highlighted leaders.
    is_featured: { type: Boolean, default: false },
    // Election result — lets a tenant track their own party's winners AND losers, plus
    // winning MLAs/MPs of OTHER parties (shown party‑wise on the dashboard).
    result: { type: String, enum: ['won', 'lost', 'contesting'], default: 'won' },

    // Resolved constituency geo (from the national map layer). CM = state‑wide (no
    // single constituency); MP = a PC covering several ACs; MLA = a single AC.
    constituency: {
      state_slug: { type: String },
      state_name: { type: String },
      constituency_level: { type: String, enum: ['state', 'pc', 'ac'], default: 'ac' },
      selected_constituency: { type: String },
      geojson_url: { type: String },
      districts: { type: [String], default: [] },
      assembly_segments: [{
        name: String,
        district: String,
        aliases: [String],
        villages: [String]
      }]
    },

    // Per‑candidate monitoring identity (keywords/handles specific to this candidate).
    monitoring: {
      default_keywords: { type: [String], default: [] },
      location_keywords: { type: [String], default: [] },
      social_handles: [{
        platform: String,   // x | facebook | instagram | youtube | telegram
        handle: String,
        url: String
      }]
    },

    created_by: { type: String, default: '' },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now }
  },
  { collection: 'candidates' }
);

candidateSchema.index({ tenant_id: 1, is_active: 1 });
candidateSchema.index({ tenant_id: 1, party_name: 1 });
candidateSchema.index({ tenant_id: 1, position: 1 });
candidateSchema.pre('save', function (next) { this.updated_at = new Date(); next(); });

module.exports = mongoose.model('Candidate', candidateSchema);
