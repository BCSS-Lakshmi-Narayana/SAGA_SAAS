const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
/**
 * BoothRollImport
 * ─────────────────────────────────────────────────────────────────────
 * A staged upload of one constituency's ECI roll: the summary file defines
 * `expected_parts`, then the N.json part files arrive in batches. Nothing is
 * visible to the tenant app until `commit`, which flips
 * Candidate.booth_data.active_import_id to this session's id.
 *
 * Kept small: the per-part metrics live here only until commit merges them
 * into the Booth documents.
 */
const boothRollImportSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true },
    tenant_id: { type: String, required: true, index: true },

    candidate_id: { type: String, default: null },
    constituency_key: { type: String, required: true },
    constituency_name: { type: String, default: '' },

    // Which electoral roll this is. NOT derivable from the upload — the ECI
    // export carries no year once flattened to part/locality/electors — so it is
    // captured from the operator at import time. null on rolls imported before
    // this field existed; those display as "year not recorded" until set.
    roll_year: { type: Number, default: null },
    // Free-text qualifier, e.g. "Final Roll" / "SSR" / "Draft". Optional.
    roll_label: { type: String, default: '' },

    // staging  → parts still arriving
    // committed → live (active_import_id points here)
    // aborted   → cancelled, rows swept
    status: {
      type: String,
      enum: ['staging', 'committed', 'aborted'],
      default: 'staging',
      index: true,
    },

    // Part numbers from the summary file. NOT assumed contiguous — Kuppam
    // skips 43, Mangalagiri skips 285.
    expected_parts: { type: [Number], default: [] },
    received_parts: { type: [Number], default: [] },

    // The uploaded summary rows, verbatim. Merged with per-part metrics into
    // Booth documents at commit.
    summary: { type: [mongoose.Schema.Types.Mixed], default: [] },
    metrics_by_part: { type: mongoose.Schema.Types.Mixed, default: {} },

    voters_staged: { type: Number, default: 0 },
    rejected: { type: [mongoose.Schema.Types.Mixed], default: [] },

    created_by: { type: String, default: 'super-admin' },
    created_at: { type: Date, default: Date.now },
    committed_at: { type: Date, default: null },
  },
  { collection: 'booth_roll_imports' }
);

boothRollImportSchema.index({ tenant_id: 1, constituency_key: 1, status: 1 });
// Rolls are retained per YEAR, so the live roll for a seat is looked up by
// (seat, year) — re-importing 2025 supersedes only 2025, never 2024.
boothRollImportSchema.index({ tenant_id: 1, constituency_key: 1, roll_year: 1, status: 1 });
// Sweep abandoned sessions: a closed browser tab would otherwise leave
// ~15k orphan voter rows per batch that landed.
boothRollImportSchema.index({ status: 1, created_at: 1 });

module.exports = tenantModel('BoothRollImport', boothRollImportSchema);