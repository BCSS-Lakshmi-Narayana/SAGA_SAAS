require('dotenv').config({ override: true });

// Refuse to start without the secrets: a default one lets anyone mint tokens
// or call the saga backends as the Super Admin.
{
  const missing = ['JWT_SECRET', 'SUPER_ADMIN_SERVICE_KEY'].filter((k) => !String(process.env[k] || '').trim());
  if (missing.length) {
    console.error(`[Server] Missing required settings in .env: ${missing.join(', ')}`);
    process.exit(1);
  }
}
const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');
const superAdminRoutes = require('./routes/superAdminRoutes');
const logger = require('./utils/logger');

const app = express();
// Behind nginx: rate limits must see the visitor's address, not the proxy's.
app.set('trust proxy', 1);

// Middleware
// Allowed CORS origins are configured via env (comma-separated). CORS_ORIGINS
// takes precedence; otherwise fall back to FRONTEND_URL. Saga app ports are
// always allowed for local cross-app calls.
const corsOrigins = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  // Local saga dev ports only outside production.
  .concat(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://localhost:3001']);
app.use(cors({
  origin: corsOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Connect to database
connectDB();

// Automatic campaign closure — sweeps campaigns past their expiry (see
// services/campaignClosureService). Runs on boot, then on an interval.
require('./services/campaignClosureService').startCampaignClosureScheduler();

// Uploaded files. The redirect handler runs first and only acts when the file is
// NOT on disk — i.e. when its module has been moved to S3 and the local copy
// removed. Everything else falls straight through to static serving, so paths
// stored before the move keep working unchanged.
// Uploaded files are user content: no sniffing, and script-capable types are
// downloaded, never rendered in this origin.
app.disable('x-powered-by');
app.use('/uploads', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (/\.(html?|xhtml|svg|xml|js|mjs)$/i.test(req.path)) {
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  }
  next();
});
app.use('/uploads', require('./middleware/serveUploads'));
app.use('/uploads', express.static(require('path').join(__dirname, '../public/uploads')));

// Influencer module — additive, lives entirely in the Super Admin DB. Mounted BEFORE
// the '/api' catch-all below, because that router applies its own `protect` gate to
// every /api/* path and would otherwise 401 these more-specific routes.
//  - /api/influencer-portal: self-service influencer auth + bidding + post metrics
//  - /api/influencer-admin:  super-admin management (approvals, campaigns, analytics)
app.use('/api/influencer-portal', require('./routes/influencerPortalRoutes'));
app.use('/api/influencer-admin', require('./routes/influencerAdminRoutes'));

// Database backups — same reason for mounting ahead of the '/api' catch-all, plus
// its own stricter permission gate. Archives are served only through the
// authenticated download route, never as static files.
app.use('/api/backups', require('./routes/backupRoutes'));

// Platform file storage — one S3 connection shared by every module that wants
// it. Backups are simply its first consumer.
app.use('/api/storage', require('./routes/storageRoutes'));

// Where files are going, in the startup log. A bucket configured months ago and
// no bucket at all look identical from the outside until something fails.
require('./services/storageService').getSettings()
  .then((s) => {
    const on = (s.provider === 's3' && s.bucket)
      ? [...s.modules.entries()].filter(([, m]) => m.enabled).map(([k]) => k)
      : [];
    console.log(on.length
      ? `[storage] Bucket "${s.bucket}" in ${s.region} — used by: ${on.join(', ')}.`
      : '[storage] Files are kept on this server (no bucket in use).');
  })
  .catch((err) => console.error('[storage] Could not read storage settings:', err.message));

// Checked at boot rather than when a backup runs: a misspelled BACKUP_STORAGE_DIR
// or an unmounted volume should be visible in the startup log, not discovered by
// a schedule failing at 2am.
require('./services/backupService').verifyStorage();

// A dump killed mid-write leaves its row claiming to be running forever; settle
// those now that the DB connection is up.
require('./controllers/backupController').reconcileInterruptedBackups();

// Recurring backups. Started after the reconcile above so a schedule that was
// mid-dump when the process died isn't blocked by its own stale 'running' row.
require('./services/backupScheduleService').start();

// Routes
app.use('/api', superAdminRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ ok: true, message: 'Super Admin API is running' });
});

// Error handling
app.use((err, req, res, next) => {
  logger.error('GlobalErrorHandler', err);
  res.status(err.status || 500).json({
    ok: false,
    message: err.message || 'Internal server error'
  });
});

// Start server
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`\n🚀 Super Admin Backend running on port ${PORT}`);
  console.log(`📊 Dashboard: http://localhost:5173`);
  console.log(`🔗 Political Saga: ${process.env.POLITICAL_SAGA_API || 'http://localhost:3000'}`);
  console.log(`🔗 Police Saga: ${process.env.POLICE_SAGA_API || 'http://localhost:3001'}\n`);
});

module.exports = app;
