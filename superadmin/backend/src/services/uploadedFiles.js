const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const StoredFile = require('../models/StoredFile');
const storageService = require('./storageService');
const logger = require('../utils/logger');

/**
 * The bridge between "multer wrote a file to disk" and platform storage.
 *
 * Every upload route in the influencer module does the same three things: take a
 * file, put it somewhere, and hand back a `/uploads/...` path. This puts the
 * "somewhere" in one place, so a module can be switched to S3 from the Storage
 * screen without each route learning about buckets.
 *
 * Nothing here throws. A bucket that is briefly unreachable must not fail an
 * upload the user just made — the file is already safely on disk, and the worst
 * acceptable outcome is that it stays there.
 */

const PUBLIC_ROOT = path.join(__dirname, '../../public');

/**
 * Moves one already-written file into the module's bucket, if that module is
 * switched on.
 *
 * The local copy is deleted only after the upload is confirmed, and only when
 * the module is set to move rather than copy — losing a creator's ID document to
 * a half-finished upload is far worse than keeping a redundant copy.
 *
 * Returns the public url either way, so callers read the same line whether or
 * not S3 is involved.
 */
const offload = async (moduleKey, file, url) => {
  if (!file || !url) return url;

  try {
    const result = await storageService.uploadFile(moduleKey, {
      source: file.path,
      fileName: file.filename,
      contentType: file.mimetype,
    });

    // 'storage-disabled' is the normal case for a module nobody has switched on.
    // It is a configuration, not a fault, and the file stays on disk.
    if (!result.uploaded) {
      if (result.reason && result.reason !== 'storage-disabled') {
        logger.error(`uploadedFiles:${moduleKey}`, new Error(result.reason));
      }
      return url;
    }

    await StoredFile.findOneAndUpdate(
      { url },
      {
        $set: {
          url,
          module_key: moduleKey,
          bucket: result.bucket,
          key: result.key,
          region: result.region || '',
          endpoint: result.endpoint || '',
          content_type: file.mimetype || '',
          size: file.size || 0,
          original_name: file.originalname || '',
          local_removed: !!result.deleteLocal,
        },
      },
      { upsert: true, new: true }
    );

    // Recorded before the delete, never after: a file removed from disk with no
    // record of where it went is simply lost.
    if (result.deleteLocal) await fsp.rm(file.path, { force: true }).catch(() => {});
  } catch (err) {
    logger.error(`uploadedFiles:${moduleKey}`, err);
  }

  return url;
};

// The multi-file routes (campaign assets, viral request media) upload in
// parallel — they are independent objects and a 10-file post should not take ten
// round trips end to end.
const offloadMany = async (moduleKey, files, urlFor) =>
  Promise.all((files || []).map((f) => offload(moduleKey, f, urlFor(f))));

/**
 * Forgets a file: the object in the bucket and the record of it.
 *
 * Called from the same places that already unlink the local copy, so deleting a
 * document or a campaign asset removes every copy rather than leaving one behind
 * in storage that nothing can see or clean up.
 */
const remove = async (url) => {
  if (!url) return { ok: true, skipped: true };
  try {
    const record = await StoredFile.findOne({ url });
    if (!record) return { ok: true, skipped: true };

    const location = (record.region || record.endpoint)
      ? { region: record.region, endpoint: record.endpoint }
      : null;
    const removed = await storageService.deleteObject(record.bucket, record.key, null, location);

    // The record goes either way: keeping it would make the file look retrievable
    // when it is not, and the object is named in the log for manual cleanup.
    await StoredFile.deleteOne({ _id: record._id });
    if (!removed.ok) logger.error('uploadedFiles:remove', new Error(`${record.key}: ${removed.message}`));
    return removed;
  } catch (err) {
    logger.error('uploadedFiles:remove', err);
    return { ok: false, message: err.message };
  }
};

// Where a public path lives on this server. basename-only join, so a crafted
// path cannot climb out of the uploads directory.
const localPathFor = (url) => {
  const relative = String(url || '').replace(/^\/+/, '');
  if (!relative.startsWith('uploads/')) return null;
  const resolved = path.resolve(PUBLIC_ROOT, relative);
  return resolved.startsWith(path.resolve(PUBLIC_ROOT, 'uploads')) ? resolved : null;
};

const existsLocally = (url) => {
  const p = localPathFor(url);
  return !!p && fs.existsSync(p);
};

module.exports = { offload, offloadMany, remove, localPathFor, existsLocally };
