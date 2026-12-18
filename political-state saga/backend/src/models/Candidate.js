const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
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
    // Stance-roster key this candidate is derived from (services/rosterCandidateSync.js).
    // Null = entered by hand on the Candidates page.
    roster_key: { type: String, default: null },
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
      // The assembly seat the leader personally holds. A CM's SCOPE is the whole
      // state, but they still represent one AC — this records which, so their
      // profile can open on their own seat before widening to the state.
      // Empty for pc/ac levels, where selected_constituency already is the seat.
      home_constituency: { type: String, default: '' },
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

    // Verified voter/booth reference data for THIS candidate's constituency,
    // stored in the exact JSON shape AP.Blura.Saga serves (so a tenant can paste
    // it in as-is). Tenant isolation is automatic — this lives on the
    // tenant‑scoped Candidate document, so one tenant never sees another's data.
    //   voter_profile: full demographic/election record (electors_male/female/
    //     other/total, socio_economic, mla bio, election_2024, …).
    //   booth_data.booths[]: { part, locality, polling_station, electors_male,
    //     electors_female, electors_total, electors_third_gender,
    //     electors_unclassified }; total_booths is the official booth count for
    //     coverage reporting (defaults to booths.length).
    //   booth_data.active_import_id: points at the live BoothRollImport. The
    //     full voter roll (~250k rows/seat) is far too large for this document,
    //     so it lives in the `booths` / `booth_voters` collections and every
    //     read filters on this id. Flipping it is what makes an import go live.
    voter_profile: { type: mongoose.Schema.Types.Mixed, default: null },
    booth_data: {
      booths: { type: [mongoose.Schema.Types.Mixed], default: [] },
      total_booths: { type: Number, default: 0 },
      active_import_id: { type: String, default: null },
      imported_at: { type: Date, default: null }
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
candidateSchema.index({ tenant_id: 1, roster_key: 1 });
candidateSchema.pre('save', function (next) { this.updated_at = new Date(); next(); });

module.exports = tenantModel('Candidate', candidateSchema);