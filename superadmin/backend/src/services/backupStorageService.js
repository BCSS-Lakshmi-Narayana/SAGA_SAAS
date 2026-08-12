const storageService = require('./storageService');

/**
 * Backups as a consumer of platform storage.
 *
 * This used to own an S3 client and its own settings document. It now delegates
 * to storageService, which serves every module from one connection — so backups
 * are simply the first consumer rather than a special case, and the backup code
 * above it is unchanged.
 *
 * Kept as a named module rather than deleted because the backup controller's
 * intent reads better as "put this in backup storage" than as a generic upload
 * with a magic string, and because the module key lives in exactly one place.
 */
const MODULE_KEY = 'backups';

const isEnabled = (settings) => storageService.resolveModule(settings, MODULE_KEY).enabled;

const objectKeyFor = (settings, fileName) =>
  storageService.objectKeyFor(storageService.resolveModule(settings, MODULE_KEY), fileName);

const uploadArchive = async (filePath, fileName, preloaded = null) =>
  storageService.uploadFile(
    MODULE_KEY,
    { source: filePath, fileName, contentType: 'application/zip' },
    preloaded
  );

module.exports = {
  MODULE_KEY,
  DOWNLOAD_URL_TTL_SECONDS: storageService.DOWNLOAD_URL_TTL_SECONDS,
  isEnabled,
  objectKeyFor,
  uploadArchive,
  testConnection: storageService.testConnection,
  deleteObject: storageService.deleteObject,
  presignDownload: storageService.presignDownload,
  objectStatus: storageService.objectStatus,
  objectExists: storageService.objectExists,
};
