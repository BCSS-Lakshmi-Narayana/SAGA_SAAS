const mongoose = require('mongoose');

const tenantModel = require('./tenantModel');
/**
 * Booth
 * ─────────────────────────────────────────────────────────────────────
 * One document per polling station (part) of a constituency, per tenant.
 * This is the ECI summary row (`<seat>.summary.json`) plus the metrics we
 * derive once at import time from that booth's full voter roll.
 *
 * Deliberately NOT an enum on the constituency: the seat comes from the
 * tenant's own Candidate.constituency.selected_constituency, so any tenant
 * can hold any seat. `constituency_key` is the normalized form.
 *
 * `import_id` stages a roll: rows are written under a pending import and only
 * become visible when Candidate.booth_data.active_import_id is flipped to it.
 * That makes a re-import atomic and zero-downtime.
 */
const boothSchema = new mongoose.Schema(
  {
    tenant_id: { type: String, required: true, index: true },
    constituency_key: { type: String, required: true },
    constituency_name: { type: String, default: '' },
    import_id: { type: String, required: true },
    // Denormalized from the import so a seat's years can be listed, and two
    // years compared, without joining back to booth_roll_imports on every read.
    // Deliberately NOT copied onto Voter: those rows are only ever reached via
    // import_id, so per-year tagging there would cost ~220k fields per roll for
    // no query it enables.
    roll_year: { type: Number, default: null },

    part: { type: Number, required: true },
    locality: { type: String, default: '' },
    polling_station: { type: String, default: '' },

    electors_male: { type: Number, default: 0 },
    electors_female: { type: Number, default: 0 },
    electors_total: { type: Number, default: 0 },
    electors_third_gender: { type: Number, default: 0 },
    electors_unclassified: { type: Number, default: 0 },

    // Precomputed from the roll at import: gender counts, age brackets,
    // avg/median age, household spread, sex ratio. Saves rescanning ~900 rows
    // on every drill-down request.
    metrics: { type: mongoose.Schema.Types.Mixed, default: null },
    // Voters actually stored for this part (0 when the summary row was
    // uploaded without its N.json file).
    voter_count: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'booths' }
);

// A part appears exactly once per (tenant, seat, import). Safe to make unique —
// unlike voter_id, which repeats in the ECI source data.
boothSchema.index(
  { tenant_id: 1, constituency_key: 1, import_id: 1, part: 1 },
  { unique: true }
);
// Year-over-year reads: "which years does this seat have?" and the per-part
// join when diffing two rolls.
boothSchema.index({ tenant_id: 1, constituency_key: 1, roll_year: 1, part: 1 });

module.exports = tenantModel('Booth', boothSchema);