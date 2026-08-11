const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

/**
 * A database snapshot taken from the Super Admin control center.
 *
 * The document is only the *record* of a backup — the data itself lives in a zip
 * on disk under storage/backups (see services/backupService). The two are kept in
 * step by deleteBackup, which removes the file first and the row second, so a row
 * never advertises an archive that isn't there.
 */
const backupSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    // Which databases were dumped. Stored as plain names rather than references
    // because a tenant DB can be dropped while its backups stay meaningful.
    db_names: { type: [String], default: [], index: true },

    // Superseded by db_names. Kept declared, and read as a fallback, so rows
    // written before multi-database selection still load and display.
    db_name: { type: String },

    // Per-database totals, so the listing can break a multi-database archive down
    // without anyone having to open the zip.
    databases: {
      type: [{ _id: false, name: String, collection_count: Number, document_count: Number }],
      default: [],
    },

    // Basename only — the storage directory is resolved at read time so moving the
    // folder (or restoring these rows on another host) doesn't invalidate them.
    file_name: { type: String, default: '' },
    file_size: { type: Number, default: 0 },

    collection_count: { type: Number, default: 0 },
    document_count: { type: Number, default: 0 },

    // running → the archive is still being written; the listing polls until this
    // settles. failed rows keep `error` so the admin can see why without the log.
    status: { type: String, enum: ['running', 'completed', 'failed'], default: 'running', index: true },
    error: { type: String, default: '' },

    // Set when a schedule produced this backup rather than a person. Drives the
    // per-schedule retention sweep, which must only ever prune its own runs.
    schedule_id: { type: String, default: null, index: true },

    created_by: {
      id: String,
      email: String,
      full_name: String,
    },

    created_at: { type: Date, default: Date.now },
    completed_at: Date,
  },
  { collection: 'backups' }
);

backupSchema.index({ created_at: -1 });

module.exports = mongoose.model('Backup', backupSchema);
