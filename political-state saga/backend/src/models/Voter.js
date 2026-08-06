const mongoose = require('mongoose');

const tenantModel = require('./tenantModel');
/**
 * Voter
 * ─────────────────────────────────────────────────────────────────────
 * One document per elector, per booth, per tenant. A constituency is ~250k
 * rows (Kuppam 219,284 / Mangalagiri 292,824) so this can never live on the
 * Candidate document — 16MB BSON limit.
 *
 * Constraints deliberately kept loose, because the ECI Final Roll export is
 * dirty and validated against real data:
 *   - voter_id is NOT unique  → 7,925 rows in Kuppam alone repeat a voter_id
 *     (and a global unique index would stop one tenant importing a seat that
 *     shares any id with another tenant's).
 *   - voter_id is NOT required → 2,027 Kuppam rows have "".
 *   - name is NOT required     → 1,925 Kuppam rows have "".
 *   - age is nullable          → 6,780 Kuppam rows are null.
 *   - gender has NO enum       → source contains both "Others" and "Other";
 *     it is normalized on the way in instead of rejected at the DB layer.
 *
 * No `timestamps`: two Date fields x 250k docs is pure overhead on rows that
 * never change after import.
 */
const voterSchema = new mongoose.Schema(
  {
    tenant_id: { type: String, required: true, index: true },
    constituency_key: { type: String, required: true },
    import_id: { type: String, required: true },
    part: { type: Number, required: true },

    sl: { type: Number, default: null },
    voter_id: { type: String, default: '' },
    name: { type: String, default: '' },
    name_lc: { type: String, default: '' },
    relation: { type: String, default: '' },
    relation_lc: { type: String, default: '' },
    house_no: { type: String, default: '' },
    house_no_lc: { type: String, default: '' },
    age: { type: Number, default: null },
    gender: { type: String, default: 'Unknown' },
  },
  { collection: 'booth_voters' }
);

// Primary read path: one booth's roll in serial order. The equality prefix
// narrows to ~900 docs before any search filter runs.
voterSchema.index({ tenant_id: 1, constituency_key: 1, import_id: 1, part: 1, sl: 1 });
// Direct lookup / cross-booth id search.
voterSchema.index({ tenant_id: 1, constituency_key: 1, import_id: 1, voter_id: 1 });

module.exports = tenantModel('Voter', voterSchema);