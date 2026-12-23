const express = require('express');
const multer = require('multer');
const { S3Client, PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const axios = require('axios');
const { assertPublicUrl, safeAxiosOptions } = require('../utils/safeFetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

const LOUD_LOG_FILE = path.join(process.cwd(), 's3_authority_debug.log');
const loudLog = (msg) => {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] ${msg}\n`;
  console.log(msg);
};

console.log('📦 UPLOAD ROUTES LOADED - VERSION: S3-AUTHORITY-V4');

const router = express.Router();
router.use(protect, requireAnyPageAccess(['/dial-100-incident-reporting', '/grievances', '/person-of-interest']));

const s3Client = new S3Client({
  region: process.env.AWS_REGION || 'eu-north-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  }
});

// Max upload size (per file). Videos are large, so default to 200MB; tune via env.
const MAX_UPLOAD_MB = Number(process.env.UPLOAD_MAX_MB) || 200;
// Script-capable types (HTML, SVG, XML, JS) are refused: they would run in the
// app's origin when opened from /uploads.
const BLOCKED_UPLOAD = /\.(html?|xhtml|svg|xml|js|mjs|exe|bat|cmd|sh|php)$/i;
const BLOCKED_MIME = /(text\/html|image\/svg|xml|javascript)/i;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (BLOCKED_UPLOAD.test(file.originalname || '') || BLOCKED_MIME.test(file.mimetype || '')) {
      return cb(new Error(`File type not allowed: ${file.originalname}`));
    }
    return cb(null, true);
  },
});

// Wrap multer so its errors (e.g. file-too-large) come back as a clean JSON
// message the UI can show — instead of a silent 500 / generic "Upload failed".
const uploadArray = (req, res, next) => {
  upload.array('files', 10)(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? `File too large — max ${MAX_UPLOAD_MB}MB. Compress it or paste a URL instead.`
        : `Upload error: ${err.message}`;
      console.error('[Upload] multer error:', err.code || err.message);
      return res.status(400).json({ message: msg });
    }
    return next();
  });
};

// ── Local-disk storage (fallback when S3 is not configured) ───────────────────
// Files land under <backend>/public/uploads and are served by the app's existing
// express.static('../public') handler at /uploads/... — no extra route needed.
// This is the same on-disk convention resolveMediaUrl() already expects. Works in
// dev and on a live box that has no AWS keys.
const LOCAL_UPLOAD_DIR = path.join(__dirname, '../../public/uploads');

const s3Configured = () => Boolean(
  process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && process.env.AWS_BUCKET_NAME
);

// Absolute public base for the stored file so the URL resolves everywhere (the
// tenant app AND cross-app, e.g. Super Admin viewing a tenant's campaign media).
// Honour a proxy's forwarded proto/host; allow an explicit override for prod.
const publicBaseUrl = (req) => {
  if (process.env.PUBLIC_UPLOAD_BASE_URL) return process.env.PUBLIC_UPLOAD_BASE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
};

const resourceTypeOf = (mimetype) => (
  mimetype?.startsWith('image/') ? 'image'
    : mimetype?.startsWith('video/') ? 'video'
      : mimetype?.startsWith('audio/') ? 'audio'
        : 'file'
);

const saveBufferLocally = (file, req) => {
  if (!file.buffer || file.size === 0) throw new Error('Cannot store an empty file');
  if (!fs.existsSync(LOCAL_UPLOAD_DIR)) fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const safeName = (file.originalname || 'file').replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-_.]/g, '');
  const filename = `${crypto.randomUUID()}-${safeName}`;
  fs.writeFileSync(path.join(LOCAL_UPLOAD_DIR, filename), file.buffer);
  const relative = `/uploads/${filename}`;
  return {
    url: `${publicBaseUrl(req)}${relative}`, // absolute so it works cross-origin/cross-app
    path: relative,                          // root-relative (resolveMediaUrl-compatible)
    key: filename,
    resource_type: resourceTypeOf(file.mimetype),
    original_filename: file.originalname,
    storage: 'local',
  };
};

// Every key lives under the tenant's own prefix, so one tenant can never name (and overwrite)
// another tenant's object.
const tenantPrefix = (req) => `${process.env.AWS_S3_FOLDER || 'uploads'}/${req.tenantId}/`;
const isOwnKey = (req, key) => (
  typeof key === 'string' && key.startsWith(tenantPrefix(req)) && /^[A-Za-z0-9/_.-]+$/.test(key) && !key.includes('..')
);

const uploadBufferToS3 = async (file, customKey = null, req = null) => {
  const bucket = process.env.AWS_BUCKET_NAME;
  const key = customKey || `${tenantPrefix(req)}${crypto.randomUUID()}-${file.originalname.replace(/\s+/g, '-')}`;

  loudLog(`------------------------------------------------`);
  loudLog(`⬆️ STARTING S3 UPLOAD`);
  loudLog(`   Bucket:     ${bucket}`);
  loudLog(`   Target Key: ${key}`);
  loudLog(`   Custom Key Provided: ${customKey ? 'YES' : 'NO'}`);
  loudLog(`   Size:       ${file.size} bytes`);
  loudLog(`   MimeType:   ${file.mimetype}`);
  loudLog(`------------------------------------------------`);

  if (!file.buffer || file.size === 0) {
    console.error(`❌ ABORTING: File buffer is empty!`);
    throw new Error("Cannot upload empty file to S3");
  }

  try {
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype || 'application/pdf',
    });

    // HARD ASSERTION: We MUST await s3Client.send and check the result
    const result = await s3Client.send(command);

    // AWS SDK v3 returns metadata on success. If we reach this line, AWS accepted the object.
    loudLog(`✅ S3 UPLOAD SUCCESS (Stage 1): ${JSON.stringify({
      ETag: result.ETag,
      RequestId: result.$metadata?.requestId,
      KeyUsed: key
    })}`);

    // STAGE 2: IMMEDIATE VERIFICATION
    loudLog(`🔍 VERIFYING UPLOAD: Checking S3 for presence of ${key}...`);
    try {
      const headCommand = new HeadObjectCommand({ Bucket: bucket, Key: key });
      const headResult = await s3Client.send(headCommand);
      loudLog(`🎯 VERIFICATION SUCCESS: Object exists! Size: ${headResult.ContentLength} bytes`);
    } catch (headErr) {
      loudLog(`❌ VERIFICATION FAILURE: Object NOT FOUND immediately after upload! Error: ${headErr.message}`);
      throw new Error(`Critical S3 Sync Failure: Object was uploaded but HeadObject failed with ${headErr.message}`);
    }

    const region = process.env.AWS_REGION || 'eu-north-1';
    const url = `https://${bucket}.s3.${region}.amazonaws.com/${key}`;

    const resourceType = file.mimetype?.startsWith('image/') ? 'image' :
      file.mimetype?.startsWith('video/') ? 'video' : 'file';

    return {
      url,
      key,
      resource_type: resourceType,
      original_filename: file.originalname
    };
  } catch (err) {
    loudLog(`❌ S3 UPLOAD FAILED: ${err.stack || err.message}`);
    throw err; // DO NOT CONTINUE
  }
};

router.post('/s3', uploadArray, async (req, res) => {
  loudLog(`[S3 POST] 📥 Received upload request. Query: ${JSON.stringify(req.query)}`);
  try {
    if (!req.files || req.files.length === 0) {
      loudLog(`[S3 POST] ⚠️ No files parsed by multer in req.files`);
      return res.status(400).json({ message: 'No files uploaded' });
    }

    // No AWS keys → transparently store on the server's local disk instead of failing.
    if (!s3Configured()) {
      const uploads = req.files.map((file) => saveBufferLocally(file, req));
      loudLog(`[Upload] S3 not configured — stored ${uploads.length} file(s) locally under public/uploads.`);
      return res.status(200).json({ uploads, storage: 'local' });
    }

    const queryKey = req.query.customKey;
    const headerKey = req.headers['x-s3-key'];
    const bodyKey = req.body.customKey;

    let customKey = queryKey || headerKey || bodyKey;

    // Safety check: sometimes things come in as the string "undefined"
    if (customKey === 'undefined' || customKey === 'null') {
      customKey = null;
    }

    if (customKey && !isOwnKey(req, customKey)) {
      return res.status(400).json({ message: 'Invalid upload key' });
    }

    loudLog(`[S3 POST] Key Resolution - Query: ${queryKey}, Header: ${headerKey}, Body: ${bodyKey} => Final: ${customKey}`);
    loudLog(`[S3 POST] File count: ${req.files.length}`);

    if (queryKey && !customKey) {
      loudLog("[S3 Warning] customKey requested in query but not resolved (was null/undefined string). Using fallback.");
    }

    const uploads = await Promise.all(req.files.map(file => uploadBufferToS3(file, customKey, req)));

    loudLog(`[S3 POST] ✅ All ${req.files.length} files uploaded successfully`);
    res.status(200).json({ uploads });
  } catch (error) {
    console.error('[S3 POST] ❌ CRITICAL FAILURE:', error);
    res.status(500).json({ message: 'Upload failed', error: error.message });
  }
});

// GET /api/uploads/predict — Pre-calculate S3 URL and Key (Single Source of Truth)
router.get('/predict', (req, res) => {
  try {
    const { filename } = req.query;
    if (!filename) return res.status(400).json({ message: 'Filename is required' });

    const uuid = crypto.randomUUID();
    const cleanFileName = filename.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9-_.]/g, '');
    const key = `${tenantPrefix(req)}${uuid}-${cleanFileName}`;

    const bucket = process.env.AWS_BUCKET_NAME;
    const region = process.env.AWS_REGION || 'eu-north-1';
    const url = `https://${bucket}.s3.${region}.amazonaws.com/${key}`;

    console.log(`[S3 Predict] Authority Key: ${key}`);
    res.json({ url, key });
  } catch (error) {
    console.error('[S3 Predict] Error:', error);
    res.status(500).json({ message: 'Prediction failed', error: error.message });
  }
});

// Proxy endpoint for downloading files to bypass CORS
router.get('/proxy', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url) {
      return res.status(400).send('URL is required');
    }

    try { assertPublicUrl(url); } catch (e) { return res.status(400).send(e.message); }
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'stream',
      timeout: 60000,
      ...safeAxiosOptions()
    });

    const contentType = response.headers['content-type'];
    // Try to get filename from URL, handle query params if any
    let filename = url.split('/').pop().split('?')[0].replace(/[^\w.\-]/g, '_');
    if (!filename) filename = 'downloaded-file';

    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    response.data.pipe(res);
  } catch (error) {
    console.error('Proxy download error:', error);
    res.status(500).send('Failed to download file');
  }
});

module.exports = router;
