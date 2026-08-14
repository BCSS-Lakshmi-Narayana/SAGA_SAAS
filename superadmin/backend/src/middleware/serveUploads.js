const StoredFile = require('../models/StoredFile');
const storageService = require('../services/storageService');
const uploadedFiles = require('../services/uploadedFiles');
const logger = require('../utils/logger');

/**
 * Serves an uploaded file that is no longer on this server.
 *
 * Sits in front of express.static on /uploads. If the file is still on disk this
 * does nothing and static serves it as it always has — so every file uploaded
 * before a module moved to S3 keeps working, and so does every module still set
 * to keep a local copy.
 *
 * Only when the file is absent does it look up where the bytes went and redirect
 * to a short-lived signed link. The redirect is what keeps the stored paths
 * unchanged: campaigns, documents and chat messages all still reference
 * `/uploads/...`, and nothing in the database or the UI had to be rewritten.
 *
 * A signed redirect rather than streaming the object through this server: the
 * alternative puts every byte of every image and video through the application.
 */
const serveUploads = async (req, res, next) => {
  // Only ever GET/HEAD; anything else is not ours to answer.
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();

  const url = `/uploads${decodeURIComponent(req.path)}`;

  // On disk — let express.static do its job, including range requests, caching
  // headers and everything else it handles better than this would.
  if (uploadedFiles.existsLocally(url)) return next();

  try {
    const record = await StoredFile.findOne({ url }).lean();
    if (!record) return next(); // genuinely missing — static will 404 it

    const location = (record.region || record.endpoint)
      ? { region: record.region, endpoint: record.endpoint }
      : null;

    const link = await storageService.presignDownload(
      record.bucket,
      record.key,
      // No filename: these are images and PDFs meant to render in the page, not
      // to download. Forcing an attachment disposition would break every <img>.
      null,
      null,
      location
    );

    // 302, not 301: the link expires, and a permanent redirect would be cached
    // by the browser long after the signature stopped working.
    return res.redirect(302, link);
  } catch (err) {
    logger.error('serveUploads', err);
    return next();
  }
};

module.exports = serveUploads;
