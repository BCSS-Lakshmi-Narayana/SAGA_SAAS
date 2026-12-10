require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const connectDB = require('./config/db');
const { startMonitoring } = require('./services/monitorService');
const { startTempContentProcessor } = require('./services/tempContentProcessor');
const { seedDefaultThresholds } = require('./services/velocityAlertService');
const grievanceService = require('./services/grievanceService');
const { seedRecurringEvents } = require('./controllers/masterCalendarController');
const User = require('./models/User');
const Settings = require('./models/Settings');
const Source = require('./models/Source');
const Content = require('./models/Content');
const GrievanceSource = require('./models/GrievanceSource');
const Keyword = require('./models/Keyword');
const { google } = require('googleapis');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const { buildEmailLookup, normalizeEmail, normalizeRole } = require('./utils/authIdentity');
const Alert = require('./models/Alert');
const Report = require('./models/Report');
const cacheService = require('./services/cacheService');
const { registerWorker } = require('./workers/trendsWorker');
const { initTrendsQueue } = require('./queues/trendsQueue');
const tenantMiddleware = require('./middleware/tenantMiddleware');
// Scheduled work has no request behind it, so each sweep declares its tenant.
const { forEachTenant } = require('./config/tenantContext');
const { isPerTenant } = require('./config/tenantConnections');
const jwtMiddleware = require('./middleware/jwtMiddleware');
const tenantValidationMiddleware = require('./middleware/tenantValidationMiddleware');

const app = express();

// Trust proxy for proper protocol detection behind nginx/load balancer
app.set('trust proxy', 1);

// Middleware
app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning', 'X-Tenant-Slug']
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Serve static files from public directory
app.use(express.static(require('path').join(__dirname, '../public')));

// Health check (public, used by Super Admin orchestrator)
app.get('/api/health', (req, res) => res.json({ ok: true, service: 'political-saga', time: new Date().toISOString() }));

// Super Admin (service-to-service) routes — guarded by a shared service key,
// registered BEFORE tenant resolution so they don't require a tenant subdomain.
app.use('/api/super-admin', require('./routes/superAdminRoutes'));

// Map reference data (public India geographic library — no tenant scope).
// Registered BEFORE tenant resolution so the onboarding map picker can read it
// without a tenant subdomain.
app.use('/api/map-reference', require('./routes/mapReferenceRoutes'));

// Tenant resolution (all requests)
app.use(tenantMiddleware);

// Put the resolved tenant's database in scope. A no-op while TENANT_DB_MODE is
// "shared"; once flipped to "per-tenant" every model below reads that tenant's
// own database. Must sit directly after tenantMiddleware, which sets req.tenant.
app.use(require('./middleware/tenantDbMiddleware'));

// Public routes (no auth required)
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/tenant', require('./routes/tenantRoutes')); // Includes public /public-config endpoint

// Protected routes (auth required)
app.use(jwtMiddleware);
app.use(tenantValidationMiddleware);
// REMOVED: queryScopingMiddleware - use withTenant() utility instead for explicit filtering

// Routes
app.use('/api/dashboard', require('./routes/apDashboardRoutes'));
app.use('/api/constituency-intel', require('./routes/constituencyIntelligenceRoutes'));
app.use('/api/geo-intel', require('./routes/geoIntelRoutes'));
app.use('/api/voter-profiles', require('./routes/voterProfileRoutes'));
app.use('/api/deepfake', require('./routes/deepfakeRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/sources', require('./routes/sourceRoutes'));
app.use('/api/content', require('./routes/contentRoutes'));
app.use('/api/alerts', require('./routes/alertRoutes'));
app.use('/api/analytics', require('./routes/analyticsRoutes'));
app.use('/api/intelligence', require('./routes/intelligenceDashboardRoutes'));
// The principal's intelligence brief. Its own router on its own path: the brief is read
// by a different person for a different purpose than the analytical dashboards, and the
// clone's version shared a router with unrelated widgets to nobody's benefit.
app.use('/api/brief', require('./routes/briefRoutes'));
app.use('/api/keywords', require('./routes/keywordRoutes'));
app.use('/api/settings', require('./routes/settingsRoutes'));
app.use('/api/audit', require('./routes/auditRoutes'));
app.use('/api/history-logs', require('./routes/historyLogRoutes'));
app.use('/api/youtube', require('./routes/youtube.routes'));
app.use('/api/x', require('./routes/x.routes'));
app.use('/api/media', require('./routes/media.routes'));
app.use('/api/search', require('./routes/searchRoutes'));
app.use('/api/events', require('./routes/eventRoutes'));
app.use('/api/candidates', require('./routes/candidateRoutes'));
app.use('/api/viral-campaigns', require('./routes/viralCampaignRoutes'));
app.use('/api/master-calendar', require('./routes/masterCalendarRoutes'));
app.use('/api/alert-thresholds', require('./routes/alertThresholdRoutes'));

app.use('/api/grievances', require('./routes/grievanceRoutes'));
app.use('/api/reports', require('./routes/reportRoutes'));
app.use('/api/ongoing-events', require('./routes/ongoingEventRoutes'));
app.use('/api/daily-programmes', require('./routes/dailyProgrammeRoutes'));
app.use('/api/export', require('./routes/exportRoutes'));
app.use('/api/uploads', require('./routes/uploadRoutes'));
// Tenant-facing branding image upload removed (branding managed via Super Admin).
app.use('/api/instagram-stories', require('./routes/instagramStoryRoutes'));
app.use('/api/dial100-incidents', require('./routes/dial100IncidentRoutes'));
app.use('/api/criticism', require('./routes/criticismRoutes'));
app.use('/api/grievance-workflow', require('./routes/grievanceWorkflowRoutes'));
app.use('/api/query-workflow', require('./routes/queryRoutes'));
app.use('/api/suggestion', require('./routes/suggestionRoutes'));
app.use('/api/policies', require('./routes/policyRoutes'));
app.use('/api/templates', require('./routes/templatesRoutes'));
app.use('/api/poi', require('./routes/poiRoutes'));
app.use('/api/telegram', require('./routes/telegramRoutes'));
app.use('/api/unrest', require('./routes/unrest.routes'));
app.use('/api/campaign-suggestions', require('./routes/campaignSuggestionRoutes'));
app.use('/api/news',  require('./routes/newsRoutes'));
app.use('/api/intelligence-reports', require('./routes/intelligenceReportRoutes'));
app.use('/api/search-trends', require('./routes/searchTrends'));

// Proxy for Location Service (to share ngrok tunnel)
app.post('/api/location-extraction/:path*', async (req, res) => {
  try {
    const locationServiceBaseUrl = String(process.env.LOCATION_SERVICE_URL || 'http://localhost:5002').trim().replace(/\/+$/, '');
    const targetUrl = `${locationServiceBaseUrl}/api/${req.params.path}${req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : ''}`;
    const response = await axios({
      method: 'post',
      url: targetUrl,
      data: req.body,
      headers: { 'Content-Type': 'application/json' }
    });
    res.json(response.data);
  } catch (err) {
    res.status(err.response?.status || 500).json(err.response?.data || { error: err.message });
  }
});


app.get('/api/verify-v2', (req, res) => res.json({ status: 'ok', version: 'v2-diagnostic', timestamp: new Date() }));
app.get('/api/ping', (req, res) => res.json({ status: 'ok', msg: 'Deepfake integration check' }));
app.use('/api/rbac', require('./routes/rbacRoutes'));
app.use('/api/roles', require('./routes/roleRoutes'));
//app.get('/api/ping', (req, res) => res.json({ status: 'ok', msg: 'Deepfake integration check' }));

// Catch-all 404 handler for debugging untracked routes
app.use((req, res, next) => {
  console.log(`[404] Path NOT FOUND: ${req.method} ${req.originalUrl}`);
  res.status(404).json({ message: `Path ${req.originalUrl} not found` });
});

/**
 * Create a default account ONLY when none exists.
 *
 * This previously overwrote an existing user's password, role and is_active on every boot.
 * The effect was that a changed password silently reverted and a disabled account came back
 * enabled at the next restart — those accounts could not be secured or retired at all.
 * Seeding is a first-run convenience, not a policy to re-assert forever, so an account that
 * already exists is left exactly as the operator left it.
 *
 * `previousEmails` is still consulted, but only to RECOGNISE an existing account under an
 * older address so a second admin is not created beside it. It no longer rewrites anything.
 */
const ensureDefaultUser = async ({ email, password, full_name, role, previousEmails = [] }) => {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !full_name || !role) return;

  const lookupEmails = [normalizedEmail, ...previousEmails.map(normalizeEmail)].filter(Boolean);
  const existingUser = await User.findOne({
    $or: lookupEmails.map((candidateEmail) => ({ email: buildEmailLookup(candidateEmail) }))
  });
  if (existingUser) return;

  // No password configured on a fresh install: mint one rather than ship a known literal.
  // A default password committed to the repository is a credential for every deployment
  // of it at once, and re-applying it each boot makes it permanent.
  const generated = !password;
  const secret = password || crypto.randomBytes(18).toString('base64url');

  const salt = await bcrypt.genSalt(10);
  await User.create({
    email: normalizedEmail,
    password: await bcrypt.hash(secret, salt),
    full_name: String(full_name).trim(),
    role: normalizeRole(role),
    is_active: true
  });

  if (generated) {
    console.warn(`[Seed] Created ${normalizedEmail} with a GENERATED password: ${secret}`);
    console.warn('[Seed] Save it now — it is stored only as a hash and will not be shown again.');
    console.warn('[Seed] Set DEFAULT_ADMIN_PASSWORD to choose it yourself on the next fresh install.');
  } else {
    console.log(`[Seed] Created ${normalizedEmail} from DEFAULT_ADMIN_* environment variables.`);
  }
};

// First-run admin account. One generic account for the platform — a per-client login belongs
// in that client's tenant, not in every deployment's boot path.
const createDefaultUsers = async () => {
  try {
    await ensureDefaultUser({
      email: process.env.DEFAULT_ADMIN_EMAIL || 'admin@saga.local',
      password: process.env.DEFAULT_ADMIN_PASSWORD || '',
      full_name: process.env.DEFAULT_ADMIN_NAME || 'SAGA Super Admin',
      previousEmails: [
        'admin@bskwatch.in', 'bcss@blurasaga.com', 'admin@punjabsaga.com',
        'admin@blurahub.com', 'admin@blurasaga.com'
      ],
      role: 'superadmin'
    });
  } catch (error) {
    console.error(`[Seed] Could not create the default admin: ${error.message}`);
  }
};

// Default Settings
const createDefaultSettings = async () => {
  try {
    const settings = await Settings.findOne({ id: 'global_settings' });
    if (!settings) {
      await Settings.create({
        id: 'global_settings',
        high_risk_threshold: 70,
        medium_risk_threshold: 40,
        risk_threshold_high: 70,
        risk_threshold_medium: 40,
        monitoring_interval_minutes: 5,
        enable_email_alerts: true
      });
      //console.log('Default settings created');
    }
  } catch (error) {
    //console.error(`Error creating default settings: ${error.message}`);
  }
};

const seedSources = async () => {
  try {
    const sourcesList = require('./data/sources_list.json');
    const apiKey = process.env.YOUTUBE_API_KEY;
    const youtube = apiKey ? google.youtube({ version: 'v3', auth: apiKey }) : null;

    //console.log(`Seeding ${sourcesList.length} sources...`);

    for (const source of sourcesList) {
      // Check if exists by identifier or display name
      const existing = await Source.findOne({
        $or: [
          { identifier: source.identifier },
          { display_name: source.display_name, platform: source.platform }
        ]
      });

      if (existing) continue;

      let identifier = source.identifier;

      // Resolve YouTube handle/name to Channel ID if needed
      if (source.platform === 'youtube' && !identifier.startsWith('UC') && youtube) {
        try {
          const response = await youtube.search.list({
            part: 'snippet',
            q: identifier,
            type: 'channel',
            maxResults: 1
          });

          if (response.data.items && response.data.items.length > 0) {
            identifier = response.data.items[0].id.channelId;
            // Also try to get stats here if possible, to avoid 0s
            // But doing it for all might hit quota.
            // We will rely on user Sync for seeded data to save quota.
            //console.log(`Resolved ${source.identifier} to ${identifier}`);
          } else {
            //console.warn(`Could not resolve YouTube handle: ${source.identifier}`);
          }
        } catch (err) {
          //console.error(`Error resolving ${source.identifier}: ${err.message}`);
        }
      }

      try {
        await Source.create({
          platform: source.platform,
          identifier: identifier,
          display_name: source.display_name,
          category: source.category,
          created_by: 'system_seed',
          is_active: true
        });
        //console.log(`Seeded source: ${source.display_name} (${source.platform})`);
      } catch (err) {
        if (err.code !== 11000) { // Ignore duplicate key errors
          //console.error(`Failed to seed ${source.display_name}: ${err.message}`);
        }
      }
    }
    //console.log('Seeding completed.');
  } catch (error) {
    //console.error('Error seeding sources:', error);
  }
};

const fixIndexes = async () => {
  try {
    const indexes = await Content.collection.indexes();
    const keyIndex = indexes.find(idx => idx.name === 'key_1');
    if (keyIndex) {
      //console.log('Dropping invalid index key_1 from contents collection...');
      await Content.collection.dropIndex('key_1');
      //console.log('Index dropped.');
    }

    const legacyContentIdIndex = indexes.find(idx => idx.name === 'content_id_1');
    if (legacyContentIdIndex) {
      //console.log('Dropping legacy unique index content_id_1 from contents collection...');
      await Content.collection.dropIndex('content_id_1');
      //console.log('Legacy index dropped.');
    }

    const compoundIndexName = 'platform_1_content_id_1';
    const compoundIndex = indexes.find(idx => idx.name === compoundIndexName);
    if (!compoundIndex) {
      await Content.collection.createIndex({ platform: 1, content_id: 1 }, { unique: true, name: compoundIndexName });
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing Content indexes:', error.message);
    }
  }

  // Fix GrievanceSource index: was platform+handle (cross-tenant), now tenant_id+platform+handle
  try {
    const gsIndexes = await GrievanceSource.collection.indexes();
    const oldGsIndex = gsIndexes.find(idx => idx.name === 'platform_1_handle_1');
    if (oldGsIndex) {
      await GrievanceSource.collection.dropIndex('platform_1_handle_1');
      console.log('[fixIndexes] Dropped old GrievanceSource cross-tenant unique index');
    }
    const newGsIndex = gsIndexes.find(idx => idx.name === 'tenant_id_1_platform_1_handle_1');
    if (!newGsIndex) {
      await GrievanceSource.collection.createIndex(
        { tenant_id: 1, platform: 1, handle: 1 },
        { unique: true, name: 'tenant_id_1_platform_1_handle_1' }
      );
      console.log('[fixIndexes] Created tenant-scoped GrievanceSource unique index');
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing GrievanceSource indexes:', error.message);
    }
  }

  // Fix Source index: was platform+identifier (cross-tenant), now tenant_id+platform+identifier
  try {
    const srcIndexes = await Source.collection.indexes();
    const oldSrcIndex = srcIndexes.find(idx => idx.name === 'platform_1_identifier_1');
    if (oldSrcIndex) {
      await Source.collection.dropIndex('platform_1_identifier_1');
      console.log('[fixIndexes] Dropped old Source cross-tenant unique index');
    }
    const newSrcIndex = srcIndexes.find(idx => idx.name === 'tenant_id_1_platform_1_identifier_1');
    if (!newSrcIndex) {
      await Source.collection.createIndex(
        { tenant_id: 1, platform: 1, identifier: 1 },
        { unique: true, name: 'tenant_id_1_platform_1_identifier_1' }
      );
      console.log('[fixIndexes] Created tenant-scoped Source unique index');
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing Source indexes:', error.message);
    }
  }

  // Fix AlertThreshold index: was a GLOBAL unique on `platform` (only one threshold
  // per platform across ALL tenants — breaks multitenancy), now tenant-scoped
  // unique on { tenant_id, platform } so each tenant has its own viral thresholds.
  try {
    const AlertThreshold = require('./models/AlertThreshold');
    const atIndexes = await AlertThreshold.collection.indexes();
    const oldAtIndex = atIndexes.find(idx => idx.name === 'platform_1');
    if (oldAtIndex) {
      await AlertThreshold.collection.dropIndex('platform_1');
      console.log('[fixIndexes] Dropped old AlertThreshold global platform unique index');
    }
    const newAtIndex = atIndexes.find(idx => idx.name === 'tenant_id_1_platform_1');
    if (!newAtIndex) {
      await AlertThreshold.collection.createIndex(
        { tenant_id: 1, platform: 1 },
        { unique: true, name: 'tenant_id_1_platform_1' }
      );
      console.log('[fixIndexes] Created tenant-scoped AlertThreshold unique index');
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing AlertThreshold indexes:', error.message);
    }
  }

  // Fix NewsArticle index: was a GLOBAL unique on `source_url` (one tenant storing
  // an article blocked all others) → tenant-scoped unique { tenant_id, source_url }.
  try {
    const NewsArticle = require('./models/NewsArticle');
    const naIndexes = await NewsArticle.collection.indexes();
    if (naIndexes.find(idx => idx.name === 'source_url_1')) {
      await NewsArticle.collection.dropIndex('source_url_1');
      console.log('[fixIndexes] Dropped old GLOBAL NewsArticle unique index source_url_1');
    }
    if (!naIndexes.find(idx => idx.name === 'tenant_id_1_source_url_1')) {
      await NewsArticle.collection.createIndex(
        { tenant_id: 1, source_url: 1 },
        { unique: true, name: 'tenant_id_1_source_url_1' }
      );
      console.log('[fixIndexes] Created tenant-scoped NewsArticle unique index tenant_id_1_source_url_1');
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing NewsArticle indexes:', error.message);
    }
  }

  // Fix RssKeyword index: was a GLOBAL unique on `keyword` (shared keyword list
  // across ALL tenants) → tenant-scoped unique { tenant_id, keyword }.
  try {
    const RssKeyword = require('./models/RssKeyword');
    const rkIndexes = await RssKeyword.collection.indexes();
    if (rkIndexes.find(idx => idx.name === 'keyword_1')) {
      await RssKeyword.collection.dropIndex('keyword_1');
      console.log('[fixIndexes] Dropped old GLOBAL RssKeyword unique index keyword_1');
    }
    if (!rkIndexes.find(idx => idx.name === 'tenant_id_1_keyword_1')) {
      await RssKeyword.collection.createIndex(
        { tenant_id: 1, keyword: 1 },
        { unique: true, name: 'tenant_id_1_keyword_1' }
      );
      console.log('[fixIndexes] Created tenant-scoped RssKeyword unique index tenant_id_1_keyword_1');
    }
  } catch (error) {
    if (error.code !== 27) {
      console.error('Error fixing RssKeyword indexes:', error.message);
    }
  }
};

// Grievance Auto-Fetch Scheduler — tenant-aware (one job per active tenant per tick,
// run in parallel + isolated by the shared tenant worker pool). Replaces the old
// single global lock that serialized every tenant.
const { scheduleTenantPipeline } = require('./services/pipeline/tenantScheduler');

// Per-tenant, per-platform last grievance-fetch timers (in-memory; reset on
// restart so each platform is due immediately after a restart). Keyed:
// tenantId -> { x, facebook, keywords } -> epochMs.
const grievanceTimers = new Map();

// Per-tenant grievance fetch: source-based + keyword-based, scoped to this tenant.
// Honors settings.api_config.grievances — the on/off toggle and the per-platform
// monitoring frequencies (hours stored as minutes) — so grievance content fetching
// follows the tenant's configuration.
const grievanceFetchTenant = async (tenant) => {
  const Settings = require('./models/Settings');
  const GrievanceSource = require('./models/GrievanceSource');
  const Keyword = require('./models/Keyword');

  const settings = await Settings.findOne({ tenant_id: tenant.id }).lean();
  const gcfg = (settings && settings.api_config && settings.api_config.grievances) || {};

  // Respect the Grievance Monitoring on/off switch.
  if (gcfg.enabled === false) {
    console.log(`[Grievance] tenant=${tenant.slug} skipped — grievance monitoring disabled`);
    return;
  }

  // Skip tenants with no sources AND no keywords — nothing to fetch
  const [sourceCount, keywordCount] = await Promise.all([
    GrievanceSource.countDocuments({ tenant_id: tenant.id, is_active: true }),
    Keyword.countDocuments({ tenant_id: tenant.id, is_active: true }),
  ]);
  if (sourceCount === 0 && keywordCount === 0) {
    console.log(`[Grievance] tenant=${tenant.slug} skipped — no sources or keywords configured`);
    return;
  }

  const now = Date.now();
  if (!grievanceTimers.has(tenant.id)) grievanceTimers.set(tenant.id, {});
  const timers = grievanceTimers.get(tenant.id);
  // A bucket is "due" when more than its configured interval (minutes) has elapsed.
  const isDue = (key, defaultMin) => {
    const intervalMs = (gcfg[key] || defaultMin) * 60 * 1000;
    return now - (timers[key] || 0) >= intervalMs;
  };

  const todayStr = new Date().toISOString().split('T')[0];
  const jobs = [];

  // Source-based fetch (government "mention handles"), throttled per platform.
  if (sourceCount > 0) {
    for (const platform of ['x', 'facebook']) {
      if (isDue(platform, 60)) {
        timers[platform] = now;
        jobs.push(
          grievanceService.fetchAllGrievances(todayStr, todayStr, tenant.id, platform)
            .catch(err => console.error(`[Grievance] tenant=${tenant.slug || tenant.id} ${platform} fetch error:`, err.message))
        );
      }
    }
  }

  // Keyword-based fetch (political grievance keyword search), throttled by the
  // smallest configured grievance interval so it tracks the source cadence.
  if (keywordCount > 0) {
    const kwInterval = Math.min(gcfg.x || 60, gcfg.facebook || 60);
    if (isDue('keywords', kwInterval)) {
      timers.keywords = now;
      jobs.push(
        grievanceService.fetchKeywordGrievances(null, tenant.id)
          .catch(err => console.error(`[Grievance] tenant=${tenant.slug || tenant.id} keyword fetch error:`, err.message))
      );
    }
  }

  if (jobs.length > 0) await Promise.allSettled(jobs);
};

// ─── Event Content Scanner (runs every 15 minutes, tenant-aware) ─────────────
const startEventScanner = () => {
  const INTERVAL_MS = (Number(process.env.EVENT_SCAN_INTERVAL_MIN) || 15) * 60 * 1000;
  const { getActiveEvents, autoArchiveEndedEvents, scanEventOnce } = require('./services/eventMonitorService');
  const { getActiveTenants } = require('./services/pipeline/tenantScheduler');
  const Settings = require('./models/Settings');

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // No type filter: the Tenant model already scopes queries to this app's
      // OWNED_TYPES ('political' + 'state') and excludes police. Passing an
      // explicit type overrides that scoping, which previously narrowed this to
      // 'political' only and silently skipped every state-party tenant.
      const tenants = await getActiveTenants();
      // Each tenant's pass runs inside its own context so the events, settings
      // and alerts it touches resolve to that tenant's database. Archiving moved
      // inside the loop for the same reason — ended events live per tenant.
      await forEachTenant(tenants, async (tenant) => {
        try {
          await autoArchiveEndedEvents();
          const events = await getActiveEvents(tenant.id);
          if (events.length === 0) return;
          const settings = await Settings.findOne({ tenant_id: tenant.id }).lean()
            || await Settings.findOne({ id: 'global_settings' }).lean();
          for (const event of events) {
            try {
              const result = await scanEventOnce({ event, settings });
              if (result.ingested > 0) {
                console.log(`[EventScan] tenant=${tenant.slug} event="${event.name}" ingested=${result.ingested} alerts=${result.alerts}`);
              }
            } catch (evErr) {
              console.warn(`[EventScan] event "${event.name}" failed:`, evErr.message);
            }
          }
        } catch (tenantErr) {
          console.warn(`[EventScan] tenant=${tenant.slug} failed:`, tenantErr.message);
        }
      });
    } catch (err) {
      console.warn('[EventScan] tick failed:', err.message);
    } finally {
      running = false;
    }
  };

  setTimeout(tick, 60 * 1000); // first run 1 min after boot
  setInterval(tick, INTERVAL_MS);
  console.log(`[EventScan] Tenant-aware event scanner started (interval=${INTERVAL_MS / 60000}m)`);
};

/**
 * Analysis retry sweep (the other half of the complete-or-pending pipeline).
 *
 * A mention whose analysis did not complete keeps no verdict: displayGate hides it and
 * this sweep re-analyses it, up to MAX_ANALYSIS_ATTEMPTS. Without it the gate would
 * hide such a record for ever — see services/analysisRetryService.js.
 *
 * The handler is injected here rather than imported inside the retry service, because
 * the analysis services already depend on that service to mark state; importing them
 * from it would be a require cycle.
 *
 * First run is delayed, and the sweep is skipped while a previous one is still going,
 * because every retry is an LLM call on a GPU shared with the police saga — two
 * overlapping sweeps would compete for it rather than finish sooner.
 */
const startAnalysisRetryScheduler = () => {
  const { _config } = require('./services/analysisRetryService');
  if (!_config.ENABLED) {
    console.log('[AnalysisRetry] disabled (ANALYSIS_RETRY_ENABLED=false)');
    return;
  }

  const INTERVAL_MS = Number(process.env.ANALYSIS_RETRY_INTERVAL_MS || 5 * 60 * 1000);

  const tick = async () => {
    try {
      const { sweepAllTenants } = require('./services/analysisRetryService');
      const { getActiveTenants } = require('./services/pipeline/tenantScheduler');
      const { analyzeGrievanceContent } = require('./services/grievanceService');
      const Grievance = require('./models/Grievance');

      const tenants = await getActiveTenants();
      if (!tenants.length) return;

      const totals = await sweepAllTenants(tenants, {
        mentions: {
          model: Grievance,
          // Returns false when there is nothing to work with, so the sweep counts it
          // as a failure rather than reporting a phantom success.
          reanalyse: async (record) => {
            if (!record.text || !String(record.text).trim()) return false;
            await analyzeGrievanceContent(record.id, record.text, record.platform);
            return true;
          },
        },
      });

      for (const [label, t] of Object.entries(totals)) {
        if (t.picked) {
          console.log(`[AnalysisRetry] ${label}: ${t.completed}/${t.picked} completed, ${t.failed} failed`);
        }
      }
    } catch (err) {
      console.warn(`[AnalysisRetry] tick failed: ${err.message}`);
    }
  };

  // 2 minutes after boot, so it never competes with startup work or the first
  // grievance fetch — all of it shares the same model host.
  setTimeout(tick, 2 * 60 * 1000);
  setInterval(tick, INTERVAL_MS);
  console.log(`[AnalysisRetry] scheduler on — every ${Math.round(INTERVAL_MS / 60000)} min, batch ${_config.BATCH}, max ${_config.MAX_ANALYSIS_ATTEMPTS} attempts`);
};

const startGrievanceScheduler = () => {
  const intervalMs = Math.max(60000, (Number(process.env.GRIEVANCE_INTERVAL_MIN) || 10) * 60 * 1000);
  const jobTimeoutMs = Number(process.env.TENANT_JOB_TIMEOUT_MS) || 30 * 60 * 1000;
  scheduleTenantPipeline({
    name: 'grievance',
    intervalMs,
    startDelayMs: 30000,
    jobFn: grievanceFetchTenant,
    timeoutMs: jobTimeoutMs,
  });
  console.log(`[Grievance] Tenant-aware grievance fetch started (interval=${intervalMs / 60000}m, tenant-concurrency=${process.env.TENANT_CONCURRENCY || 3})`);
};

// ─── Engager Analysis Auto-Queue (runs every hour) ───────────────────────────
const startEngagerAutoQueue = () => {
  // Lazy-require so a missing/optional service can't crash boot.
  const safeCall = async () => {
    try {
      const svc = require('./services/engagerAnalysisService');
      if (typeof svc.autoQueueNewHandles !== 'function') return;
      // Run per active tenant — background caller has no req, so build a minimal req-like object
      const { getActiveTenants } = require('./services/pipeline/tenantScheduler');
      // Unfiltered for the same reason as the event scanner above — the model's
      // OWNED_TYPES scoping already covers 'political' + 'state'.
      const tenants = await getActiveTenants();
      await forEachTenant(tenants, async (tenant) => {
        await svc.autoQueueNewHandles({ tenantId: tenant.id });
      });
    } catch (err) {
      console.warn('[EngagerAutoQueue] tick failed:', err.message);
    }
  };
  // First run 2 minutes after startup
  setTimeout(safeCall, 2 * 60 * 1000);
  // Then every 1 hour — processes one handle per run
  setInterval(safeCall, 60 * 60 * 1000);
};

// ─── Content Availability Checker (runs every 6 hours) ──────────────────────
let availabilityCheckerRunning = false;

const startAvailabilityChecker = () => {
  const INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

  // Run first check 2 minutes after startup
  setTimeout(async () => {
    await runAvailabilityCheckOnce();
  }, 2 * 60 * 1000);

  setInterval(async () => {
    await runAvailabilityCheckOnce();
  }, INTERVAL_MS);
};

const runAvailabilityCheckOnce = async () => {
  if (availabilityCheckerRunning) return;
  availabilityCheckerRunning = true;
  try {
    const { runFullAvailabilityCheck } = require('./services/availabilityCheckerService');
    const { getActiveTenants } = require('./services/pipeline/tenantScheduler');
    // The content it checks lives per tenant, so the sweep runs once per tenant
    // rather than once globally.
    const outcomes = await forEachTenant(await getActiveTenants(), () => runFullAvailabilityCheck());
    const stats = outcomes.map((o) => `${o.tenantId}:${o.error ? 'error' : 'ok'}`).join(' ');
    console.log('[AvailabilityChecker] Scheduled check complete:', stats);
  } catch (err) {
    console.error('[AvailabilityChecker] Scheduled check error:', err.message);
  } finally {
    availabilityCheckerRunning = false;
  }
};

// ─── Cache Warming Functions ──────────────────────────────────────────────────

const warmGatedAlertIdsCache = async () => {
  try {
    const gatedAlertIds = await Alert.find(
      {},
      { id: 1 }
    ).lean().exec();
    const alertIdArray = gatedAlertIds.map(a => a.id);
    await cacheService.set('gated:alert:ids:v1', alertIdArray, 300); // 5 minutes
    console.log(`[CacheWarmup] Gated alert IDs cached: ${alertIdArray.length} alerts`);
    return alertIdArray.length;
  } catch (err) {
    console.error('[CacheWarmup] Failed to warm gated alert IDs cache:', err.message);
    return 0;
  }
};

const warmProfilesCache = async () => {
  try {
    // Get all gated alert IDs (use cache if available, otherwise query)
    let gatedAlertIds = [];
    try {
      const cached = await cacheService.get('gated:alert:ids:v1');
      if (cached) {
        gatedAlertIds = cached;
      }
    } catch (_) {
      // ignore cache miss, will query DB
    }

    if (gatedAlertIds.length === 0) {
      const alertDocs = await Alert.find(
        {},
        { id: 1 }
      ).lean().exec();
      gatedAlertIds = alertDocs.map(a => a.id);
    }

    if (gatedAlertIds.length === 0) {
      console.log('[CacheWarmup] No gated alerts found, skipping profiles cache warming');
      return 0;
    }

    console.log(`[CacheWarmup] Looking for reports with ${gatedAlertIds.length} gated alert IDs...`);

    // Get all reports with gated alert IDs
    const allReports = await Report.find({
      alert_id: { $in: gatedAlertIds }
    }).lean().exec();

    console.log(`[CacheWarmup] Found ${allReports ? allReports.length : 0} reports in DB`);

    // Debug: Check total reports in collection
    const totalReportsInDb = await Report.countDocuments();
    console.log(`[CacheWarmup] Total reports in collection: ${totalReportsInDb}`);

    if (!allReports || allReports.length === 0) {
      console.log('[CacheWarmup] No reports match gated alert IDs - check if alert_id references are correct');
      return 0;
    }

    // Group by handle in JavaScript
    const profileMap = new Map();
    allReports.forEach(report => {
      const handle = report.target_user_details?.handle;
      if (!handle) return;

      if (!profileMap.has(handle)) {
        profileMap.set(handle, {
          handle,
          name: report.target_user_details?.name,
          avatar_url: report.target_user_details?.avatar_url,
          alertCount: 0,
          latestAlert: report.generated_at
        });
      }
      const profile = profileMap.get(handle);
      profile.alertCount++;
      if (new Date(report.generated_at) > new Date(profile.latestAlert)) {
        profile.latestAlert = report.generated_at;
      }
    });

    // Sort by alert count descending
    const sortedProfiles = Array.from(profileMap.values())
      .sort((a, b) => b.alertCount - a.alertCount || new Date(b.latestAlert) - new Date(a.latestAlert));

    // Cache for 1 HOUR (3600 seconds)
    await cacheService.set('profiles:all:grouped:v1', sortedProfiles, 3600);
    console.log(`[CacheWarmup] Profiles cache warmed: ${sortedProfiles.length} unique profiles from ${allReports.length} reports`);
    return sortedProfiles.length;
  } catch (err) {
    console.error('[CacheWarmup] Failed to warm profiles cache:', err.message);
    return 0;
  }
};

const startServer = async () => {
  // Connect to database
  await connectDB();

  // One-off maintenance against the single shared database: seeds and index
  // repairs that every tenant's data used to share. None of it applies once each
  // tenant has its own database — there is no shared collection left to repair,
  // the tenant a boot-time seed would belong to is ambiguous, and every tenant
  // database is built from the current schemas by provisioning
  // (services/tenantProvisioningService → tenantSchemas.syncAllIndexes), so its
  // indexes are correct from the moment it exists. Running these anyway would
  // reach for a tenant model with no tenant in scope, which is exactly what
  // tenantModel refuses to resolve.
  if (!isPerTenant()) {
    // Create default users
    await createDefaultUsers();

    // Create default settings
    await createDefaultSettings();

    // Keywords + GrievanceSources are managed from the frontend.
    // No backend seeding. The DB-driven scheduler reads those collections fresh every tick.

    // Seed sources
    // await seedSources();

    // Fix indexes
    await fixIndexes();

    // Seed default velocity alert thresholds
    await seedDefaultThresholds();

    // Seed recurring master calendar events used by Events Report
    await seedRecurringEvents();
  } else {
    console.log('[Server] TENANT_DB_MODE=per-tenant — skipping shared-database boot maintenance; ' +
      'tenant databases get their collections and indexes from provisioning.');
  }

  /**
   * Resolve each tenant's display-gate legacy line.
   *
   * The gate hides a record until the pipeline has scored it, but only once it knows
   * which records predate it — and that line is written once per tenant and read back
   * on every later boot, so a restart cannot release pending records as "history"
   * (see config/displayGate.js).
   *
   * Per tenant, because each tenant's database has its own history. Without this the
   * sync gates find no line, fail open, and the feature silently does nothing.
   *
   * Never fatal: a tenant whose line cannot be resolved simply shows everything,
   * which is the same direction the gate fails in everywhere else.
   */
  try {
    const { initDisplayGate } = require('./config/displayGate');
    const { getActiveTenants } = require('./services/pipeline/tenantScheduler');
    const tenants = await getActiveTenants();
    if (tenants.length) {
      await forEachTenant(tenants, () => initDisplayGate());
    } else {
      await initDisplayGate();
    }
  } catch (err) {
    console.error(`[Server] display gate init skipped: ${err.message}`);
  }

  // Start Monitoring Service OR temp content processor (engine mode)
  const useEngine = String(process.env.USE_ENGINE || 'false').toLowerCase() === 'true';
  if (useEngine) {
    console.log('[Server] USE_ENGINE=true -> starting temp content processor and skipping direct monitoring fetch loops');
    startTempContentProcessor();
  } else {
    console.log('[Server] USE_ENGINE=false -> starting existing monitoring service');
    startMonitoring();
  }

  // Keep the Ollama model resident in VRAM so real requests hit a warm model
  // (~2s) instead of paying the ~15s cold-load tax after another process evicts
  // it. Idle-only — it never competes with real analysis. OLLAMA_WARM_KEEPER=false
  // disables it.
  require('./services/pipeline/ollamaWarmKeeper').start();

  // RSS news enrichment — sentiment (Ollama, per-tenant AI context) + dynamic
  // constituency tagging for articles the Blura engine ingests. Tenant-scoped;
  // runs in both engine and legacy modes. Disable with RSS_ANALYSIS_ENABLED=false.
  if (String(process.env.RSS_ANALYSIS_ENABLED || 'true').toLowerCase() === 'true') {
    require('./services/rssAnalysisService').start();
  }

  // Start Grievance Auto-Fetch Scheduler only in legacy mode.
  if (!useEngine) {
    startGrievanceScheduler();
  } else {
    console.log('[Server] USE_ENGINE=true -> skipping backend Grievance Auto-Fetch (handled by engine)');
  }

  // Event content scanning is now handled inside the per-tenant monitor job
  // (monitorTenant), which honors settings.api_config.events (on/off + per-platform
  // intervals) — matching the police saga. The old fixed 15-minute startEventScanner
  // ignored that config, so it is intentionally no longer started here.
  // (Engine mode handles events via the external engine.)
  // startEventScanner();

  /**
   * Re-analyse records whose scoring did not complete.
   *
   * Runs in BOTH legacy and engine mode, unlike the grievance fetch above: the
   * display gate hides an unscored record whichever component ingested it, so the
   * sweep that releases it has to run in both too. Skipping it in engine mode would
   * leave those records hidden indefinitely.
   */
  startAnalysisRetryScheduler();

  // Start Engager Analysis Auto-Queue (every 15 minutes)
  startEngagerAutoQueue();

  // Start Content Availability Checker (every 6 hours)
  startAvailabilityChecker();

  // Start Telegram Auto-Sync/Scrape only in legacy mode.
  if (!useEngine) {
    try {
      const telegramService = require('./services/telegramService');
      telegramService.startTelegramAutoSync();
    } catch (err) {
      console.warn('[Server] Could not initialize Telegram Auto-Sync:', err.message);
    }
  } else {
    console.log('[Server] USE_ENGINE=true -> skipping backend Telegram Auto-Sync (handled by engine)');
  }

  // Probe Redis and initialise the Bull queue (no-op when Redis is unreachable)
  await initTrendsQueue();
  registerWorker();

  const PORT = process.env.PORT || 8000;

  // Listen FIRST so the port is open immediately — the cache warm-up runs in
  // the background and does not block incoming requests.
  app.listen(PORT, () => {
    console.log(`╔══════════════════════════════════════════════════════════╗`);
    console.log(`║  SAGA · Political & State Social Media Intelligence      ║`);
    console.log(`║  Social Media Intelligence backend listening on :${String(PORT).padEnd(6)}║`);
    console.log(`╚══════════════════════════════════════════════════════════╝`);

    // Warm up caches in the background after the port is open
    console.log('[Server] Warming up caches in background...');
    Promise.all([warmGatedAlertIdsCache(), warmProfilesCache()]).catch((err) => {
      console.error('[CacheWarmup] Background warm-up error:', err.message);
    });
  });
};

startServer();