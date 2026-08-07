require('dotenv').config({ override: true });
console.log('DEBUG SMTP ENV:', {
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS ? '***' : undefined
});
const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');
const superAdminRoutes = require('./routes/superAdminRoutes');

const app = express();

// Middleware
// Allowed CORS origins are configured via env (comma-separated). CORS_ORIGINS
// takes precedence; otherwise fall back to FRONTEND_URL. Saga app ports are
// always allowed for local cross-app calls.
const corsOrigins = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  .concat(['http://localhost:3000', 'http://localhost:3001']);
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

// Static serving for influencer campaign content (images/videos) uploaded by the admin.
app.use('/uploads', express.static(require('path').join(__dirname, '../public/uploads')));

// Influencer module — additive, lives entirely in the Super Admin DB. Mounted BEFORE
// the '/api' catch-all below, because that router applies its own `protect` gate to
// every /api/* path and would otherwise 401 these more-specific routes.
//  - /api/influencer-portal: self-service influencer auth + bidding + post metrics
//  - /api/influencer-admin:  super-admin management (approvals, campaigns, analytics)
app.use('/api/influencer-portal', require('./routes/influencerPortalRoutes'));
app.use('/api/influencer-admin', require('./routes/influencerAdminRoutes'));

// Routes
app.use('/api', superAdminRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ ok: true, message: 'Super Admin API is running' });
});

// Error handling
app.use((err, req, res, next) => {
  console.error(err);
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
