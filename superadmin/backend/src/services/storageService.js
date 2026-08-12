const fs = require('fs');
const path = require('path');
const {
  S3Client, HeadBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand,
} = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const StorageSetting = require('../models/StorageSetting');
const { storageModule } = require('../config/storageModules');
const secretBox = require('../utils/secretBox');
const logger = require('../utils/logger');

/**
 * Platform file storage.
 *
 * One S3 connection, shared by every module that wants it, switched on per
 * module. A consumer calls uploadFile('<module key>', …) and gets back either
 * "it went to the bucket, here is the key" or "storage is off for you, keep it
 * locally" — it never has to know whether S3 is configured, which bucket, or
 * with whose credentials.
 *
 * Nothing here throws on a storage failure. Losing a file because a bucket was
 * briefly unreachable would be far worse than keeping it on disk and saying so,
 * and every caller's sensible response is the same: keep the local copy.
 *
 * Every entry point also accepts a pre-loaded settings object, so callers that
 * already hold one skip a read and the module can be exercised without a
 * database in the picture.
 */

// Signed links are handed to a browser for a possibly multi-gigabyte download.
// Long enough to finish a slow one, short enough that a leaked link is not a
// standing key to the object.
const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

const getSettings = () => StorageSetting.getSettings();

/**
 * What a module's storage actually resolves to: whether it is on, and which
 * folder of the platform bucket it writes to. Falls back to the module's
 * registered default prefix, so a half-filled configuration still behaves
 * predictably.
 *
 * The bucket is always the platform one — a module chooses its folder, never its
 * bucket.
 */
const resolveModule = (settings, moduleKey) => {
  const registered = storageModule(moduleKey);
  const configured = settings?.modules?.get?.(moduleKey) || settings?.modules?.[moduleKey] || {};
  const bucket = (settings?.bucket || '').trim();

  return {
    key: moduleKey,
    known: !!registered,
    enabled: settings?.provider === 's3' && !!configured.enabled && !!bucket,
    bucket,
    prefix: (configured.prefix ?? registered?.default_prefix ?? moduleKey).replace(/^\/+|\/+$/g, ''),
    deleteLocal: !!configured.delete_local_after_upload,
  };
};

const isEnabled = async (moduleKey, preloaded = null) =>
  resolveModule(preloaded || await getSettings(), moduleKey).enabled;

/**
 * Builds a client. With no access key configured the credentials field is left
 * off entirely so the SDK falls back to its default chain — environment, shared
 * config, and on EC2 the instance role. That last one is the right way to run
 * this in production: no long-lived key is stored anywhere at all.
 */
const clientFor = (settings, location = null) => {
  const accessKeyId = settings.access_key_id?.trim();
  const secretAccessKey = secretBox.decrypt(settings.secret_access_key);

  // Credentials always come from the current settings — old secrets are gone the
  // moment they are rotated and there is nothing to fall back to. But WHERE an
  // object lives is a property of the object, so an existing record can carry its
  // own region and endpoint and still be reached after the platform has been
  // pointed at a different bucket.
  const region = location?.region?.trim() || settings.region || 'ap-south-1';
  const endpoint = (location?.endpoint ?? settings.endpoint)?.trim();

  const config = { region };
  if (accessKeyId && secretAccessKey) config.credentials = { accessKeyId, secretAccessKey };
  if (endpoint) {
    config.endpoint = endpoint;
    // S3-compatible services usually address buckets by path rather than by
    // subdomain; without this the SDK builds a hostname they won't answer.
    config.forcePathStyle = settings.force_path_style !== false;
  }
  return new S3Client(config);
};

/**
 * Turns an SDK error into something an operator can act on.
 *
 * The SDK's own names for these are opaque — "UnknownError" for a 403 is the
 * worst of them — and the difference between "this object is gone" and "these
 * credentials cannot see it" is exactly the difference between deleting a record
 * safely and losing track of a file that still exists and still costs money.
 */
const describeS3Error = (err, { bucket = '', region = '' } = {}) => {
  const code = err?.name || err?.Code || '';
  const status = err?.$metadata?.httpStatusCode;
  const raw = err?.message || 'Could not reach the bucket';

  if (code === 'NoSuchKey' || code === 'NotFound' || status === 404) {
    return { kind: 'missing', message: `Not found in "${bucket}"${region ? ` (${region})` : ''}.` };
  }
  if (code === 'Forbidden' || code === 'AccessDenied' || status === 403 || /UnknownError/i.test(code)) {
    return {
      kind: 'denied',
      message: `Access to "${bucket}" was denied. The stored credentials may have been rotated, `
        + 'or they may not have rights on this bucket.',
    };
  }
  if (code === 'CredentialsProviderError') {
    return { kind: 'denied', message: 'No credentials found. Enter an access key, or run on an instance with a role attached.' };
  }
  if (code === 'PermanentRedirect' || status === 301) {
    return { kind: 'unreachable', message: `Bucket "${bucket}" is not in region ${region}. Its region has changed, or was never recorded.` };
  }
  if (/getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT/i.test(raw)) {
    return { kind: 'unreachable', message: `Could not reach storage for region "${region}". Check the region or endpoint.` };
  }
  return { kind: 'unreachable', message: raw };
};

// "influencer-docs/2026/08/<name>" — dated folders so a lifecycle rule can
// expire by age and a human can find a month's worth.
const objectKeyFor = (resolved, fileName) => {
  const now = new Date();
  const datePath = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  // basename, always: a crafted name must not be able to write outside the
  // module's own prefix.
  return [resolved.prefix, datePath, path.basename(String(fileName))].filter(Boolean).join('/');
};

/**
 * Checks the bucket exists and the credentials reach it. Run from the settings
 * screen before saving, because the alternative is discovering a typo when an
 * unattended job fails and the local copy has already been cleaned up.
 */
const testConnection = async (settings) => {
  if (!settings?.bucket) return { ok: false, message: 'Enter a bucket name first.' };

  let client;
  try {
    client = clientFor(settings);
    await client.send(new HeadBucketCommand({ Bucket: settings.bucket }));
    const via = settings.access_key_id?.trim() ? 'the configured access key' : 'the instance role / environment credentials';
    return { ok: true, message: `Connected to "${settings.bucket}" in ${settings.region} using ${via}.` };
  } catch (err) {
    const described = describeS3Error(err, { bucket: settings.bucket, region: settings.region });
    // One case reads differently here than it does for an object: a HeadBucket
    // 404 means the bucket itself is not there, not that a file is missing.
    const message = described.kind === 'missing'
      ? `Bucket "${settings.bucket}" does not exist in region ${settings.region}.`
      : described.message;
    return { ok: false, message };
  } finally {
    client?.destroy?.();
  }
};

/**
 * Uploads a file on behalf of a module.
 *
 * `source` is a path on disk or a Buffer. The managed upload splits large files
 * into parts automatically — a plain PutObject would have to buffer the whole
 * thing, and backup archives run to gigabytes.
 *
 * Returns { uploaded: false, reason: 'storage-disabled' } when the module is not
 * switched on, which is a configuration rather than a fault and callers should
 * treat as "keep it locally".
 */
const uploadFile = async (moduleKey, { source, fileName, contentType } = {}, preloaded = null) => {
  const settings = preloaded || await getSettings();
  const resolved = resolveModule(settings, moduleKey);
  if (!resolved.enabled) return { uploaded: false, reason: 'storage-disabled', deleteLocal: false };

  const key = objectKeyFor(resolved, fileName);
  let client;
  try {
    client = clientFor(settings);
    await new Upload({
      client,
      params: {
        Bucket: resolved.bucket,
        Key: key,
        Body: Buffer.isBuffer(source) ? source : fs.createReadStream(source),
        ContentType: contentType || 'application/octet-stream',
        // Not a control on its own — the bucket should be private — but it means
        // the object is encrypted at rest without relying on the bucket default
        // having been set correctly.
        ServerSideEncryption: 'AES256',
      },
    }).done();

    // region and endpoint travel back with the result so the caller can record
    // WHERE this object went, not merely that it went somewhere. Without them a
    // record cannot be located again once the platform is pointed elsewhere.
    return {
      uploaded: true,
      bucket: resolved.bucket,
      key,
      region: settings.region || 'ap-south-1',
      endpoint: settings.endpoint?.trim() || '',
      deleteLocal: resolved.deleteLocal,
    };
  } catch (err) {
    logger.error(`uploadFile:${moduleKey}`, err);
    return { uploaded: false, reason: err.message || 'Upload failed', deleteLocal: false };
  } finally {
    client?.destroy?.();
  }
};

// Reports success rather than throwing, so removing a record is never blocked by
// a bucket that happens to be unreachable — but the caller is told, so it can
// surface an orphaned object instead of silently forgetting it.
const deleteObject = async (bucket, key, preloaded = null, location = null) => {
  if (!bucket || !key) return { ok: true, skipped: true };
  const settings = preloaded || await getSettings();
  let client;
  try {
    client = clientFor(settings, location);
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return { ok: true };
  } catch (err) {
    logger.error('deleteObject', err);
    const described = describeS3Error(err, { bucket, region: location?.region || settings.region });
    // Already gone is the outcome the caller wanted. Reporting it as a failure
    // would leave a warning about an object nobody needs to go and remove.
    if (described.kind === 'missing') return { ok: true, alreadyGone: true };
    return { ok: false, message: described.message, kind: described.kind };
  } finally {
    client?.destroy?.();
  }
};

/**
 * A time-limited link straight to the object. The alternative — streaming
 * through this server — would put every byte of every download through the
 * application. The bucket stays private; the link carries the authorisation and
 * it expires.
 */
const presignDownload = async (bucket, key, downloadName, preloaded = null, location = null) => {
  const settings = preloaded || await getSettings();
  let client;
  try {
    client = clientFor(settings, location);
    return await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(downloadName
          ? { ResponseContentDisposition: `attachment; filename="${String(downloadName).replace(/"/g, '')}"` }
          : {}),
      }),
      { expiresIn: DOWNLOAD_URL_TTL_SECONDS }
    );
  } finally {
    client?.destroy?.();
  }
};

/**
 * Whether the object is really there — checked before handing out a link, so a
 * missing object is reported as such rather than as a link that 404s on click.
 *
 * Reports WHY, not just yes or no. "Gone" and "we cannot see it from here" look
 * identical to a HeadObject caller but mean opposite things to the operator: the
 * first says the file is lost, the second says the credentials changed and the
 * file is still sitting there being billed for.
 */
const objectStatus = async (bucket, key, preloaded = null, location = null) => {
  if (!bucket || !key) return { exists: false, reachable: true, kind: 'missing', message: 'No object recorded.' };
  const settings = preloaded || await getSettings();
  let client;
  try {
    client = clientFor(settings, location);
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { exists: true, reachable: true, kind: 'ok', message: '' };
  } catch (err) {
    const described = describeS3Error(err, { bucket, region: location?.region || settings.region });
    return {
      exists: false,
      reachable: described.kind === 'missing',
      kind: described.kind,
      message: described.message,
    };
  } finally {
    client?.destroy?.();
  }
};

const objectExists = async (bucket, key, preloaded = null, location = null) =>
  (await objectStatus(bucket, key, preloaded, location)).exists;

module.exports = {
  DOWNLOAD_URL_TTL_SECONDS,
  getSettings,
  resolveModule,
  isEnabled,
  objectKeyFor,
  testConnection,
  uploadFile,
  deleteObject,
  presignDownload,
  objectStatus,
  objectExists,
  describeS3Error,
};
