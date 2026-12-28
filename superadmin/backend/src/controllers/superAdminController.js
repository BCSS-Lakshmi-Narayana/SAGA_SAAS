const SuperAdmin = require('../models/SuperAdmin');
const TenantMirror = require('../models/Tenant');
const StatesDistricts = require('../models/StatesDistricts');
const SmtpConfig = require('../models/SmtpConfig');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const mailer = require('../utils/mailer');
const tenantDns = require('../services/tenantDns');


// SMTP passwords have their own key, so JWT_SECRET can be rotated without breaking
// email. JWT_SECRET is the fallback only so an install without SMTP_ENC_KEY keeps working.
if (!process.env.SMTP_ENC_KEY) console.warn('[smtp] SMTP_ENC_KEY is not set; falling back to JWT_SECRET. Set SMTP_ENC_KEY before rotating JWT_SECRET.');
const ENCRYPTION_KEY = (process.env.SMTP_ENC_KEY || process.env.JWT_SECRET).padEnd(32, '0').slice(0, 32);
const IV_LENGTH = 16;

function encrypt(text) {
  if (!text) return '';
  let iv = crypto.randomBytes(IV_LENGTH);
  let cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(ENCRYPTION_KEY), iv);
  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString('hex') + ':' + encrypted.toString('hex');
}

function decrypt(text) {
  if (!text) return '';
  let textParts = text.split(':');
  if (textParts.length !== 2) return text;
  let iv = Buffer.from(textParts.shift(), 'hex');
  let encryptedText = Buffer.from(textParts.join(':'), 'hex');
  let decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(ENCRYPTION_KEY), iv);
  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);
  return decrypted.toString();
}
const jwt = require('jsonwebtoken');

const POLITICAL_SAGA_API = process.env.POLITICAL_SAGA_API || 'http://localhost:3000'; // legacy single-politician app — pre-merge tenants only
const POLICE_SAGA_API = process.env.POLICE_SAGA_API || 'http://localhost:3001';
const STATE_SAGA_API = process.env.STATE_SAGA_API || 'http://localhost:3002'; // political-state saga — the merged app, serves BOTH monitoring scopes going forward

// Shared secret used for service-to-service calls from the Super Admin orchestrator
// to each Saga backend. The Saga backends verify this on their /api/super-admin/* routes.
const SERVICE_KEY = process.env.SUPER_ADMIN_SERVICE_KEY;

// Pre-merge default: used only when a tenant has no persisted `saga_backend` yet
// (i.e. it predates the merge and its mirror doc was never stamped) or when there's
// no tenantId to look up (brand-new tenant creation).
const apiFor = (type) => (type === 'political' ? POLITICAL_SAGA_API : type === 'state' ? STATE_SAGA_API : POLICE_SAGA_API);

// Tenant-aware routing: 'political' and 'state' type tenants can now live in EITHER
// the legacy standalone political-saga app or the merged political-state-saga app,
// depending on when they were onboarded. Consult the tenant mirror's persisted
// `saga_backend` first so already-onboarded tenants keep resolving to whichever
// backend they actually live in; fall back to the pre-merge default for tenants
// created before this flag existed (never breaks anything already working).
const apiForTenant = async (tenantId, type) => {
  if (type === 'police') return POLICE_SAGA_API;
  if (tenantId) {
    try {
      const mirror = await TenantMirror.findOne({ id: tenantId }).select('saga_backend').lean();
      if (mirror?.saga_backend === 'political_state_saga') return STATE_SAGA_API;
      if (mirror?.saga_backend === 'political_saga_legacy') return POLITICAL_SAGA_API;
    } catch (err) {
      console.error('[apiForTenant]', err.message);
    }
  }
  return apiFor(type);
};

// Map reference (India geo data) is owned by each product separately — the legacy
// political saga and the political-state saga each ship their own copy. The
// onboarding UI sends ?product=state|political so we proxy the map picker to
// whichever product's data is needed. Both monitoring scopes of the merged
// "Political Saga" product now use the political-state saga's map data.
const mapApiFor = (req) => (req.query.product === 'state' || req.query.product === 'political' ? STATE_SAGA_API : POLITICAL_SAGA_API);
const svcHeaders = () => ({ 'x-service-key': SERVICE_KEY, 'Content-Type': 'application/json' });
const permKeyFor = (type) => (type === 'political' ? 'manage_political_tenants' : type === 'state' ? 'manage_state_tenants' : 'manage_police_tenants');

// ── Stance-roster proxy target ──────────────────────────────────────────────
// The roster is the list of political entities the stance engine matches posts
// against, and each entity's camp (ally / opposition) is read from THAT tenant's
// own camp lists — so the roster only means anything inside the saga that owns
// the tenant. Only the political-state saga implements these endpoints, so a
// tenant served by another backend is refused here with a reason, rather than
// proxied into a 404 that would read as "no roster yet".
// Answers on res and returns null when the call must not be proxied.
const ROSTER_TYPES = ['political', 'state'];
const rosterTarget = async (req, res) => {
  const { tenantId, type } = req.params;
  if (!ROSTER_TYPES.includes(type)) {
    res.status(400).json({ message: 'A stance roster exists only for political and state tenants' });
    return null;
  }
  if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
    res.status(403).json({ message: `No permission to manage ${type} tenants` });
    return null;
  }
  const api = await apiForTenant(tenantId, type);
  if (api !== STATE_SAGA_API) {
    res.status(409).json({ message: 'This tenant is not served by the political-state saga, which owns the stance roster' });
    return null;
  }
  return `${api}/api/super-admin/tenants/${tenantId}/roster`;
};

// The saga answers 400 (parse failure) and 422 (the validation gate refused) with
// a body carrying errors/warnings. Forward it whole — the keyword proxies keep
// only .message, and a roster UI cannot explain a 422 without the gate payload.
const relayRosterError = (label, error, res) => {
  const data = error.response?.data;
  console.error(`[${label}]`, data || error.message);
  res.status(error.response?.status || 500).json(data || { message: error.message });
};

// ── Tenant mirror helpers ───────────────────────────────────────────────────
// Keep a synced copy of each tenant in the Super Admin DB. The Saga DB stays the
// source of truth the tenant app reads from; these never throw into the request
// path (a mirror hiccup must not fail the real create/update/delete).
const upsertTenantMirror = async (id, type, fields = {}) => {
  if (!id) return;
  try {
    const set = { type, updated_at: new Date(), synced_at: new Date() };
    for (const k of ['slug', 'name', 'status', 'plan', 'client_name', 'client_email', 'client_phone',
      'branding', 'political_config', 'police_config', 'state_config', 'location_config', 'ai_config', 'saga_backend', 'dns_record_id']) {
      if (fields[k] !== undefined) set[k] = fields[k];
    }
    await TenantMirror.findOneAndUpdate(
      { id },
      { $set: set, $setOnInsert: { id, created_at: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (err) {
    console.error('[tenantMirror:upsert]', err.message);
  }
};

const deleteTenantMirror = async (id) => {
  if (!id) return;
  try { await TenantMirror.deleteOne({ id }); }
  catch (err) { console.error('[tenantMirror:delete]', err.message); }
};

const superAdminController = {
  // Authentication
  loginSuperAdmin: async (req, res) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ message: 'Email and password required' });
      }

      const superAdmin = await SuperAdmin.findOne({ email });

      if (!superAdmin || !superAdmin.is_active) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }

      const isMatch = await bcrypt.compare(password, superAdmin.password);
      if (!isMatch) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }

      await SuperAdmin.findByIdAndUpdate(superAdmin._id, { last_login: new Date() });

      const token = jwt.sign(
        {
          id: superAdmin.id,
          email: superAdmin.email,
          full_name: superAdmin.full_name,
          permissions: superAdmin.permissions,
          // Token audience: authMiddleware.protect admits only this type.
          typ: 'superadmin'
        },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );

      res.json({
        ok: true,
        token,
        super_admin: {
          id: superAdmin.id,
          email: superAdmin.email,
          full_name: superAdmin.full_name,
          permissions: superAdmin.permissions
        }
      });
    } catch (error) {
      console.error('[loginSuperAdmin]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Get all tenants from both systems
  getAllTenants: async (req, res) => {
    try {
      const tenants = {
        political: [],
        police: [],
        state: [],
        total: 0
      };

      // Fetch a tenant list from one backend (no permission gating here — callers
      // decide what's allowed) and tag each with where it actually lives (needed
      // below since political-type tenants can now live in either the legacy
      // standalone app or the merged political-state saga app).
      const fetchList = async (base, sagaBackend) => {
        try {
          const response = await axios.get(`${base}/api/super-admin/tenants`, { headers: svcHeaders(), timeout: 8000 });
          if (!response.data.ok) return [];
          return (response.data.tenants || []).map((t) => ({ ...t, saga_backend: sagaBackend }));
        } catch (err) {
          console.error(`Failed to fetch tenants from ${base}:`, err.response?.status, err.response?.data?.message || err.message);
          return [];
        }
      };

      const canPolitical = !!req.superAdmin.permissions?.manage_political_tenants;
      const canState = !!req.superAdmin.permissions?.manage_state_tenants;
      const canPolice = !!req.superAdmin.permissions?.manage_police_tenants;

      // political-state saga hosts BOTH monitoring scopes of the merged "Political
      // Saga" product — a single list call there returns a mix of type:'political'
      // (single politician) and type:'state' (state party) tenants; split by type
      // after fetching. The legacy standalone app only ever has type:'political'
      // tenants (those onboarded before the merge).
      const [legacyPolitical, merged, police] = await Promise.all([
        canPolitical ? fetchList(POLITICAL_SAGA_API, 'political_saga_legacy') : Promise.resolve([]),
        (canPolitical || canState) ? fetchList(STATE_SAGA_API, 'political_state_saga') : Promise.resolve([]),
        canPolice ? fetchList(POLICE_SAGA_API, 'police_saga') : Promise.resolve([]),
      ]);

      tenants.political = canPolitical ? [...legacyPolitical, ...merged.filter((t) => t.type === 'political')] : [];
      tenants.state = canState ? merged.filter((t) => t.type === 'state') : [];
      tenants.police = police;

      const all = [...tenants.political, ...tenants.police, ...tenants.state];
      tenants.total = all.length;

      res.json({
        ok: true,
        tenants,
        summary: {
          total_tenants: tenants.total,
          political_tenants: tenants.political.length,
          police_tenants: tenants.police.length,
          state_tenants: tenants.state.length,
          active_tenants: all.filter(t => t.status === 'active').length,
          trial_tenants: all.filter(t => t.status === 'trial').length
        }
      });
    } catch (error) {
      console.error('[getAllTenants]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Create tenant in specified system (political, state or police)
  createTenant: async (req, res) => {
    try {
      const { type, ...tenantData } = req.body;

      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type. Must be political, state or police.' });
      }

      // Check permission
      const permissionKey = permKeyFor(type);
      if (!req.superAdmin.permissions?.[permissionKey]) {
        return res.status(403).json({ message: `No permission to create ${type} tenants` });
      }

      // Route to appropriate backend. Brand-new tenants never need the legacy
      // lookup path — political AND state (both monitoring scopes of the merged
      // "Political Saga" product) always go to the merged political-state saga app;
      // police is unchanged. Nothing pre-existing to fall back to here.
      const backendUrl = type === 'police' ? POLICE_SAGA_API : STATE_SAGA_API;
      const sagaBackend = type === 'police' ? 'police_saga' : 'political_state_saga';
      const endpoint = `${backendUrl}/api/super-admin/onboarding/complete`;

      // Refuse a taken address now, before a tenant and its database exist. Police
      // tenants have their own DNS, which is not managed here.
      if (type !== 'police') {
        const problem = await tenantDns.whyNotAvailable(tenantDns.slugFor(tenantData));
        if (problem) return res.status(409).json({ message: problem });
      }

      // Onboarding builds the tenant's own database — every collection and index
      // the app expects — before it answers, which takes appreciably longer than
      // an ordinary API call (tens of seconds against a remote cluster). The old
      // 15s budget expired mid-provision: the saga went on to finish and the
      // tenant really was created, but this side reported a failure and skipped
      // the mirror write, leaving a tenant the Super Admin DB knew nothing about.
      const response = await axios.post(
        endpoint,
        { ...tenantData, type },
        { headers: svcHeaders(), timeout: Number(process.env.TENANT_ONBOARDING_TIMEOUT_MS) || 120000 }
      );

      // Log creation in super admin
      console.log(`[Super Admin] Created ${type} tenant: ${tenantData.subdomain}`);

      // Mirror into the Super Admin DB. For political/state tenants the mirror
      // collection IS the saga's registry record, so only values the saga actually
      // stored are written back — never the raw form, which would wipe the defaults
      // the saga filled in (monitoring_languages, branding colours).
      const created = response.data.tenant || {};
      const dns = type === 'police' ? null : await tenantDns.addRecord(created.slug);
      await upsertTenantMirror(created.id, type, {
        saga_backend: sagaBackend,
        dns_record_id: dns?.record_id,
        slug: created.slug,
        name: created.name || tenantData.app_name || tenantData.name,
        status: created.status || 'active',
        plan: tenantData.plan,
        client_name: tenantData.client_name,
        client_email: tenantData.client_email,
        client_phone: tenantData.client_phone,
        // Police tenants live in another database, so their mirror is a true copy.
        branding: created.branding || (type === 'police' ? tenantData.branding : undefined),
        political_config: created.political_config,
        police_config: type === 'police' ? tenantData.police_config : undefined,
        state_config: created.state_config,
      });

      // Send Welcome Email to Client Admin if requested (defaults to true)
      const targetEmail = tenantData.client_email || tenantData.admin_email || response.data.admin_credentials?.email;
      const targetPassword = tenantData.password || tenantData.admin_password || response.data.admin_credentials?.password;
      const shouldSendEmail = tenantData.send_email !== false;
      
      if (shouldSendEmail && targetEmail && targetPassword) {
        // The configs the saga actually built win over what was submitted —
        // location_config and state_config are resolved server-side, so the mail
        // describes the workspace as provisioned rather than as requested.
        mailer.sendTenantWelcomeEmail({
          toEmail: targetEmail,
          password: targetPassword,
          loginUrl: response.data.subdomain_url,
          clientName: tenantData.client_name || tenantData.name || 'Admin',
          appName: tenantData.app_name || created.name || 'Saga Platform',
          type,
          slug: created.slug || tenantData.subdomain,
          plan: tenantData.plan,
          politicalConfig: created.political_config || tenantData.political_config,
          stateConfig: created.state_config || tenantData.state_config,
          policeConfig: created.police_config || tenantData.police_config,
        }).catch(err => logger.error('WelcomeEmailTrigger', err));
      }

      res.json({
        ok: true,
        message: `${type.charAt(0).toUpperCase() + type.slice(1)} tenant created successfully`,
        tenant: response.data.tenant,
        admin_credentials: response.data.admin_credentials,
        subdomain_url: response.data.subdomain_url,
        dns,
        system: type
      });
    } catch (error) {
      console.error('[createTenant]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Update tenant status in specified system
  updateTenantStatus: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      const { status } = req.body;

      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }

      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }

      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/status`;

      const response = await axios.put(
        endpoint,
        { status },
        { headers: svcHeaders(), timeout: 8000 }
      );

      await upsertTenantMirror(tenantId, type, { status });

      res.json({
        ok: true,
        message: `Tenant status updated to ${status}`,
        tenant: response.data.tenant,
        system: type
      });
    } catch (error) {
      console.error('[updateTenantStatus]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Update a tenant's primary account (app name + admin email/password reset).
  // PUT /api/tenants/:tenantId/:type/account
  updateTenantPrimaryAccount: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/account`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });

      // Keep the Super Admin mirror in sync with the new app name / email.
      const mirror = {};
      if (req.body.app_name) mirror.name = String(req.body.app_name).trim();
      if (req.body.email) mirror.client_email = String(req.body.email).trim().toLowerCase();
      if (Object.keys(mirror).length) await upsertTenantMirror(tenantId, type, mirror);

      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[updateTenantPrimaryAccount]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/branding-upload  (base64 image → saga storage)
  uploadTenantBranding: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/branding-upload`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 30000, maxBodyLength: Infinity, maxContentLength: Infinity });
      res.json(response.data);
    } catch (error) {
      console.error('[uploadTenantBranding]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/branding-asset?path=/uploads/branding/x.png
  //
  // Branding images live on the tenant's saga backend and are stored as RELATIVE
  // urls, which is what the tenant app needs (it is same-origin with them). This
  // dashboard is a different origin, so a relative url would resolve against the
  // dashboard itself and 404. Stream the file through here instead.
  getTenantBrandingAsset: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });

      // Only ever proxy files out of the saga's public uploads directory — this
      // takes a caller-supplied path, so anything else would be an open relay.
      const rel = String(req.query.path || '');
      if (!/^\/uploads\/[A-Za-z0-9._/-]+$/.test(rel) || rel.includes('..')) {
        return res.status(400).json({ message: 'Invalid asset path' });
      }

      const target = `${await apiForTenant(tenantId, type)}${rel}`;
      const response = await axios.get(target, { responseType: 'arraybuffer', timeout: 15000 });

      res.set('Content-Type', response.headers['content-type'] || 'application/octet-stream');
      res.set('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(response.data));
    } catch (error) {
      console.error('[getTenantBrandingAsset]', error.response?.status || error.message);
      res.status(error.response?.status || 502).json({ message: 'Could not load branding asset' });
    }
  },

  // PUT /api/tenants/:tenantId/:type/branding  (targeted branding update)
  updateTenantBranding: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/branding`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });

      // Sync the Super Admin mirror's branding with the updated fields.
      try {
        const TenantMirror = require('../models/Tenant');
        const doc = await TenantMirror.findOne({ id: tenantId });
        const merged = { ...(doc?.branding || {}) };
        ['logo_url', 'politician_photo_url', 'favicon_url', 'primary_color', 'secondary_color', 'accent_color', 'app_name', 'tagline']
          .forEach((k) => { if (req.body[k] !== undefined) merged[k] = req.body[k]; });
        await upsertTenantMirror(tenantId, type, { branding: merged });
      } catch (e) { console.error('[tenantMirror:branding]', e.message); }

      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[updateTenantBranding]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // Get tenant details from appropriate system
  getTenantDetail: async (req, res) => {
    try {
      const { tenantId, type } = req.params;

      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }

      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }

      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}`;

      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 8000 });

      res.json({
        ok: true,
        tenant: response.data.tenant,
        system: type
      });
    } catch (error) {
      console.error('[getTenantDetail]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Update tenant configuration (branding / political_config / police_config / location / ai / features)
  updateTenant: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }

      // A subdomain change moves the tenant's DNS record with it.
      const newSlug = type !== 'police' && req.body.slug !== undefined ? String(req.body.slug || '').toLowerCase().trim() : null;
      const before = newSlug ? await TenantMirror.findOne({ id: tenantId }).select('slug dns_record_id').lean() : null;
      const renaming = !!before && before.slug !== newSlug;
      if (renaming) {
        const problem = await tenantDns.whyNotAvailable(newSlug);
        if (problem) return res.status(409).json({ message: problem });
      }

      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 8000 });

      // Keep the Super Admin mirror in sync with config edits. Political/state
      // tenants share this record with the saga's registry, so copy what the saga
      // stored (it rebuilds location_config on a state change), not the request.
      const saved = response.data.tenant || {};
      let dns = null;
      if (renaming) {
        dns = await tenantDns.addRecord(newSlug);
        // The tenant no longer answers on the old address, so that record goes either way.
        const removed = await tenantDns.removeRecord(before.slug, before.dns_record_id);
        if (removed && !removed.ok) dns = { ...dns, ok: false, message: `${dns.message} ${removed.message}` };
      }
      const pick = (k) => (req.body[k] === undefined ? undefined : (saved[k] !== undefined ? saved[k] : req.body[k]));
      await upsertTenantMirror(tenantId, type, {
        slug: saved.slug,
        // null when the new address was not added by us: nothing of ours to remove later.
        dns_record_id: dns ? dns.record_id || null : undefined,
        name: pick('name'),
        plan: pick('plan'),
        client_name: pick('client_name'),
        client_email: pick('client_email'),
        client_phone: pick('client_phone'),
        branding: pick('branding'),
        political_config: pick('political_config'),
        police_config: pick('police_config'),
        state_config: pick('state_config'),
        // location_config is left alone: the saga writes it (and rebuilds it on a
        // state change) directly on the shared record.
        ai_config: pick('ai_config')
      });

      res.json({ ok: true, tenant: response.data.tenant, dns, system: type });
    } catch (error) {
      console.error('[updateTenant]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Delete (terminate + purge) a tenant
  deleteTenant: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }

      // Read first: for political/state tenants the mirror IS the record being deleted.
      const mirror = type === 'police' ? null : await TenantMirror.findOne({ id: tenantId }).select('slug dns_record_id').lean();
      const purge = String(req.query.purge || 'false') === 'true';
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}?purge=${purge}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 15000 });

      // Remove the Super Admin mirror so it never points at a deleted tenant.
      await deleteTenantMirror(tenantId);
      const dns = await tenantDns.removeRecord(mirror?.slug, mirror?.dns_record_id);

      res.json({ ok: true, ...response.data, dns, system: type });
    } catch (error) {
      console.error('[deleteTenant]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Per-tenant usage stats (users, grievances/incidents, alerts, content, etc.)
  getTenantStats: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }

      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/stats`;
      // Comprehensive module-wise stats run many aggregations (incl. an
      // Alert→Content join) against Atlas; give large tenants enough headroom.
      // Forward filter/`only` query params so the Alerts filter bar works.
      const response = await axios.get(endpoint, {
        headers: svcHeaders(),
        params: { platform: req.query.platform, category: req.query.category, handle: req.query.handle, event: req.query.event, only: req.query.only },
        timeout: 30000
      });

      res.json({ ok: true, stats: response.data.stats, system: type });
    } catch (error) {
      console.error('[getTenantStats]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // Recent activity for a tenant
  getTenantActivity: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/activity`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 8000 });
      res.json({ ok: true, activity: response.data.activity || [], system: type });
    } catch (error) {
      console.error('[getTenantActivity]', error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Profile Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/profiles endpoints (service-key auth).
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/profiles
  // ── Candidate management (STATE product) — proxy to the state saga backend ──
  // GET /api/tenants/:tenantId/:type/candidates
  getTenantCandidates: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.get(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidates`, { headers: svcHeaders(), params: req.query, timeout: 10000 });
      res.json({ ok: true, candidates: r.data, system: type });
    } catch (error) {
      console.error('[getTenantCandidates]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // POST /api/tenants/:tenantId/:type/candidates
  createTenantCandidate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.post(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidates`, req.body, { headers: svcHeaders(), timeout: 20000 });
      res.status(r.status || 201).json(r.data);
    } catch (error) {
      console.error('[createTenantCandidate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // POST /api/tenants/:tenantId/:type/retag-grievances  (re-run location tagging over existing grievances)
  retagTenantGrievances: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (type !== 'state') return res.status(400).json({ message: 'Re-tagging is only for state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/retag-grievances`;
      const r = await axios.post(endpoint, {}, { headers: svcHeaders(), timeout: 120000 });
      res.json(r.data);
    } catch (error) {
      console.error('[retagTenantGrievances]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // POST /api/tenants/:tenantId/:type/candidate-photo-upload  (base64 image → saga disk storage)
  uploadTenantCandidatePhoto: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (type !== 'state') return res.status(400).json({ message: 'Candidates are only for state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidate-photo-upload`;
      const r = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 30000, maxBodyLength: Infinity, maxContentLength: Infinity });
      res.json(r.data);
    } catch (error) {
      console.error('[uploadTenantCandidatePhoto]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // PUT /api/tenants/:tenantId/:type/candidates/:candidateId
  updateTenantCandidate: async (req, res) => {
    try {
      const { tenantId, type, candidateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.put(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidates/${candidateId}`, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.json(r.data);
    } catch (error) {
      console.error('[updateTenantCandidate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // PUT /api/tenants/:tenantId/:type/candidates/:candidateId/constituency
  setTenantCandidateConstituency: async (req, res) => {
    try {
      const { tenantId, type, candidateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.put(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidates/${candidateId}/constituency`, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.json(r.data);
    } catch (error) {
      console.error('[setTenantCandidateConstituency]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // DELETE /api/tenants/:tenantId/:type/candidates/:candidateId
  deleteTenantCandidate: async (req, res) => {
    try {
      const { tenantId, type, candidateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.delete(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/candidates/${candidateId}`, { headers: svcHeaders(), timeout: 10000 });
      res.status(r.status || 200).json(r.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantCandidate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ── Booth roll import (proxied to the saga that owns the tenant's data) ────
  // The browser parses the ECI .json files and posts plain JSON batches, so
  // these are ordinary JSON proxies — no multipart across the two hops.
  // Batches are sized client-side to stay under this service's 10mb body cap.
  getTenantBoothImports: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.get(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports`, { headers: svcHeaders(), timeout: 30000 });
      res.json(r.data);
    } catch (error) {
      console.error('[getTenantBoothImports]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  createTenantBoothImport: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.post(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports`, req.body, { headers: svcHeaders(), timeout: 60000 });
      res.status(r.status || 201).json(r.data);
    } catch (error) {
      console.error('[createTenantBoothImport]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  getTenantBoothImport: async (req, res) => {
    try {
      const { tenantId, type, importId } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.get(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports/${importId}`, { headers: svcHeaders(), timeout: 30000 });
      res.json(r.data);
    } catch (error) {
      console.error('[getTenantBoothImport]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  // Batch of part files → ~9k voter inserts. Generous timeout, not the 10s default.
  uploadTenantBoothParts: async (req, res) => {
    try {
      const { tenantId, type, importId } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.post(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports/${importId}/parts`, req.body, { headers: svcHeaders(), timeout: 180000, maxBodyLength: Infinity, maxContentLength: Infinity });
      res.json(r.data);
    } catch (error) {
      console.error('[uploadTenantBoothParts]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  commitTenantBoothImport: async (req, res) => {
    try {
      const { tenantId, type, importId } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.post(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports/${importId}/commit`, req.body || {}, { headers: svcHeaders(), params: req.query, timeout: 180000 });
      res.json(r.data);
    } catch (error) {
      console.error('[commitTenantBoothImport]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  abortTenantBoothImport: async (req, res) => {
    try {
      const { tenantId, type, importId } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.delete(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports/${importId}`, { headers: svcHeaders(), timeout: 60000 });
      res.status(r.status || 200).json(r.data || { ok: true });
    } catch (error) {
      console.error('[abortTenantBoothImport]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
  setTenantBoothImportYear: async (req, res) => {
    try {
      const { tenantId, type, importId } = req.params;
      if (!['political', 'state'].includes(type)) return res.status(400).json({ message: 'Booth roll import is only for political/state tenants' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const r = await axios.put(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/booth-imports/${importId}/year`, req.body, { headers: svcHeaders(), timeout: 60000 });
      res.status(r.status || 200).json(r.data || { ok: true });
    } catch (error) {
      console.error('[setTenantBoothImportYear]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  getTenantProfiles: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles`;
      const response = await axios.get(endpoint, {
        headers: svcHeaders(),
        params: req.query,
        timeout: 10000
      });
      // Pass the paginated payload through ({ data, total, page, totalPages, platformCounts }).
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[getTenantProfiles]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // POST /api/tenants/:tenantId/:type/profiles
  createTenantProfile: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 20000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantProfile]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // PUT /api/tenants/:tenantId/:type/profiles/:profileId
  updateTenantProfile: async (req, res) => {
    try {
      const { tenantId, type, profileId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles/${profileId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 20000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantProfile]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/profiles/:profileId
  deleteTenantProfile: async (req, res) => {
    try {
      const { tenantId, type, profileId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles/${profileId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantProfile]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // PUT /api/tenants/:tenantId/:type/profiles/:profileId/toggle
  toggleTenantProfile: async (req, res) => {
    try {
      const { tenantId, type, profileId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles/${profileId}/toggle`;
      const response = await axios.put(endpoint, req.body || {}, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[toggleTenantProfile]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // GET /api/tenants/:tenantId/:type/profiles/:profileId/poi
  getTenantProfilePOI: async (req, res) => {
    try {
      const { tenantId, type, profileId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles/${profileId}/poi`;
      const response = await axios.get(endpoint, {
        headers: svcHeaders(),
        params: req.query,
        timeout: 10000
      });
      res.json(response.data);
    } catch (error) {
      console.error('[getTenantProfilePOI]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // POST /api/tenants/:tenantId/:type/profiles/:profileId/scan
  scanTenantProfile: async (req, res) => {
    try {
      const { tenantId, type, profileId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/profiles/${profileId}/scan`;
      const response = await axios.post(endpoint, req.body || {}, { headers: svcHeaders(), timeout: 30000 });
      res.json(response.data);
    } catch (error) {
      console.error('[scanTenantProfile]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({
        message: error.response?.data?.message || error.message
      });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Keyword Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/keywords endpoints (service-key auth).
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/keywords
  getTenantKeywords: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/keywords`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), params: req.query, timeout: 10000 });
      res.json({ ok: true, keywords: response.data, system: type });
    } catch (error) {
      console.error('[getTenantKeywords]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/keywords
  createTenantKeyword: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/keywords`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantKeyword]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/keywords/:keywordId
  deleteTenantKeyword: async (req, res) => {
    try {
      const { tenantId, type, keywordId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/keywords/${keywordId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantKeyword]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/keywords/scan
  scanTenantKeywords: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/keywords/scan`;
      const response = await axios.post(endpoint, req.body || {}, { headers: svcHeaders(), timeout: 60000 });
      res.json(response.data);
    } catch (error) {
      console.error('[scanTenantKeywords]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Stance-Roster Management — proxy to the political-state saga's
  // /api/super-admin/tenants/:tenantId/roster endpoints (service-key auth).
  // Upload/preview/commit of the entity roster, plus single-entity edits.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/roster
  getTenantRoster: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const response = await axios.get(base, { headers: svcHeaders(), timeout: 15000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('getTenantRoster', error, res);
    }
  },

  // PUT /api/tenants/:tenantId/:type/roster/camps — the ally/opposition party lists
  saveTenantRosterCamps: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const response = await axios.put(`${base}/camps`, req.body || {}, { headers: svcHeaders(), timeout: 20000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('saveTenantRosterCamps', error, res);
    }
  },

  // POST /api/tenants/:tenantId/:type/roster/preview — parse + gate, no write
  previewTenantRoster: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const response = await axios.post(`${base}/preview`, req.body || {}, { headers: svcHeaders(), timeout: 30000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('previewTenantRoster', error, res);
    }
  },

  // POST /api/tenants/:tenantId/:type/roster/commit
  commitTenantRoster: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const response = await axios.post(`${base}/commit`, req.body || {}, { headers: svcHeaders(), timeout: 30000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('commitTenantRoster', error, res);
    }
  },

  // POST   /api/tenants/:tenantId/:type/roster/entity        — add one
  // PUT    /api/tenants/:tenantId/:type/roster/entity/:key   — edit one
  saveTenantRosterEntity: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const { key } = req.params;
      // On an edit the key in the path is authoritative on the saga side too, so
      // an edit can never silently become an insert under a different key.
      const url = key ? `${base}/entity/${encodeURIComponent(key)}` : `${base}/entity`;
      const response = key
        ? await axios.put(url, req.body || {}, { headers: svcHeaders(), timeout: 20000 })
        : await axios.post(url, req.body || {}, { headers: svcHeaders(), timeout: 20000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('saveTenantRosterEntity', error, res);
    }
  },

  // DELETE /api/tenants/:tenantId/:type/roster/entity/:key — deactivates, keeps the row
  deleteTenantRosterEntity: async (req, res) => {
    try {
      const base = await rosterTarget(req, res);
      if (!base) return undefined;
      const url = `${base}/entity/${encodeURIComponent(req.params.key)}`;
      const response = await axios.delete(url, { headers: svcHeaders(), params: req.query, timeout: 20000 });
      return res.json(response.data);
    } catch (error) {
      return relayRosterError('deleteTenantRosterEntity', error, res);
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Report-Template Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/templates endpoints (service-key auth).
  // These are the legal-notice report templates selected during escalation report
  // generation; they are tenant-scoped (tenant_id) on the Saga backend.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/templates
  getTenantTemplates: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), params: req.query, timeout: 15000 });
      res.json({ ok: true, templates: response.data, system: type });
    } catch (error) {
      console.error('[getTenantTemplates]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/templates/:templateId
  getTenantTemplate: async (req, res) => {
    try {
      const { tenantId, type, templateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates/${templateId}`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 15000 });
      res.json(response.data);
    } catch (error) {
      console.error('[getTenantTemplate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/templates  (body: { name, platform?, is_default?, file_base64 })
  createTenantTemplate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates`;
      const response = await axios.post(endpoint, req.body, {
        headers: svcHeaders(), timeout: 30000, maxBodyLength: Infinity, maxContentLength: Infinity
      });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantTemplate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/templates/parse  (body: { file_base64 })
  // Converts an uploaded DOCX to editable HTML (the "Parse & Edit" flow) without
  // creating a template record yet.
  parseTenantTemplate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates/parse`;
      const response = await axios.post(endpoint, req.body, {
        headers: svcHeaders(), timeout: 30000, maxBodyLength: Infinity, maxContentLength: Infinity
      });
      res.status(response.status || 200).json(response.data);
    } catch (error) {
      console.error('[parseTenantTemplate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/templates/:templateId/content
  updateTenantTemplateContent: async (req, res) => {
    try {
      const { tenantId, type, templateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates/${templateId}/content`;
      const response = await axios.put(endpoint, req.body, {
        headers: svcHeaders(), timeout: 30000, maxBodyLength: Infinity, maxContentLength: Infinity
      });
      res.status(response.status || 200).json(response.data);
    } catch (error) {
      console.error('[updateTenantTemplateContent]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/templates/:templateId/default
  setTenantTemplateDefault: async (req, res) => {
    try {
      const { tenantId, type, templateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates/${templateId}/default`;
      const response = await axios.put(endpoint, req.body || {}, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 200).json(response.data);
    } catch (error) {
      console.error('[setTenantTemplateDefault]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/templates/:templateId
  deleteTenantTemplate: async (req, res) => {
    try {
      const { tenantId, type, templateId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/templates/${templateId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantTemplate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Policy-Mapping Management (Policy Manager) — proxy to the appropriate
  // Saga backend's /api/super-admin/tenants/:tenantId/policies endpoints
  // (service-key auth). Category → legal-section + platform-policy mappings;
  // tenant-scoped on the Saga backend and tenant-aware in the analysis engine.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/policies
  getTenantPolicies: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/policies`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), params: req.query, timeout: 15000 });
      res.json({ ok: true, policies: response.data, system: type });
    } catch (error) {
      console.error('[getTenantPolicies]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/policies
  createTenantPolicy: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/policies`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantPolicy]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/policies/:policyId
  updateTenantPolicy: async (req, res) => {
    try {
      const { tenantId, type, policyId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/policies/${policyId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 200).json(response.data);
    } catch (error) {
      console.error('[updateTenantPolicy]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/policies/:policyId
  deleteTenantPolicy: async (req, res) => {
    try {
      const { tenantId, type, policyId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/policies/${policyId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantPolicy]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Event Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/events endpoints (service-key auth).
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/events  (?status=)
  getTenantEvents: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/events`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), params: req.query, timeout: 10000 });
      res.json({ ok: true, events: response.data, system: type });
    } catch (error) {
      console.error('[getTenantEvents]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/events
  createTenantEvent: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/events`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantEvent]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/events/:eventId
  updateTenantEvent: async (req, res) => {
    try {
      const { tenantId, type, eventId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/events/${eventId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantEvent]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/events/:eventId
  deleteTenantEvent: async (req, res) => {
    try {
      const { tenantId, type, eventId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/events/${eventId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantEvent]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/events/:eventId/:action  (pause|resume|archive|scan)
  eventActionTenantEvent: async (req, res) => {
    try {
      const { tenantId, type, eventId, action } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!['pause', 'resume', 'archive', 'scan'].includes(action)) {
        return res.status(400).json({ message: 'Invalid event action' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/events/${eventId}/${action}`;
      // Scan can take a while (fetch + analyse); give it a generous timeout.
      const timeout = action === 'scan' ? 60000 : 10000;
      const response = await axios.post(endpoint, req.body || {}, { headers: svcHeaders(), timeout });
      res.json(response.data);
    } catch (error) {
      console.error('[eventActionTenantEvent]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Grievance Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/grievance-* endpoints (service-key auth).
  //
  // Config = the monitored "mention handles" (GrievanceSource) CRUD. Analytics is
  // read-only and DIFFERS by tenant type: political adds sentiment + category +
  // topic analytics; police is workflow-status driven (total/pending/escalated).
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/grievance-sources  (?platform=)
  // ── BluGate credentials (proxied to the tenant's saga backend) ──────────
  // BluGate issues ONE API key + client code per tenant; the same pair serves
  // every platform. They are stored in that tenant's own database by the saga
  // backend — this side only forwards. Credentials travel one way: responses
  // report whether a value is set, never the value, so nothing sensitive
  // reaches the dashboard or its network log.

  // GET .../database and POST .../database/{login|rotate-password|connection-string}
  tenantDatabase: async (req, res) => {
    try {
      const { tenantId, type, action } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      if (action && !['login', 'rotate-password', 'connection-string'].includes(action)) {
        return res.status(404).json({ message: 'Unknown action' });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${encodeURIComponent(tenantId)}/database${action ? `/${action}` : ''}`;
      const response = await axios({
        method: req.method, url: endpoint, timeout: 45000,
        headers: { ...svcHeaders(), 'x-super-admin': req.superAdmin.email || '' },
        ...(req.method === 'POST' ? { data: {} } : {}),
      });
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[tenantDatabase]', error.response?.data?.message || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  getTenantBlugate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/blugate`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[getTenantBlugate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  updateTenantBlugate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/blugate`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[updateTenantBlugate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  deleteTenantBlugate: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/blugate`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[deleteTenantBlugate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // Verifies the stored credentials against the live gateway for one platform,
  // so a wrong key is caught while the operator is still on the screen rather
  // than by a silent monitoring failure hours later. Generous timeout: real call.
  testTenantBlugate: async (req, res) => {
    try {
      const { tenantId, type, slug } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/blugate/test/${encodeURIComponent(slug)}`;
      const response = await axios.post(endpoint, {}, { headers: svcHeaders(), timeout: 30000 });
      res.json({ ...response.data, system: type });
    } catch (error) {
      console.error('[testTenantBlugate]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  getTenantGrievanceSources: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/grievance-sources`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), params: req.query, timeout: 10000 });
      res.json({ ok: true, sources: response.data, system: type });
    } catch (error) {
      console.error('[getTenantGrievanceSources]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/grievance-sources
  createTenantGrievanceSource: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/grievance-sources`;
      // Adding a source triggers a live X/Facebook profile lookup → allow time.
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 20000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantGrievanceSource]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/grievance-sources/:sourceId
  updateTenantGrievanceSource: async (req, res) => {
    try {
      const { tenantId, type, sourceId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/grievance-sources/${sourceId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantGrievanceSource]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/grievance-sources/:sourceId
  deleteTenantGrievanceSource: async (req, res) => {
    try {
      const { tenantId, type, sourceId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/grievance-sources/${sourceId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantGrievanceSource]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/grievance-analytics
  // Bundles the read-only grievance visuals for the config page. Always returns
  // stats + platform-wise dashboard; for political tenants it additionally returns
  // sentiment (positive/moderate/negative) and category/topic analytics.
  getTenantGrievanceAnalytics: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }

      const base = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}`;
      const cfg = { headers: svcHeaders(), params: req.query, timeout: 12000 };
      const safeGet = async (url) => {
        try {
          const r = await axios.get(url, cfg);
          return r.data;
        } catch (err) {
          console.error('[getTenantGrievanceAnalytics] sub-request failed:', url, err.response?.status, err.message);
          return null;
        }
      };

      const requests = [safeGet(`${base}/grievance-stats`), safeGet(`${base}/grievance-dashboard`)];
      if (type === 'political') {
        requests.push(safeGet(`${base}/grievance-sentiment`), safeGet(`${base}/grievance-categories`));
      }
      const [stats, dashboard, sentiment, categories] = await Promise.all(requests);

      res.json({
        ok: true,
        system: type,
        stats: stats || null,
        dashboard: dashboard || null,
        ...(type === 'political' ? { sentiment: sentiment || null, categories: categories || null } : {})
      });
    } catch (error) {
      console.error('[getTenantGrievanceAnalytics]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Threshold / Configuration Management — proxy to the appropriate Saga
  // backend's /api/super-admin/tenants/:tenantId/settings + /alert-thresholds
  // endpoints (service-key auth). Controls the monitoring frequency matrix, event
  // & grievance intervals, risk levels (Settings.api_config) and viral velocity
  // thresholds (AlertThreshold) — all tenant-scoped.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/settings
  getTenantSettings: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/settings`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, settings: response.data, system: type });
    } catch (error) {
      console.error('[getTenantSettings]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/settings
  updateTenantSettings: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/settings`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantSettings]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/alert-thresholds
  getTenantAlertThresholds: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to view ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/alert-thresholds`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, thresholds: response.data, system: type });
    } catch (error) {
      console.error('[getTenantAlertThresholds]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/alert-thresholds/bulk
  updateTenantAlertThresholds: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/alert-thresholds/bulk`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantAlertThresholds]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Access Management — proxy to the appropriate Saga backend's
  // /api/super-admin/tenants/:tenantId/(users|access-pages) endpoints. Lets the
  // super admin create application users for a tenant and assign page/feature
  // permissions. All tenant-scoped on the saga side.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/tenants/:tenantId/:type/access-pages
  getTenantAccessPages: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to view ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/access-pages`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, pages: response.data, system: type });
    } catch (error) {
      console.error('[getTenantAccessPages]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/users
  getTenantUsers: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to view ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json({ ok: true, users: response.data, system: type });
    } catch (error) {
      console.error('[getTenantUsers]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/tenants/:tenantId/:type/users
  createTenantUser: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users`;
      const response = await axios.post(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 201).json(response.data);
    } catch (error) {
      console.error('[createTenantUser]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/users/:userId
  updateTenantUser: async (req, res) => {
    try {
      const { tenantId, type, userId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users/${userId}`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantUser]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // DELETE /api/tenants/:tenantId/:type/users/:userId
  deleteTenantUser: async (req, res) => {
    try {
      const { tenantId, type, userId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users/${userId}`;
      const response = await axios.delete(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.status(response.status || 200).json(response.data || { ok: true });
    } catch (error) {
      console.error('[deleteTenantUser]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/users/:userId/permissions
  getTenantUserPermissions: async (req, res) => {
    try {
      const { tenantId, type, userId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to view ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users/${userId}/permissions`;
      const response = await axios.get(endpoint, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[getTenantUserPermissions]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/users/:userId/permissions
  updateTenantUserPermissions: async (req, res) => {
    try {
      const { tenantId, type, userId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/users/${userId}/permissions`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 10000 });
      res.json(response.data);
    } catch (error) {
      console.error('[updateTenantUserPermissions]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/tenants/:tenantId/:type/location  (assign/change the constituency map)
  updateTenantLocation: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (type !== 'political') return res.status(400).json({ message: 'Constituency maps apply to political tenants only' });
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/location`;
      const response = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });

      // keep the mirror's location_config in sync
      if (response.data?.tenant?.location_config) {
        await upsertTenantMirror(tenantId, type, { location_config: response.data.tenant.location_config });
      }
      res.json({ ok: true, ...response.data, system: type });
    } catch (error) {
      console.error('[updateTenantLocation]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  /**
   * GET  /api/tenants/:tenantId/:type/segment-vocabulary
   * PUT  /api/tenants/:tenantId/:type/segment-vocabulary
   *
   * Mandals/taluks and free-form AC keywords — the two parts of the
   * constituency master the bundled map cannot supply.
   *
   * Allows BOTH 'political' and 'state', unlike updateTenantLocation above.
   * That route rebuilds a config from a single-seat map pick, which is
   * meaningless for a whole-state tenant; this one edits the vocabulary of one
   * segment, and a state tenant has the most segments of anybody — refusing it
   * would lock the feature out of exactly the tenants that need it.
   */
  listSegmentVocabulary: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Segment vocabulary applies to political and state tenants only' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/segment-vocabulary`;
      const r = await axios.get(endpoint, { headers: svcHeaders(), timeout: 15000 });
      res.json({ ok: true, ...r.data, system: type });
    } catch (error) {
      console.error('[listSegmentVocabulary]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  updateSegmentVocabulary: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'state'].includes(type)) {
        return res.status(400).json({ message: 'Segment vocabulary applies to political and state tenants only' });
      }
      if (!req.superAdmin.permissions?.[permKeyFor(type)]) {
        return res.status(403).json({ message: `No permission to manage ${type} tenants` });
      }
      const endpoint = `${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/segment-vocabulary`;
      const r = await axios.put(endpoint, req.body, { headers: svcHeaders(), timeout: 15000 });
      // No mirror update: the mirror holds location_config for the map picker,
      // and this endpoint returns one segment, not the whole config — writing a
      // partial object there would blank the other seats in the mirror.
      res.json({ ok: true, ...r.data, system: type });
    } catch (error) {
      console.error('[updateSegmentVocabulary]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // GET /api/tenants/:tenantId/:type/default-prompts  (default AI prompts for the editor)
  getTenantDefaultPrompts: async (req, res) => {
    try {
      const { tenantId, type } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid tenant type' });
      const r = await axios.get(`${await apiForTenant(tenantId, type)}/api/super-admin/tenants/${tenantId}/default-prompts`, { headers: svcHeaders(), timeout: 10000 });
      res.json(r.data);
    } catch (error) {
      console.error('[getTenantDefaultPrompts]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────
  //  MAP REFERENCE (proxied to the owning product's map library)
  //  Used by the onboarding / config map picker. Each product ships its own
  //  India geographic data, so we proxy to the backend named by ?product=
  //  (state -> state saga, political -> political saga). Police has no maps.
  // ───────────────────────────────────────────────────────────────
  getMapStates: async (req, res) => {
    try {
      const r = await axios.get(`${mapApiFor(req)}/api/map-reference/states`, { timeout: 10000 });
      res.json(r.data);
    } catch (error) {
      console.error('[getMapStates]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  getMapState: async (req, res) => {
    try {
      const r = await axios.get(`${mapApiFor(req)}/api/map-reference/states/${encodeURIComponent(req.params.slug)}`, { timeout: 10000 });
      res.json(r.data);
    } catch (error) {
      console.error('[getMapState]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  getMapStateGeojson: async (req, res) => {
    try {
      const r = await axios.get(`${mapApiFor(req)}/api/map-reference/states/${encodeURIComponent(req.params.slug)}/geojson`, { timeout: 20000, maxContentLength: Infinity });
      res.set('Cache-Control', 'public, max-age=86400');
      res.json(r.data);
    } catch (error) {
      console.error('[getMapStateGeojson]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  resolveMapConstituency: async (req, res) => {
    try {
      const { slug } = req.params;
      const { level = 'pc', value } = req.query;
      const r = await axios.get(`${mapApiFor(req)}/api/map-reference/states/${encodeURIComponent(slug)}/resolve`, {
        params: { level, value }, timeout: 10000,
      });
      res.json(r.data);
    } catch (error) {
      console.error('[resolveMapConstituency]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // States + districts reference list (Super Admin's own DB) for the onboarding
  // State select / District multi-select pickers — independent of the map library.
  getStatesDistricts: async (req, res) => {
    try {
      const rows = await StatesDistricts.find({}).sort({ stateName: 1 }).lean();
      res.json({
        states: rows.map((r) => ({
          state: r.stateName,
          districts: (r.districts || []).map((d) => d.name).sort(),
        })),
      });
    } catch (error) {
      console.error('[getStatesDistricts]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // Get system health (check all Saga backends)
  getSystemHealth: async (req, res) => {
    try {
      const health = {
        ok: true,
        systems: {
          political: { status: 'checking' },
          state: { status: 'checking' },
          police: { status: 'checking' },
          super_admin: { status: 'up', message: 'Super Admin API responding' }
        }
      };

      await Promise.all([
        ['political', 'Political Saga', POLITICAL_SAGA_API],
        ['state', 'Political-State Saga', STATE_SAGA_API],
        ['police', 'Police Saga', POLICE_SAGA_API],
      ].map(async ([key, label, base]) => {
        try {
          await axios.get(`${base}/api/health`, { timeout: 5000 });
          health.systems[key] = { status: 'up', message: `${label} API responding` };
        } catch (err) {
          health.systems[key] = { status: 'down', message: `${label} API unavailable: ${err.message}` };
          health.ok = false;
        }
      }));

      res.status(200).json(health);
    } catch (error) {
      console.error('[getSystemHealth]', error);
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  },

  getSmtpConfig: async (req, res) => {
    try {
      let config = await SmtpConfig.findOne({});
      if (!config) {
        config = {
          mailDriver: 'SMTP',
          host: '',
          port: 587,
          encryption: 'TLS',
          username: '',
          password: '',
          senderName: '',
          senderEmail: '',
          replyToEmail: '',
          timeout: 30,
          enabled: false
        };
      } else {
        config = config.toObject();
        if (config.password) {
          config.password = '********';
        }
      }
      res.json({ ok: true, config });
    } catch (error) {
      logger.error('superAdmin:getSmtpConfig', error);
      res.status(500).json({ message: error.message });
    }
  },

  saveSmtpConfig: async (req, res) => {
    try {
      const {
        mailDriver,
        host,
        port,
        encryption,
        username,
        password,
        senderName,
        senderEmail,
        replyToEmail,
        timeout,
        enabled
      } = req.body;

      let config = await SmtpConfig.findOne({});
      if (!config) {
        config = new SmtpConfig();
      }

      config.mailDriver = mailDriver || 'SMTP';
      config.host = host || '';
      config.port = Number(port) || 587;
      config.encryption = encryption || 'TLS';
      config.username = username || '';
      config.senderName = senderName || '';
      config.senderEmail = senderEmail || '';
      config.replyToEmail = replyToEmail || '';
      config.timeout = Number(timeout) || 30;
      config.enabled = enabled !== undefined ? Boolean(enabled) : false;

      if (password && password !== '********') {
        config.password = encrypt(password);
      }

      await config.save();
      
      const configObj = config.toObject();
      if (configObj.password) {
        configObj.password = '********';
      }
      res.json({ ok: true, message: 'SMTP settings saved successfully', config: configObj });
    } catch (error) {
      logger.error('superAdmin:saveSmtpConfig', error);
      res.status(500).json({ message: error.message });
    }
  },

  testSmtpConnection: async (req, res) => {
    try {
      const {
        host,
        port,
        encryption,
        username,
        password,
        senderEmail,
        senderName
      } = req.body;

      let realPassword = password;
      if (password === '********') {
        const saved = await SmtpConfig.findOne({});
        if (saved) {
          realPassword = decrypt(saved.password);
        }
      }

      if (!host || !username || !realPassword) {
        return res.status(400).json({ message: 'Host, username, and password are required to test connection.' });
      }

      const secure = encryption === 'SSL';
      const transporter = nodemailer.createTransport({
        host,
        port: Number(port) || 587,
        secure,
        auth: {
          user: username,
          pass: realPassword
        },
        tls: {
          rejectUnauthorized: false
        }
      });

      // Verify connection config
      await transporter.verify();

      // Send a test email to the sender email
      const mailOptions = {
        from: `"${senderName || 'SAGA SMTP Test'}" <${senderEmail || username}>`,
        to: senderEmail || username,
        subject: 'SAGA SMTP Test Connection',
        text: 'This is a test email from SAGA Super Admin panel confirming your SMTP configurations are correct!',
        html: `<p>This is a test email from SAGA Super Admin panel confirming your SMTP configurations are correct!</p>`
      };

      await transporter.sendMail(mailOptions);
      res.json({ ok: true, message: 'SMTP connection verified and test email sent successfully!' });
    } catch (error) {
      logger.error('superAdmin:testSmtpConnection', error);
      res.status(500).json({ message: `SMTP connection failed: ${error.message}` });
    }
  }
};

module.exports = superAdminController;
