const fs = require('fs');
const Backup = require('../models/Backup');
const backupService = require('../services/backupService');
const logger = require('../utils/logger');

/**
 * Database backups for the Super Admin control center.
 *
 * A backup is requested, not performed, by the POST: dumping a database can take
 * minutes, which is longer than a browser or a proxy will hold a connection open.
 * The row is created as `running` and returned immediately, the archive is
 * written in the background, and the listing polls until the row settles. That
 * also means an interrupted process leaves rows claiming to be running — see
 * reconcileInterruptedBackups, called at boot.
 */

// Byte counts appear in messages the admin reads, so they are spelled the way
// the picker spells them rather than as a raw number.
const formatBytes = (bytes) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};

// Rows written before multi-database selection carry a single db_name; normalise
// both shapes to db_names so the client only ever handles one of them.
const namesOf = (doc) =>
  (doc.db_names?.length ? doc.db_names : [doc.db_name].filter(Boolean));

const shape = (doc) => ({
  id: doc.id,
  title: doc.title,
  description: doc.description,
  db_names: namesOf(doc),
  databases: doc.databases || [],
  file_name: doc.file_name,
  file_size: doc.file_size,
  collection_count: doc.collection_count,
  document_count: doc.document_count,
  status: doc.status,
  error: doc.error,
  created_by: doc.created_by,
  created_at: doc.created_at,
  completed_at: doc.completed_at,
});

// "DB backup 28-7-26" → "db-backup-28-7-26.zip", so a downloaded file is named
// after what the admin called it rather than after our internal storage name.
const downloadNameFor = (backup) => {
  const slug = String(backup.title || namesOf(backup)[0] || 'backup')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'backup'}.zip`;
};

/**
 * Runs the dump and settles the row. Never rejects: it is deliberately not
 * awaited by the request handler, and an unhandled rejection would take the
 * process down with it.
 */
const runBackup = async (backupId, dbNames, fileName) => {
  const filePath = backupService.resolveArchivePath(fileName);
  try {
    const stats = await backupService.createArchive(dbNames, filePath);
    await Backup.updateOne(
      { id: backupId },
      { $set: { ...stats, status: 'completed', completed_at: new Date(), error: '' } }
    );
  } catch (err) {
    logger.error('runBackup', err);
    // The partial archive is worthless and would otherwise sit in storage forever.
    await backupService.removeArchive(fileName).catch(() => {});
    await Backup.updateOne(
      { id: backupId },
      { $set: { status: 'failed', error: err.message || 'Backup failed', file_name: '', completed_at: new Date() } }
    ).catch((updateErr) => logger.error('runBackup:update', updateErr));
  }
};

/**
 * A `running` row can only be produced by a live dump in this process, so any
 * that survive a restart were killed mid-write. Marking them failed at boot keeps
 * the listing from showing a spinner that will never resolve.
 */
const reconcileInterruptedBackups = async () => {
  try {
    const stale = await Backup.find({ status: 'running' }).select('file_name').lean();
    if (!stale.length) return;
    await Promise.all(stale.map((b) => backupService.removeArchive(b.file_name).catch(() => {})));
    await Backup.updateMany(
      { status: 'running' },
      { $set: { status: 'failed', error: 'Interrupted — the server restarted while this backup was running.', file_name: '', completed_at: new Date() } }
    );
    console.log(`[backups] Marked ${stale.length} interrupted backup(s) as failed`);
  } catch (err) {
    logger.error('reconcileInterruptedBackups', err);
  }
};

/**
 * Validates a selection and kicks off a dump, returning the created row.
 *
 * Shared by the HTTP handler and the scheduler rather than living inside the
 * request handler: a scheduled backup has to obey exactly the same rules — the
 * size ceiling, the unknown-database check, one-dump-at-a-time — and the surest
 * way to keep two callers in step is to give them one implementation. Failures
 * come back as a status/message pair the HTTP layer can send verbatim and the
 * scheduler can record against the schedule.
 */
const startBackup = async ({ title, description = '', dbNames, createdBy = {}, scheduleId = null }) => {
  if (!title) return { ok: false, status: 400, message: 'Title is required' };
  if (!dbNames?.length) return { ok: false, status: 400, message: 'Select at least one database to back up' };

  // Checked against the live cluster listing rather than pattern-matched, so
  // only databases that actually exist can ever reach the dump.
  const selection = await backupService.validateSelection(dbNames);
  if (selection.unknown.length) {
    return {
      ok: false,
      status: 400,
      message: `Unknown database${selection.unknown.length > 1 ? 's' : ''}: ${selection.unknown.map((n) => `"${n}"`).join(', ')}`,
    };
  }

  // Enforced here and not only in the picker: the size ceiling is what stops a
  // selection from tying up the cluster and the disk for hours, so it has to
  // hold for any caller, not just the one that renders the checkboxes.
  if (!selection.withinLimit) {
    return {
      ok: false,
      status: 400,
      message: `That selection is ${formatBytes(selection.total)}, over the ${formatBytes(selection.limit)} limit for one backup. Back these databases up in smaller batches.`,
      total_bytes: selection.total,
      limit_bytes: selection.limit,
    };
  }

  // One dump at a time per database: two concurrent runs would compete for the
  // same cursors and give the admin two half-explained archives. A
  // multi-database request is blocked if ANY of its databases is already being
  // dumped, including as part of someone else's multi-database run.
  const inFlight = await Backup.findOne({
    status: 'running',
    $or: [{ db_names: { $in: dbNames } }, { db_name: { $in: dbNames } }],
  }).lean();
  if (inFlight) {
    const clash = namesOf(inFlight).filter((n) => dbNames.includes(n));
    return {
      ok: false,
      status: 409,
      message: `A backup of ${clash.map((n) => `"${n}"`).join(', ')} is already running`,
    };
  }

  const backup = await Backup.create({
    title,
    description,
    db_names: dbNames,
    status: 'running',
    schedule_id: scheduleId,
    created_by: createdBy,
  });

  backup.file_name = backupService.archiveNameFor(dbNames, backup.id);
  await backup.save();

  // Intentionally not awaited — see the note at the top of this file.
  runBackup(backup.id, dbNames, backup.file_name);

  return { ok: true, backup };
};

module.exports = {
  reconcileInterruptedBackups,
  startBackup,
  shapeBackup: shape,

  // Populates the "Backup Type" picker — every database on the cluster.
  getDatabases: async (req, res) => {
    try {
      const { databases, partial, reason } = await backupService.listDatabases();
      // The picker shows the running total against this, so it comes from the
      // server rather than being duplicated as a constant in the frontend.
      res.json({ ok: true, databases, partial, reason, max_total_bytes: backupService.maxTotalBytes() });
    } catch (error) {
      logger.error('getDatabases', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  getBackups: async (req, res) => {
    try {
      const backups = await Backup.find({}).sort({ created_at: -1 }).limit(200).lean();
      res.json({ ok: true, backups: backups.map(shape) });
    } catch (error) {
      logger.error('getBackups', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  createBackup: async (req, res) => {
    try {
      // Accepts either shape: db_names[] from the picker, db_name from anything
      // still speaking the single-database form.
      const requested = Array.isArray(req.body?.db_names)
        ? req.body.db_names
        : [req.body?.db_names || req.body?.db_name];

      const result = await startBackup({
        title: String(req.body?.title || '').trim(),
        description: String(req.body?.description || '').trim(),
        dbNames: [...new Set(requested.map((n) => String(n || '').trim()).filter(Boolean))],
        createdBy: {
          id: req.superAdmin?.id,
          email: req.superAdmin?.email,
          full_name: req.superAdmin?.full_name,
        },
      });

      if (!result.ok) {
        const { status, ok, ...body } = result;
        return res.status(status).json({ ok: false, ...body });
      }

      res.status(202).json({ ok: true, backup: shape(result.backup) });
    } catch (error) {
      logger.error('createBackup', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  downloadBackup: async (req, res) => {
    try {
      const backup = await Backup.findOne({ id: req.params.backupId }).lean();
      if (!backup) return res.status(404).json({ ok: false, message: 'Backup not found' });
      if (backup.status !== 'completed') {
        return res.status(409).json({ ok: false, message: `This backup is ${backup.status} — nothing to download yet` });
      }

      // locateArchive, not resolveArchivePath: a backup taken before the storage
      // directory was moved still lives in the old one and must remain
      // downloadable.
      const filePath = backupService.locateArchive(backup.file_name);
      if (!filePath) {
        return res.status(410).json({ ok: false, message: 'The archive file is no longer on the server' });
      }

      res.download(filePath, downloadNameFor(backup), (err) => {
        // Fires for client disconnects mid-transfer too; headers are already sent
        // by then, so this can only be logged, never turned into a response.
        if (err && !res.headersSent) {
          logger.error('downloadBackup', err);
          res.status(500).end();
        }
      });
    } catch (error) {
      logger.error('downloadBackup', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  deleteBackup: async (req, res) => {
    try {
      const backup = await Backup.findOne({ id: req.params.backupId });
      if (!backup) return res.status(404).json({ ok: false, message: 'Backup not found' });
      if (backup.status === 'running') {
        return res.status(409).json({ ok: false, message: 'This backup is still being written — wait for it to finish' });
      }

      // File first: a row without its archive is recoverable (delete it again), an
      // archive without its row is orphaned storage nobody can see or clean up.
      await backupService.removeArchive(backup.file_name);
      await Backup.deleteOne({ id: backup.id });

      res.json({ ok: true, message: 'Backup deleted' });
    } catch (error) {
      logger.error('deleteBackup', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },
};
