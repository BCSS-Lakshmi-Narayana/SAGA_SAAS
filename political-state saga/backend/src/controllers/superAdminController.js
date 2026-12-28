const Tenant = require('../models/Tenant');
const User = require('../models/User');
const SuperAdmin = require('../models/SuperAdmin');
const Settings = require('../models/Settings');
const Keyword = require('../models/Keyword');
const Grievance = require('../models/Grievance');
const Alert = require('../models/Alert');
const Content = require('../models/Content');
const AuditLog = require('../models/AuditLog');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const { isPerTenant, hasOwnLogins, openTenant, closeTenant, dbNameFor } = require('../config/tenantConnections');
const tenantDbUsers = require('../services/tenantDbUsers');
const { runWithTenant } = require('../config/tenantContext');
const { defaultLanguagesForState } = require('../utils/stateLanguages');

// "a, b ; c" or ['a','b'] → ['a','b','c'] (trimmed, de-duplicated).
const listOf = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[,;\n]/))
  .map((x) => String(x || '').trim()).filter(Boolean))];
// The client's own camp: its party name plus any short codes given as aliases.
const partyCodes = (name, aliases) => listOf([name, ...listOf(aliases)]).map((c) => c.toUpperCase());

/**
 * Starting data for a political (single-politician) tenant, run inside its
 * tenant scope at onboarding. Idempotent: every write is an upsert.
 */
const seedPoliticalStart = async (tenantId, pc) => {
  const RssKeyword = require('../models/RssKeyword');
  const PoliticalEntity = require('../models/PoliticalEntity');
  const { normalizeRow } = require('../services/stance/rosterImport');

  const leader = String(pc.politician_name || '').trim();
  const party = String(pc.party_name || '').trim();
  const words = listOf(pc.default_keywords).length
    ? listOf(pc.default_keywords)
    : listOf([leader, ...listOf(pc.politician_aliases), party, ...listOf(pc.party_aliases)]);
  const lang = (listOf(pc.monitoring_languages).find((l) => l !== 'en')) || 'en';

  for (const word of words) {
    const kw = word.toLowerCase();
    await Keyword.updateOne(
      { tenant_id: tenantId, keyword: word, kind: 'keyword', constituency: null },
      { $setOnInsert: { id: uuidv4(), tenant_id: tenantId, keyword: word, kind: 'keyword',
        category: 'other', is_party_wide: true, owner_user_id: null, is_active: true } },
      { upsert: true },
    ).catch((e) => console.warn(`[onboarding] keyword "${word}": ${e.message}`));
    // News keywords are filed under English; a script keyword under its language.
    const kwLang = /^[\x00-\x7F]+$/.test(word) ? 'en' : lang;
    await RssKeyword.updateOne(
      { tenant_id: tenantId, keyword: kw },
      { $setOnInsert: { tenant_id: tenantId, keyword: kw, language: kwLang, is_active: true, source: 'config', added_by: 'onboarding' } },
      { upsert: true },
    ).catch((e) => console.warn(`[onboarding] news keyword "${kw}": ${e.message}`));
  }

  // Minimal roster with explicit camps — never inferred from a party name.
  const rows = [];
  if (leader) {
    rows.push({ canonical: leader, type: 'person', alignment: 'ally', is_primary_target: true,
      aliases: listOf(pc.politician_aliases).join(';'), party: (pc.ally_party_codes || [])[0] || party,
      constituency: pc.constituency || '', role: pc.position_title || '' });
  }
  if (party) {
    rows.push({ canonical: party, type: 'party', alignment: 'ally', aliases: listOf(pc.party_aliases).join(';') });
  }
  for (const opp of listOf(pc.opposition_party_codes)) {
    rows.push({ canonical: opp, type: 'party', alignment: 'opposition' });
  }
  const config = { ally_party_codes: pc.ally_party_codes || [], opposition_party_codes: pc.opposition_party_codes || [] };
  for (let i = 0; i < rows.length; i++) {
    const { row, errors } = normalizeRow(rows[i], { tenantId, config, source: 'manual', index: i });
    if (!row || (errors && errors.length)) {
      console.warn(`[onboarding] roster row "${rows[i].canonical}" skipped: ${(errors || []).join('; ')}`);
      continue;
    }
    await PoliticalEntity.updateOne(
      { tenant_id: tenantId, key: row.key },
      { $setOnInsert: { ...row, tenant_id: tenantId } },
      { upsert: true },
    ).catch((e) => console.warn(`[onboarding] roster "${row.key}": ${e.message}`));
  }

  // roster_set is set only by the validation gate, the same as every other roster path.
  const { validateRoster } = require('../services/stance/rosterValidator');
  const entities = await PoliticalEntity.find({ tenant_id: tenantId }).lean();
  const gate = validateRoster({ entities, config: pc });
  const set = { 'onboarding.roster_set': !!gate.ok, 'political_config.roster_as_of': new Date() };
  if (gate.ok) set['onboarding.roster_validated_at'] = new Date();
  else console.warn(`[onboarding] roster gate failed: ${(gate.findings || []).map((f) => f.code).join(', ')}`);
  await Tenant.updateOne({ id: tenantId }, { $set: set });
};

// Base domain this app's tenant subdomains live under (e.g. politicalsaga.com →
// <slug>.politicalsaga.com). Configured per deployment; falls back to saga.in.
const TENANT_BASE_DOMAIN = process.env.TENANT_BASE_DOMAIN || 'saga.in';

// Subdomain slug rule: 3–40 chars, lowercase letters/numbers/hyphens, no leading
// or trailing hyphen. Shared by onboarding + slug-edit validation.
const SLUG_RE = /^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?$/;

// The host a tenant is reached at by convention. Stored on the tenant as `domain`
// at creation so the workspace URL is a fact in the database rather than
// something every caller re-derives — and so it can simply be edited when a
// tenant needs a host the convention cannot express (a vanity domain, or plain
// "localhost" during development).
const domainForSlug = (slug) => `${slug}.${TENANT_BASE_DOMAIN}`.toLowerCase();

// Existing tenant-facing controllers. The super admin reuses these EXACT functions
// (no reimplementation) so profiles created/edited from the super admin behave
// identically to those created by the tenant — same Source creation, POI linking,
// background scan (tenant-tagged via source.tenant_id) and audit logging.
const sourceController = require('./sourceController');
const poiController = require('./poiController');
const keywordController = require('./keywordController');
const mapReference = require('../services/mapReferenceService');

/**
 * Build a tenant location_config from a chosen constituency (the map picker
 * selection). Resolved server-side from the bundled map library so the data
 * (AC segments + villages + district map) is authoritative and tenant-isolated.
 * Returns null when no/invalid selection so the caller can fall back.
 */
function buildLocationConfigFromSelection(sel) {
  if (!sel || !sel.state_slug || !sel.constituency) return null;
  const resolved = mapReference.resolveConstituency(sel.state_slug, sel.level || 'pc', sel.constituency);
  if (!resolved) return null;

  const villagesByAc = resolved.villages_by_ac || {};
  const city_to_district_map = {};
  const assembly_segments = resolved.assembly_segments.map((seg) => {
    const key = seg.ac_key || mapReference.normAC(seg.name);
    const villages = villagesByAc[key] || [];
    for (const v of villages) city_to_district_map[v] = seg.district || resolved.state;
    // `mandals` and `keywords` are left unset, not set to []: the map carries no
    // mandal layer, so they are operator-entered and the schema default applies.
    return {
      name: seg.name,
      district: seg.district || '',
      aliases: [seg.name],
      villages,
      lok_sabha: seg.lok_sabha || '',
    };
  });

  return {
    region_type: 'constituency',
    region_name: resolved.label,
    country: 'India',
    state_name: resolved.state,
    state_slug: resolved.state_slug,
    constituency_level: resolved.level,
    selected_constituency: resolved.label,
    geojson_local_file: resolved.state_slug,         // bundled state geojson key
    districts: resolved.districts,
    constituencies: assembly_segments.map((s) => s.name),
    assembly_segments,
    city_to_district_map,
  };
}

/**
 * Build a WHOLE‑STATE location_config for a STATE‑party tenant from its state_slug.
 * The tenant monitors the entire state (party‑wide), so its location matcher must
 * carry EVERY AC + villages of the state — that way any post statewide tags to the
 * right constituency, and per‑candidate / CM filtering happens later at query time.
 * Returns null for an unknown slug so the caller can fall back.
 */
function buildStatewideLocationConfig(stateSlug) {
  if (!stateSlug) return null;
  const resolved = mapReference.resolveStatewide(stateSlug);
  if (!resolved) return null;

  const villagesByAc = resolved.villages_by_ac || {};
  const city_to_district_map = {};
  const assembly_segments = resolved.assembly_segments.map((seg) => {
    const key = seg.ac_key || mapReference.normAC(seg.name);
    const villages = villagesByAc[key] || [];
    for (const v of villages) city_to_district_map[v] = seg.district || resolved.state;
    // `mandals` and `keywords` are left unset, not set to []: the map carries no
    // mandal layer, so they are operator-entered and the schema default applies.
    return {
      name: seg.name,
      district: seg.district || '',
      aliases: [seg.name],
      villages,
      lok_sabha: seg.lok_sabha || '',
    };
  });

  return {
    region_type: 'state',
    region_name: resolved.state,
    country: 'India',
    state_name: resolved.state,
    state_slug: resolved.state_slug,
    constituency_level: 'state',
    selected_constituency: resolved.state,
    geojson_local_file: resolved.state_slug,
    districts: resolved.districts,
    constituencies: assembly_segments.map((s) => s.name),
    assembly_segments,
    city_to_district_map,
  };
}
/**
 * Carry operator-entered segment vocabulary across a location_config rebuild.
 *
 * `name`, `district`, `aliases`, `villages` and `lok_sabha` all come from the
 * bundled map and are regenerated correctly every time. `mandals` and
 * `keywords` do not exist in the map — they are typed in by hand — so a map
 * re-pick that assigned a freshly-built config would silently delete them, with
 * no trace and no warning, and the classifier would quietly stop placing posts
 * it had been placing the day before.
 *
 * Matched on the normalized segment NAME, because that is the only identifier
 * both sides share; a seat that is no longer in the new selection drops its
 * vocabulary along with the seat, which is correct.
 */
const carryOverSegmentVocabulary = (nextConfig, previousConfig) => {
  const prev = Array.isArray(previousConfig?.assembly_segments) ? previousConfig.assembly_segments : [];
  if (!prev.length || !Array.isArray(nextConfig?.assembly_segments)) return nextConfig;

  const key = (v) => String(v || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, '').trim();
  const byName = new Map();
  const byExact = new Map(); // "Prathipadu" and "Prathipadu (SC)" share a key
  for (const seg of prev) {
    const k = key(seg?.name);
    if (k) byName.set(k, seg);
    if (seg?.name) byExact.set(String(seg.name).trim().toLowerCase(), seg);
  }

  for (const seg of nextConfig.assembly_segments) {
    const old = byExact.get(String(seg.name).trim().toLowerCase()) || byName.get(key(seg.name));
    if (!old) continue;
    if (Array.isArray(old.mandals) && old.mandals.length) seg.mandals = old.mandals;
    if (Array.isArray(old.keywords) && old.keywords.length) seg.keywords = old.keywords;
  }
  return nextConfig;
};

const eventController = require('./eventController');
const candidateController = require('./candidateController');
const boothImportController = require('./boothImportController');
const grievanceController = require('./grievanceController');
const settingsController = require('./settingsController');
const alertThresholdController = require('./alertThresholdController');
const rbacController = require('./rbacController');
const blugateConfigController = require('./blugateConfigController');
const authController = require('./authController');
const Source = require('../models/Source');
const { withTenant } = require('../utils/tenantFilter');

// Resolve a tenant by its UUID and impersonate it on the request, so the delegated
// tenant controllers scope every query/write to this tenant via withTenant(req).
// A synthetic super-admin "user" is attached for created_by / audit-log fields.
const actAsTenant = async (req, tenantId) => {
  const tenant = await Tenant.findOne({ id: tenantId });
  if (!tenant) return null;
  req.tenantId = tenant.id;
  req.tenantSlug = tenant.slug;
  req.user = {
    id: 'super-admin',
    email: 'superadmin@saga-platform.in',
    full_name: 'Super Admin',
    role: 'admin',
    tenant_id: tenant.id
  };
  // The tenant's DATABASE is already in scope: the :tenantId router param put it
  // there around next() (see routes/superAdminRoutes.js). It cannot be done here
  // — this function returns across an await, and a context entered after an await
  // does not propagate back to the caller.
  return tenant;
};

const superAdminController = {
  // Super Admin Authentication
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

      // Update last login
      await SuperAdmin.findByIdAndUpdate(superAdmin._id, { last_login: new Date() });

      // Generate JWT token (separate from regular user tokens)
      const token = jwt.sign(
        { id: superAdmin.id, email: superAdmin.email, role: 'super_admin' },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );

      res.json({
        ok: true,
        token,
        super_admin: {
          id: superAdmin.id,
          email: superAdmin.email,
          full_name: superAdmin.full_name
        }
      });
    } catch (error) {
      console.error('[loginSuperAdmin]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Get all tenants with stats
  getAllTenants: async (req, res) => {
    try {
      // db_name is selected because resolving a tenant's database honours an
      // explicit db_name before falling back to deriving one from the slug;
      // without it a relocated tenant would be counted against the wrong
      // database. db_provisioned_at gates whether that database may be opened
      // at all — see below.
      const tenants = await Tenant.find()
        .select('id slug type name status plan client_name client_email created_at db_name db_provisioned_at')
        .sort({ created_at: -1 });

      // Get stats for each tenant. Each tenant's users live in that tenant's own
      // database, so the count has to be taken inside that tenant's context
      // rather than from one shared users collection.
      //
      // Only tenants that have actually been provisioned are opened. Opening a
      // tenant's database compiles every model onto it, and Mongoose builds each
      // model's indexes on compile — which creates the collections. So merely
      // opening a database to look at it brings the whole thing into existence.
      // For a tenant that was never provisioned that is not a harmless read: a
      // listing would silently materialise a full database for every tenant on
      // the page. Unprovisioned tenants report 0, which is the true count.
      const tenantsWithStats = await Promise.all(
        tenants.map(async (tenant) => {
          let userCount = 0;
          if (!isPerTenant() || tenant.db_provisioned_at) {
            try {
              userCount = await runWithTenant(
                { tenant, tenantId: tenant.id, connection: await openTenant(tenant) },
                () => User.countDocuments({ tenant_id: tenant.id })
              );
            } catch (err) {
              console.warn(`[getAllTenants] user count unavailable for ${tenant.slug}:`, err.message);
            }
          }
          return {
            ...tenant.toObject(),
            user_count: userCount
          };
        })
      );

      res.json({
        ok: true,
        total: tenantsWithStats.length,
        tenants: tenantsWithStats
      });
    } catch (error) {
      console.error('[getAllTenants]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Get tenant detail
  getTenantDetail: async (req, res) => {
    try {
      const { tenantId } = req.params;

      // Excludes the two location-tagging blobs (per-AC village vocabulary and
      // the village→district map, ~15k entries each). They are server-side
      // tagging inputs that no Super Admin screen reads, but they made this
      // response ~445KB and ~10s — past the 8s timeout on the Super Admin
      // backend's proxy call, so the tenant detail page failed to load.
      // Editing a tenant's map re-resolves them from the bundled map library
      // (see updateTenantLocation), so they never need to round-trip.
      const tenant = await Tenant.findOne(
        { id: tenantId },
        { 'location_config.assembly_segments.villages': 0, 'location_config.city_to_district_map': 0 },
      ).lean();
      if (!tenant) {
        return res.status(404).json({ message: 'Tenant not found' });
      }

      // The users below live in this tenant's own database; the :tenantId router
      // param already put it in scope for this request.
      const [userCount, adminUsers] = await Promise.all([
        User.countDocuments({ tenant_id: tenant.id }),
        User.find({ tenant_id: tenant.id, role: 'admin' }).select('email full_name').lean(),
      ]);

      res.json({
        ok: true,
        tenant: {
          ...tenant,
          user_count: userCount,
          admin_users: adminUsers
        }
      });
    } catch (error) {
      console.error('[getTenantDetail]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Start onboarding wizard - Step 1: Tenant Type Selection
  startOnboarding: async (req, res) => {
    try {
      const { type, plan } = req.body;

      if (!['political', 'police'].includes(type)) {
        return res.status(400).json({ message: 'Invalid tenant type. Must be political or police.' });
      }

      if (!['starter', 'professional', 'enterprise'].includes(plan || 'starter')) {
        return res.status(400).json({ message: 'Invalid plan.' });
      }

      // Initialize wizard session
      const wizardSession = {
        id: uuidv4(),
        type,
        plan: plan || 'starter',
        step: 1,
        status: 'in_progress',
        data: {
          type,
          plan: plan || 'starter'
        },
        created_at: new Date(),
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hour expiry
      };

      // Store in memory or cache (for production, use Redis)
      // For now, return session to client for storage
      res.json({
        ok: true,
        wizard_session: wizardSession,
        next_step: 2
      });
    } catch (error) {
      console.error('[startOnboarding]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 2: Client Details
  setClientDetails: async (req, res) => {
    try {
      const { wizard_id, client_name, client_email, client_phone, subdomain } = req.body;

      // Validate subdomain format
      if (!subdomain || subdomain.length < 3 || !/^[a-z0-9-]+$/.test(subdomain)) {
        return res.status(400).json({ message: 'Invalid subdomain. Use lowercase letters, numbers, and hyphens.' });
      }

      // Check if subdomain already exists
      const existing = await Tenant.findOne({ slug: subdomain });
      if (existing) {
        return res.status(400).json({ message: 'Subdomain already taken.' });
      }

      // Validate email format
      if (!client_email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
        return res.status(400).json({ message: 'Invalid email format.' });
      }

      res.json({
        ok: true,
        message: 'Client details validated',
        next_step: 3,
        data: {
          client_name,
          client_email,
          client_phone,
          subdomain
        }
      });
    } catch (error) {
      console.error('[setClientDetails]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 3a: Domain Config (Political)
  setPoliticalConfig: async (req, res) => {
    try {
      const {
        politician_name,
        party_name,
        constituency,
        state,
        monitoring_languages,
        default_keywords,
        ai_context
      } = req.body;

      if (!politician_name || !party_name || !state) {
        return res.status(400).json({
          message: 'Missing required fields: politician_name, party_name, state'
        });
      }

      res.json({
        ok: true,
        message: 'Political configuration validated',
        next_step: 4,
        data: {
          politician_name,
          party_name,
          constituency: constituency || '',
          state,
          monitoring_languages: monitoring_languages || ['en'],
          default_keywords: default_keywords || [],
          ai_context: ai_context || `Monitor mentions and sentiment for ${politician_name}`
        }
      });
    } catch (error) {
      console.error('[setPoliticalConfig]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 3b: Domain Config (Police)
  setPoliceConfig: async (req, res) => {
    try {
      const {
        department_name,
        state,
        districts,
        commandant_name,
        ai_context
      } = req.body;

      if (!department_name || !state) {
        return res.status(400).json({
          message: 'Missing required fields: department_name, state'
        });
      }

      res.json({
        ok: true,
        message: 'Police configuration validated',
        next_step: 4,
        data: {
          department_name,
          state,
          districts: districts || [],
          commandant_name: commandant_name || '',
          ai_context: ai_context || `Monitor intelligence for ${department_name}`
        }
      });
    } catch (error) {
      console.error('[setPoliceConfig]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 4: Location Configuration
  setLocationConfig: async (req, res) => {
    try {
      const {
        region_type,
        region_name,
        state_name,
        state_code,
        districts,
        constituencies,
        city_to_district_map,
        geojson_url
      } = req.body;

      if (!region_type || !state_name) {
        return res.status(400).json({
          message: 'Missing required fields: region_type, state_name'
        });
      }

      res.json({
        ok: true,
        message: 'Location configuration validated',
        next_step: 5,
        data: {
          region_type,
          region_name: region_name || state_name,
          state_name,
          state_code: state_code || '',
          districts: districts || [],
          constituencies: constituencies || [],
          city_to_district_map: city_to_district_map || {},
          geojson_url: geojson_url || '',
          generic_location_terms: [],
          primary_locations: [],
          secondary_locations: []
        }
      });
    } catch (error) {
      console.error('[setLocationConfig]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 5: AI Configuration
  setAIConfig: async (req, res) => {
    try {
      const {
        model,
        temperature,
        max_tokens,
        system_prompt,
        sentiment_context,
        analysis_focus_areas
      } = req.body;

      res.json({
        ok: true,
        message: 'AI configuration validated',
        next_step: 6,
        data: {
          model: model || 'gpt-4',
          temperature: temperature !== undefined ? temperature : 0.7,
          max_tokens: max_tokens || 2000,
          system_prompt: system_prompt || 'You are a content analysis expert.',
          sentiment_context: sentiment_context || '',
          analysis_focus_areas: analysis_focus_areas || []
        }
      });
    } catch (error) {
      console.error('[setAIConfig]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 6: Branding
  setBranding: async (req, res) => {
    try {
      const {
        app_name,
        tagline,
        logo_url,
        politician_photo_url,
        favicon_url,
        primary_color,
        secondary_color,
        accent_color,
        dark_mode_default
      } = req.body;

      res.json({
        ok: true,
        message: 'Branding validated',
        next_step: 7,
        data: {
          app_name: app_name || 'SAGA',
          tagline: tagline || 'Monitor & Analyze',
          logo_url: logo_url || '',
          politician_photo_url: politician_photo_url || '',
          favicon_url: favicon_url || '',
          primary_color: primary_color || '#FF6B00',
          secondary_color: secondary_color || '#1F2937',
          accent_color: accent_color || '#3B82F6',
          dark_mode_default: dark_mode_default || false
        }
      });
    } catch (error) {
      console.error('[setBranding]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Step 7: Feature Flags
  setFeatureFlags: async (req, res) => {
    try {
      const {
        enable_location_tagging,
        enable_ai_analysis,
        enable_sentiment_analysis,
        enable_map_visualization,
        enable_grievance_workflow,
        enable_real_time_alerts,
        enable_report_generation
      } = req.body;

      res.json({
        ok: true,
        message: 'Feature flags validated',
        next_step: 8,
        data: {
          enable_location_tagging: enable_location_tagging !== false,
          enable_ai_analysis: enable_ai_analysis !== false,
          enable_sentiment_analysis: enable_sentiment_analysis !== false,
          enable_map_visualization: enable_map_visualization !== false,
          enable_grievance_workflow: enable_grievance_workflow !== false,
          enable_real_time_alerts: enable_real_time_alerts !== false,
          enable_report_generation: enable_report_generation !== false
        }
      });
    } catch (error) {
      console.error('[setFeatureFlags]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Final Step: Complete Onboarding & Create Tenant
  completeOnboarding: async (req, res) => {
    try {
      const tenantData = req.body;

      // Minimal required fields for the simple onboarding flow:
      // name (becomes app name), client_email, password.
      const appName = tenantData.app_name || tenantData.name || tenantData.client_name;
      if (!tenantData.client_email || !appName) {
        return res.status(400).json({ message: 'Name and email are required' });
      }

      // Resolve a unique subdomain slug (auto-generate from name/email when not provided).
      const base = (tenantData.subdomain || appName || tenantData.client_email.split('@')[0])
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'tenant';
      let slug = base;
      let n = 1;
      while (await Tenant.findOne({ slug })) {
        slug = `${base}-${n++}`;
      }

      // Ensure the email isn't already used by another user.
      // Once every tenant has its own database there is no single users collection
      // left to scan, and an email only has to be unique inside the tenant that
      // owns it — a brand-new tenant's database is empty, so nothing can collide.
      // What still has to be unique is the admin email being onboarded, and that
      // lives on the tenant registry in the control-plane database.
      const emailTaken = isPerTenant()
        ? await Tenant.findOne({ client_email: tenantData.client_email })
        : await User.findOne({ email: tenantData.client_email });
      if (emailTaken) {
        return res.status(400).json({ message: 'A user with this email already exists' });
      }

      // Use the password provided by the super admin, or generate a temporary one.
      const providedPassword = (tenantData.password || '').trim();
      const adminPassword = providedPassword || (uuidv4().split('-')[0].toUpperCase() + Math.random().toString(36).substr(2, 9));
      const hashedPassword = await bcrypt.hash(adminPassword, 10);

      // Create Tenant
      const tenantId = uuidv4();
      const newTenant = new Tenant({
        id: tenantId,
        slug,
        // The host this tenant answers on. Seeded from the subdomain convention;
        // edit it later to point the tenant at any other host.
        domain: domainForSlug(slug),
        type: tenantData.type || 'political',
        name: appName,
        status: 'active',
        plan: tenantData.plan || 'starter',
        client_name: tenantData.client_name || appName,
        client_email: tenantData.client_email,
        client_phone: tenantData.client_phone || '',
        branding: {
          app_name: appName,
          tagline: tenantData.tagline || 'Monitor & Analyze',
          logo_url: tenantData.logo_url || '',
          politician_photo_url: tenantData.politician_photo_url || '',
          favicon_url: tenantData.favicon_url || '',
          primary_color: tenantData.primary_color || '#FF6B00',
          secondary_color: tenantData.secondary_color || '#1F2937',
          accent_color: tenantData.accent_color || '#3B82F6',
          dark_mode_default: tenantData.dark_mode_default || false
        },
        // The Super Admin onboarding form sends these under a nested
        // political_config / police_config object; older/flat callers send them at
        // the top level. Accept both so politician/party/constituency/state are
        // saved and flow to the tenant app (map + dashboard).
        political_config: tenantData.type === 'political' ? {
          politician_name: tenantData.political_config?.politician_name || tenantData.politician_name || '',
          politician_aliases: tenantData.political_config?.politician_aliases || tenantData.politician_aliases || [],
          party_name: tenantData.political_config?.party_name || tenantData.party_name || '',
          party_aliases: tenantData.political_config?.party_aliases || tenantData.party_aliases || [],
          constituency: tenantData.political_config?.constituency || tenantData.constituency || '',
          state: tenantData.political_config?.state || tenantData.state || '',
          monitoring_languages: listOf(tenantData.political_config?.monitoring_languages || tenantData.monitoring_languages).length
            ? listOf(tenantData.political_config?.monitoring_languages || tenantData.monitoring_languages)
            : defaultLanguagesForState(tenantData.political_config?.state || tenantData.state),
          default_keywords: tenantData.political_config?.default_keywords || tenantData.default_keywords || [],
          ai_context: tenantData.political_config?.ai_context || tenantData.ai_context || '',
          // Stance configuration. client_in_power decides who an unnamed civic
          // complaint blames, so it is taken from the form rather than left at the
          // schema default (true), which would blame an opposition MLA for the state.
          client_in_power: tenantData.political_config?.client_in_power !== undefined
            ? tenantData.political_config.client_in_power !== false
            : true,
          ally_party_codes: partyCodes(tenantData.political_config?.party_name || tenantData.party_name,
            tenantData.political_config?.party_aliases || tenantData.party_aliases),
          opposition_party_codes: listOf(tenantData.political_config?.opposition_parties).map((c) => c.toUpperCase()),
        } : undefined,
        police_config: tenantData.type === 'police' ? {
          department_name: tenantData.police_config?.department_name || tenantData.department_name || '',
          department_aliases: tenantData.police_config?.department_aliases || tenantData.department_aliases || [],
          state: tenantData.police_config?.state || tenantData.state || '',
          districts: tenantData.police_config?.districts || tenantData.districts || [],
          commandant_name: tenantData.police_config?.commandant_name || tenantData.commandant_name || '',
          ai_context: tenantData.police_config?.ai_context || tenantData.ai_context || ''
        } : undefined,
        // State‑party product: party + state identity. Candidates (with their own
        // constituencies) are added afterwards via the candidate manager.
        state_config: tenantData.type === 'state' ? {
          party_name: tenantData.state_config?.party_name || tenantData.party_name || '',
          party_aliases: tenantData.state_config?.party_aliases || [],
          state: tenantData.state_config?.state || tenantData.state || '',
          state_slug: tenantData.state_config?.state_slug || tenantData.state_slug || '',
          monitoring_languages: listOf(tenantData.state_config?.monitoring_languages).length
            ? listOf(tenantData.state_config.monitoring_languages)
            : defaultLanguagesForState(tenantData.state_config?.state || tenantData.state),
          ai_context: tenantData.state_config?.ai_context || tenantData.ai_context || ''
        } : undefined,
        // location_config: prefer the resolved map-picker selection (authoritative
        // AC segments + villages from the bundled library). STATE tenants get the
        // WHOLE STATE (every AC + villages) so party-wide posts tag statewide; else
        // fall back to any flat fields a legacy caller may have sent.
        location_config: buildLocationConfigFromSelection(tenantData.location_selection)
          || (tenantData.type === 'state'
              ? buildStatewideLocationConfig(tenantData.state_config?.state_slug || tenantData.state_slug)
              : null)
          // A single politician with no seat picked still gets the whole state's
          // map, so the Constituency Map and location tagging have a state to work
          // in (instead of an empty config the frontend would read as Telangana).
          || (tenantData.type === 'political'
              ? buildStatewideLocationConfig(tenantData.location_selection?.state_slug
                  || tenantData.political_config?.state_slug || tenantData.state_slug)
              : null)
          || {
          region_type: tenantData.region_type || 'state',
          region_name: tenantData.region_name || tenantData.state_name || '',
          state_name: tenantData.state_name || '',
          state_code: tenantData.state_code || '',
          districts: tenantData.districts || [],
          constituencies: tenantData.constituencies || [],
          city_to_district_map: tenantData.city_to_district_map || {},
          geojson_url: tenantData.geojson_url || '',
          geojson_local_file: ''
        },
        ai_config: {
          model: tenantData.model || 'gpt-4',
          temperature: tenantData.temperature !== undefined ? tenantData.temperature : 0.7,
          max_tokens: tenantData.max_tokens || 2000,
          system_prompt: tenantData.system_prompt || 'You are a content analysis expert.',
          sentiment_context: tenantData.sentiment_context || '',
          analysis_focus_areas: tenantData.analysis_focus_areas || []
        },
        feature_flags: {
          enable_location_tagging: tenantData.enable_location_tagging !== false,
          enable_ai_analysis: tenantData.enable_ai_analysis !== false,
          enable_sentiment_analysis: tenantData.enable_sentiment_analysis !== false,
          enable_map_visualization: tenantData.enable_map_visualization !== false,
          enable_grievance_workflow: tenantData.enable_grievance_workflow !== false,
          enable_real_time_alerts: tenantData.enable_real_time_alerts !== false,
          enable_report_generation: tenantData.enable_report_generation !== false
        },
        onboarding: {
          wizard_completed: true,
          branding_set: !!tenantData.logo_url,
          location_set: !!(tenantData.location_selection || tenantData.state_slug
            || tenantData.state_config?.state_slug || tenantData.political_config?.state_slug || tenantData.state_name),
          ai_set: !!tenantData.system_prompt,
          first_login_done: false,
          tutorials_dismissed: [],
          wizard_step: 0,
          // Never keep the admin password at rest in the registry.
          wizard_data: (({ password, admin_password, ...rest }) => rest)(tenantData)
        },
        trial_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
      });

      const tenant = await newTenant.save();

      // Build this tenant's own database (collections + indexes) before anything
      // is seeded into it. In shared mode this is a no-op. Onboarding runs on a
      // super-admin route, which sits above tenantMiddleware and therefore has no
      // tenant in scope — so everything seeded below has to declare it, or the
      // models would refuse to resolve a database.
      //
      // If either the database build or the admin-user seed fails, the tenant
      // record is removed again. A tenant that exists but has no database and no
      // admin user cannot be logged into and cannot be created a second time —
      // its slug and client email are already taken — so leaving it behind turns
      // a retryable failure into one that needs manual cleanup in the database.
      const { provisionTenantDatabase, undoProvision } = require('../services/tenantProvisioningService');

      let seeded;
      let provisioned = false;
      try {
        await provisionTenantDatabase(tenant.toObject ? tenant.toObject() : tenant);
        provisioned = true;

        seeded = await runWithTenant(
          { tenant, tenantId, connection: await openTenant(tenant) },
          async () => {
      // Create admin user for this tenant
      const adminUser = new User({
        id: uuidv4(),
        email: tenantData.client_email,
        password: hashedPassword,
        full_name: tenantData.client_name || 'Admin',
        role: 'admin',
        tenant_id: tenantId,
        is_active: true
      });

      await adminUser.save();

      // Create default Settings record with tenant_id
      const settings = new Settings({
        id: uuidv4(),
        tenant_id: tenantId,
        alert_emails: [tenantData.client_email],
        alert_threshold: 0.5,
        daily_report_time: '08:00'
      });
      await settings.save();

      // A single-politician tenant starts collecting immediately: its keywords
      // (or, when none were given, the leader's name + aliases and the party) are
      // seeded for social monitoring AND news, and a minimal stance roster names
      // the leader as principal. The roster step that follows onboarding replaces
      // it with the full roster.
      if (tenantData.type === 'political') {
        await seedPoliticalStart(tenantId, tenant.political_config || {});
      }

            return { adminUserId: adminUser.id };
          }
        );
      } catch (err) {
        // Its slug can be used again only if the half-made database goes too.
        if (provisioned) await undoProvision(tenant).catch((e) => console.error('[completeOnboarding] database left behind:', e.message));
        await Tenant.deleteOne({ id: tenantId }).catch((e) =>
          console.error('[completeOnboarding] rollback failed, tenant record left behind:', e.message));
        console.error(`[completeOnboarding] provisioning failed for "${slug}", tenant rolled back:`, err.message);
        return res.status(500).json({ message: `Could not provision the tenant's database: ${err.message}` });
      }

      // The tenant record itself lives in the control-plane database, so this
      // write belongs outside the tenant scope above.
      tenant.admin_user_id = seeded.adminUserId;
      await tenant.save();

      res.json({
        ok: true,
        message: 'Tenant created successfully',
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          type: tenant.type,
          status: tenant.status,
          // Return the configs the saga actually built (location_config is resolved
          // server-side from the map selection) so the Super Admin can mirror them.
          // state_config must be here too: the mirror is the same registry record, so
          // a missing one made the Super Admin write the raw form back over it.
          branding: tenant.branding,
          political_config: tenant.political_config,
          state_config: tenant.state_config,
          location_config: tenant.location_config
        },
        admin_credentials: {
          email: tenantData.client_email,
          // Returned only when generated here; an admin-set password is already
          // known to the caller and must not travel back in the response.
          ...(providedPassword ? {} : { password: adminPassword }),
          temporary: !providedPassword,
          note: providedPassword ? 'Password set by admin' : 'User should change password on first login'
        },
        subdomain_url: `https://${slug}.${TENANT_BASE_DOMAIN}`,
        slug,
        api_key: `api_${tenant.id}_${Math.random().toString(36).substr(2, 9)}`
      });
    } catch (error) {
      console.error('[completeOnboarding]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Update tenant status (suspend, activate, terminate)
  updateTenantStatus: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const { status } = req.body;

      if (!['trial', 'active', 'suspended', 'terminated'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status' });
      }

      const tenant = await Tenant.findOneAndUpdate(
        { id: tenantId },
        { $set: { status } },
        { new: true }
      );

      if (!tenant) {
        return res.status(404).json({ message: 'Tenant not found' });
      }

      res.json({
        ok: true,
        message: `Tenant status updated to ${status}`,
        tenant
      });
    } catch (error) {
      console.error('[updateTenantStatus]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Update tenant configuration (branding / political_config / location / ai / feature_flags)
  updateTenant: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const allowed = ['name', 'plan', 'client_name', 'client_email', 'client_phone',
        'branding', 'political_config', 'police_config', 'state_config', 'location_config', 'report_config', 'ai_config', 'feature_flags'];
      const update = {};
      for (const key of allowed) {
        if (req.body[key] !== undefined) update[key] = req.body[key];
      }

      // Monitoring languages are codes: lowercase, no repeats, no wildcard. An
      // empty list would silently fall back to English, so it is refused.
      for (const key of ['state_config', 'political_config']) {
        const langs = update[key]?.monitoring_languages;
        if (langs === undefined) continue;
        const codes = [...new Set((Array.isArray(langs) ? langs : [])
          .map((c) => String(c || '').trim().toLowerCase())
          .filter((c) => /^[a-z]{2,3}$/.test(c)))];
        if (!codes.length) return res.status(400).json({ message: 'Pick at least one monitoring language.' });
        update[key] = { ...update[key], monitoring_languages: codes };
      }
      if (update.state_config?.state_slug !== undefined) {
        update.state_config = { ...update.state_config, state_slug: String(update.state_config.state_slug || '').trim().toLowerCase() };
      }

      // STATE product: when the tenant's state is set/changed via state_config, rebuild
      // its WHOLE-STATE location_config (every AC + villages) so party-wide tagging
      // covers the new state. Only when the slug actually changes and the caller didn't
      // pass an explicit location_config — this then triggers the re-tag path below.
      if (update.state_config?.state_slug && update.location_config === undefined) {
        // Seat names, vocabulary and village COUNTS only: the village lists
        // themselves (~12k names for a whole state) made this read take seconds.
        const [current] = await Tenant.aggregate([
          { $match: { id: tenantId } },
          { $project: {
            state_config: 1,
            'location_config.region_type': 1,
            'location_config.assembly_segments': { $map: {
              input: { $ifNull: ['$location_config.assembly_segments', []] }, as: 's',
              in: { name: '$$s.name', mandals: '$$s.mandals', keywords: '$$s.keywords',
                village_count: { $size: { $ifNull: ['$$s.villages', []] } } },
            } },
          } },
        ]);
        const slugChanged = (current?.state_config?.state_slug || '') !== update.state_config.state_slug;
        const missingSegments = !(current?.location_config?.assembly_segments?.length);
        const statewide = buildStatewideLocationConfig(update.state_config.state_slug);
        // Seats or villages that differ from the bundled map (the map was corrected
        // after this tenant was built) are rebuilt on the next save as well.
        const seatSig = (segs) => JSON.stringify((segs || []).map((s) => [s.name, s.village_count ?? (s.villages || []).length]));
        const mapChanged = !!statewide && current?.location_config?.region_type === 'state'
          && seatSig(statewide.assembly_segments) !== seatSig(current.location_config.assembly_segments);
        if (slugChanged || missingSegments || mapChanged) {
          // A typo here would leave the tenant with no seats to tag posts to.
          if (!statewide && slugChanged) {
            return res.status(400).json({ message: `No map data for state slug "${update.state_config.state_slug}".` });
          }
          // Operator-entered mandals/keywords survive a state rebuild too. A
          // genuine state change drops almost all of them (different seat
          // names), which is right; `missingSegments` on the SAME state would
          // otherwise discard a vocabulary that is still valid.
          if (statewide) update.location_config = carryOverSegmentVocabulary(statewide, current?.location_config);
        }
      }

      // Subdomain (slug) edit — validate format + enforce global uniqueness
      // (excluding this tenant). The tenant_id (UUID) is the real isolation key, so
      // changing the slug only changes the access URL; existing sessions/data are safe.
      if (req.body.slug !== undefined) {
        const s = String(req.body.slug || '').toLowerCase().trim();
        if (!SLUG_RE.test(s)) {
          return res.status(400).json({ message: 'Invalid subdomain. Use 3–40 lowercase letters, numbers and hyphens (no leading/trailing hyphen).' });
        }
        const clash = await Tenant.findOne({ slug: s, id: { $ne: tenantId } });
        if (clash) return res.status(409).json({ message: 'That subdomain is already taken by another tenant.' });
        update.slug = s;

        // Move `domain` along with the slug, but ONLY while it still holds the
        // host the old slug implied. A domain that differs was set deliberately —
        // a vanity host, or "localhost" for development — and renaming the
        // subdomain is no reason to silently take it away.
        const current = await Tenant.findOne({ id: tenantId }).select('slug domain').lean();
        if (current && (!current.domain || current.domain === domainForSlug(current.slug))) {
          update.domain = domainForSlug(s);
        }
      }

      update.updated_at = new Date();

      const tenant = await Tenant.findOneAndUpdate(
        { id: tenantId },
        { $set: update },
        // The village blobs stay out of the response, as in getTenantDetail.
        { new: true, projection: { 'location_config.assembly_segments.villages': 0, 'location_config.city_to_district_map': 0 } }
      );
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      // If political/ai/location config changed, drop cached AI + location context
      // so the LLM prompts and tagging pick up the new values immediately.
      if (update.political_config || update.state_config || update.ai_config || update.location_config) {
        require('../services/clientProfile').invalidateClientContext(tenantId);
      }
      // Monitoring languages live in state_config/political_config and are read
      // through a cache. Without this the tenant app keeps offering the old list
      // (and rejecting the new one) until the TTL happens to expire.
      if (update.state_config || update.political_config) {
        try { require('../services/tenantLanguageService').invalidateTenantLanguages(tenantId); } catch (e) { /* non-fatal */ }
      }
      // If the constituency/ACs changed, re-tag existing grievances in the background
      // so the map reflects the new region (old AC tags would otherwise be orphaned).
      if (update.location_config) {
        try {
          require('../services/grievanceService')
            .retagTenantGrievances(tenantId)
            .catch((e) => console.warn('[updateTenant] re-tag failed:', e.message));
        } catch (e) { /* non-fatal */ }
      }

      res.json({ ok: true, message: 'Tenant updated', tenant });
    } catch (error) {
      console.error('[updateTenant]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Return the DEFAULT analysis prompts for a tenant, with the tenant's politician
  // profile filled in (runtime/data placeholders left intact). Used by the Super
  // Admin "AI Prompts" editor to pre-fill a reviewable starting prompt.
  getTenantDefaultPrompts: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      // Same builder the analysis uses, so the preview is what the model is sent.
      const tenantContext = await require('../services/clientProfile').loadClientContext(tenant.toObject ? tenant.toObject() : tenant);

      const { buildSentimentSection } = require('../services/llmService');
      const { getDefaultPrompts } = require('../services/promptTemplateService');
      const sentimentSection = buildSentimentSection(tenantContext);
      const defaults = getDefaultPrompts(tenantContext, sentimentSection);

      res.json(defaults); // { classification_prompt, sentiment_prompt }
    } catch (error) {
      console.error('[getTenantDefaultPrompts]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Assign / change the tenant's constituency map. Body: { state_slug, level, constituency }.
  // Resolves the slice server-side (authoritative villages + AC segments), updates
  // location_config, syncs political_config constituency/state, and invalidates the
  // grievance location cache so tagging immediately uses the new region.
  updateTenantLocation: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const sel = {
        state_slug: req.body.state_slug,
        level: req.body.level || 'pc',
        constituency: req.body.constituency,
      };
      const location_config = buildLocationConfigFromSelection(sel);
      if (!location_config) return res.status(400).json({ message: 'Invalid state/constituency selection' });

      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      // Operator-entered mandals/keywords survive the rebuild — see above.
      tenant.location_config = carryOverSegmentVocabulary(location_config, tenant.location_config);
      // keep the politician's profile region in sync with the map pick
      if (tenant.political_config) {
        tenant.political_config.constituency = location_config.region_name;
        tenant.political_config.state = location_config.state_name;
      }
      tenant.updated_at = new Date();
      await tenant.save();

      // refresh tagging config for this tenant
      try { require('../services/grievanceService').invalidateTenantLocationCache(tenantId); } catch (e) { /* non-fatal */ }

      // Re-tag this tenant's existing grievances against the NEW constituency so the
      // map stays in sync (old ACs would otherwise be orphaned). Runs in background
      // — local cascade only, never blocks the response.
      try {
        require('../services/grievanceService')
          .retagTenantGrievances(tenantId)
          .catch((e) => console.warn('[updateTenantLocation] re-tag failed:', e.message));
      } catch (e) { /* non-fatal */ }

      res.json({ ok: true, message: 'Constituency map updated', tenant });
    } catch (error) {
      console.error('[updateTenantLocation]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /**
   * PUT /tenants/:tenantId/segment-vocabulary
   * Body: { constituency, mandals: [{ name, aliases? }], keywords: [String] }
   *
   * The only writer for the two parts of the constituency master the bundled
   * map cannot supply. Everything else on a segment is map-derived and is
   * rebuilt from the map on every re-pick; these are typed in.
   *
   * REPLACES both lists for the named segment rather than merging, so removing
   * a bad keyword is possible at all — a merge-only endpoint can add a term
   * that places posts wrongly and never take it back.
   *
   * Scoped to ONE named segment per call. A whole-config PUT would let a stale
   * client round-trip an old copy of every other seat's vocabulary back over
   * the current one.
   */
  updateSegmentVocabulary: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const { constituency, mandals, keywords } = req.body || {};
      if (!constituency || !String(constituency).trim()) {
        return res.status(400).json({ message: 'constituency is required' });
      }

      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const segments = Array.isArray(tenant.location_config?.assembly_segments)
        ? tenant.location_config.assembly_segments
        : [];
      const key = (v) => String(v || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, '').trim();
      const target = segments.find((sg) => key(sg?.name) === key(constituency));
      if (!target) {
        return res.status(404).json({
          message: `"${constituency}" is not an assembly segment in this tenant's location config`,
        });
      }

      // A term the classifier's normalizer reduces to nothing. `_normLoc` there
      // and `key` here both keep only [a-z0-9], so a Telugu or Devanagari term
      // normalizes to '' and is never put in the keyword/mandal index at all.
      // It must be REFUSED rather than dropped: saved silently, it came back as
      // an empty list with a 200, which reads as "the save did not work".
      // (Posts are translated to English before classification, which is why the
      // whole matcher is Latin-only — so transliterate, e.g. 'Tirumala'.)
      const unmatchable = (arr) => (Array.isArray(arr) ? arr : [])
        .map((v) => String((typeof v === 'string' ? v : v?.name) || '').trim())
        .filter((t) => t.length > 0 && !key(t));

      // Trim, drop blanks, de-duplicate. An empty array is a legitimate value
      // (it clears the list); `undefined` means "leave this list alone".
      const cleanList = (arr) => {
        const out = [];
        const seen = new Set();
        for (const v of (Array.isArray(arr) ? arr : [])) {
          const t = String(v || '').trim();
          const k = key(t);
          if (!t || !k || seen.has(k)) continue;
          seen.add(k);
          out.push(t);
        }
        return out;
      };

      if (mandals !== undefined) {
        if (!Array.isArray(mandals)) return res.status(400).json({ message: 'mandals must be an array' });
        const badM = unmatchable(mandals);
        if (badM.length) {
          return res.status(400).json({
            message: `These mandal names cannot be matched — write them in English letters: ${badM.join(', ')}`,
          });
        }
        const out = [];
        const seen = new Set();
        for (const m of mandals) {
          const name = String((typeof m === 'string' ? m : m?.name) || '').trim();
          const k = key(name);
          if (!name || !k || seen.has(k)) continue;
          seen.add(k);
          out.push({ name, aliases: cleanList(typeof m === 'object' ? m?.aliases : []) });
        }
        target.mandals = out;
      }

      if (keywords !== undefined) {
        if (!Array.isArray(keywords)) return res.status(400).json({ message: 'keywords must be an array' });
        // Two characters matches far too much text to be a location signal, and
        // the classifier's own single-token tier already refuses anything
        // shorter than three — a rejected-at-entry term beats one that is
        // accepted, listed in the UI, and silently never matches.
        const tooShort = keywords.filter((k) => String(k || '').trim().length > 0 && String(k).trim().length < 3);
        if (tooShort.length) {
          return res.status(400).json({
            message: `Keywords must be at least 3 characters: ${tooShort.join(', ')}`,
          });
        }

        const badK = unmatchable(keywords);
        if (badK.length) {
          return res.status(400).json({
            message: `These keywords cannot be matched — write them in English letters: ${badK.join(', ')}`,
          });
        }
        target.keywords = cleanList(keywords);
      }

      tenant.markModified('location_config.assembly_segments');
      tenant.updated_at = new Date();
      await tenant.save();

      // The classifier caches the built index per tenant; without this the new
      // vocabulary does not take effect until the TTL happens to expire.
      try { require('../services/grievanceService').invalidateTenantLocationCache(tenantId); } catch (e) { /* non-fatal */ }
      try { require('../services/tenantGeoService').invalidateTenantGeo(tenantId); } catch (e) { /* non-fatal */ }

      return res.json({
        ok: true,
        constituency: target.name,
        mandals: target.mandals || [],
        keywords: target.keywords || [],
      });
    } catch (error) {
      console.error('[updateSegmentVocabulary]', error);
      return res.status(500).json({ message: error.message });
    }
  },

  /**
   * GET /tenants/:tenantId/segment-vocabulary
   * The segment list with its operator vocabulary and map-derived PC, for the
   * editor. Villages are EXCLUDED — they are the ~0.5MB tagging blob and the
   * editor does not show them.
   */
  listSegmentVocabulary: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const tenant = await Tenant.findOne(
        { id: tenantId },
        { 'location_config.assembly_segments': 1, id: 1 },
      ).lean();
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const segments = (tenant.location_config?.assembly_segments || []).map((sg) => ({
        name: sg.name,
        district: sg.district || '',
        lok_sabha: sg.lok_sabha || '',
        mandals: sg.mandals || [],
        keywords: sg.keywords || [],
        village_count: Array.isArray(sg.villages) ? sg.villages.length : 0,
      }));

      return res.json({ ok: true, segments, segment_count: segments.length });
    } catch (error) {
      console.error('[listSegmentVocabulary]', error);
      return res.status(500).json({ message: error.message });
    }
  },

  // Update the tenant's PRIMARY ACCOUNT: app name + the admin (login) user's email
  // and/or password. Lets the super admin reset/manage the tenant's main
  // credentials. Operates directly on the tenant + its admin User, scoped by
  // tenant id (the admin user's UUID is resolved server-side, never trusted from
  // the client). Body: { app_name?, email?, password? }.
  updateTenantPrimaryAccount: async (req, res) => {
    try {
      const { tenantId } = req.params;
      // The admin user being edited lives in this tenant's own database, so
      // resolve through actAsTenant — it puts that database in scope.
      const tenant = await actAsTenant(req, tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { app_name, email, password } = req.body;

      // Resolve the tenant's primary admin user (by admin_user_id, else first admin).
      let adminUser = null;
      if (tenant.admin_user_id) {
        adminUser = await User.findOne({ tenant_id: tenantId, id: tenant.admin_user_id });
      }
      if (!adminUser) {
        adminUser = await User.findOne({ tenant_id: tenantId, role: 'admin' }).sort({ created_at: 1 });
      }

      // App name → tenant.name + branding.app_name (drives the application navbar title).
      if (app_name !== undefined && String(app_name).trim()) {
        const name = String(app_name).trim();
        tenant.name = name;
        if (!tenant.branding) tenant.branding = {};
        tenant.branding.app_name = name;
        tenant.markModified('branding');
      }

      // Email → admin user's login email + tenant.client_email (kept in sync).
      if (email !== undefined && String(email).trim()) {
        const normEmail = String(email).trim().toLowerCase();
        const taken = await User.findOne({ email: normEmail, id: { $ne: adminUser?.id || '__none__' } });
        if (taken) return res.status(400).json({ message: 'A user with this email already exists' });
        if (adminUser) adminUser.email = normEmail;
        tenant.client_email = normEmail;
      }

      // Password reset.
      if (password !== undefined && String(password).trim()) {
        if (!adminUser) return res.status(404).json({ message: 'No admin user found for this tenant' });
        adminUser.password = await bcrypt.hash(String(password), 10);
      }

      if (adminUser) await adminUser.save();
      await tenant.save();

      res.json({
        ok: true,
        message: 'Primary account updated',
        app_name: tenant.branding?.app_name || tenant.name,
        email: adminUser?.email || tenant.client_email
      });
    } catch (error) {
      console.error('[updateTenantPrimaryAccount]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/branding-upload
  // Accepts a base64 data-URL image and stores it on THIS saga's public folder
  // (where the tenant app already loads branding from). Returns the public URL.
  // The file is named with the tenant id so assets are clearly per-tenant.
  // Body: { image: 'data:image/...;base64,...', kind: 'logo' | 'photo' }
  uploadTenantBranding: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { image, kind } = req.body;
      const k = ['logo', 'photo'].includes(kind) ? kind : 'logo';
      const m = /^data:(image\/(png|jpe?g|webp|gif|avif|svg\+xml));base64,(.+)$/i.exec(image || '');
      if (!m) return res.status(400).json({ message: 'Invalid image data' });

      const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : (m[2].toLowerCase() === 'svg+xml' ? 'svg' : m[2].toLowerCase());
      const buf = Buffer.from(m[3], 'base64');
      if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ message: 'Image too large (max 5MB)' });

      const fs = require('fs');
      const path = require('path');
      const dir = path.join(__dirname, '../../public/uploads/branding');
      fs.mkdirSync(dir, { recursive: true });
      const filename = `${tenantId}-${k}-${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(dir, filename), buf);

      // Store a RELATIVE url so the asset resolves against whatever tenant
      // subdomain the browser is on (https://<slug>.<domain>/uploads/...). This
      // upload runs server-to-server (super-admin → this backend), so req.host
      // would be the internal address (localhost:8000) — never use it here.
      res.json({ ok: true, url: `/uploads/branding/${filename}` });
    } catch (error) {
      console.error('[uploadTenantBranding]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/branding
  // Targeted update of branding fields (never replaces the whole branding object).
  // Body: { logo_url?, politician_photo_url?, favicon_url?, primary_color?,
  //         secondary_color?, accent_color?, app_name?, tagline? }
  updateTenantBranding: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const set = { updated_at: new Date() };
      ['logo_url', 'politician_photo_url', 'favicon_url', 'primary_color', 'secondary_color', 'accent_color', 'app_name', 'tagline']
        .forEach((key) => { if (req.body[key] !== undefined) set[`branding.${key}`] = req.body[key]; });
      if (req.body.logo_url) set['onboarding.branding_set'] = true; // same rule as onboarding

      const tenant = await Tenant.findOneAndUpdate({ id: tenantId }, { $set: set }, { new: true });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      res.json({ ok: true, branding: tenant.branding });
    } catch (error) {
      console.error('[updateTenantBranding]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Per-tenant usage stats
  getTenantStats: async (req, res) => {
    try {
      const { tenantId } = req.params;
      // Everything counted below lives in this tenant's own database, so resolve
      // through actAsTenant — it puts that database in scope.
      const tenant = await actAsTenant(req, tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const [users, grievances, alerts, content, keywords] = await Promise.all([
        User.countDocuments({ tenant_id: tenantId }),
        Grievance.countDocuments({ tenant_id: tenantId }),
        Alert.countDocuments({ tenant_id: tenantId }),
        Content.countDocuments({ tenant_id: tenantId }),
        Keyword.countDocuments({ tenant_id: tenantId })
      ]);

      res.json({
        ok: true,
        stats: { users, grievances, alerts, content, keywords }
      });
    } catch (error) {
      console.error('[getTenantStats]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Recent activity for a tenant (latest audit-log entries)
  getTenantActivity: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const limit = Math.min(Number(req.query.limit) || 25, 100);
      let activity = [];
      try {
        activity = await AuditLog.find({ tenant_id: tenantId })
          .sort({ created_at: -1, timestamp: -1, _id: -1 })
          .limit(limit)
          .lean();
      } catch (_) { activity = []; }
      res.json({ ok: true, activity });
    } catch (error) {
      console.error('[getTenantActivity]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // Delete a tenant and purge its data
  deleteTenant: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const purge = String(req.query.purge || 'false') === 'true';
      let purged = {};
      if (purge) {
        if (isPerTenant()) {
          // The tenant owns an entire database, so purging it means dropping
          // that database. Deleting row by row would clear six collections and
          // silently leave the other forty-odd behind, and an emptied database
          // still occupies the cluster's collection budget.
          const dbName = dbNameFor(tenant);
          if (!hasOwnLogins()) await (await openTenant(tenant)).dropDatabase();
          purged = { database: dbName, dropped: true };
        } else {
          const scope = { tenant, tenantId, connection: await openTenant(tenant) };
          const [users, grievances, alerts, content, keywords, settings] = await Promise.all([
            runWithTenant(scope, () => User.deleteMany({ tenant_id: tenantId })),
            runWithTenant(scope, () => Grievance.deleteMany({ tenant_id: tenantId })),
            runWithTenant(scope, () => Alert.deleteMany({ tenant_id: tenantId })),
            runWithTenant(scope, () => Content.deleteMany({ tenant_id: tenantId })),
            runWithTenant(scope, () => Keyword.deleteMany({ tenant_id: tenantId })),
            runWithTenant(scope, () => Settings.deleteMany({ tenant_id: tenantId }))
          ]);
          purged = {
            users: users.deletedCount,
            grievances: grievances.deletedCount,
            alerts: alerts.deletedCount,
            content: content.deletedCount,
            keywords: keywords.deletedCount,
            settings: settings.deletedCount
          };
        }
      }

      // A tenant's login goes with the tenant, also when its data is kept.
      if (hasOwnLogins()) {
        await closeTenant(tenant);
        await tenantDbUsers.removeTenantDatabase(tenant, dbNameFor(tenant), { dropData: purge });
      }

      await Tenant.deleteOne({ id: tenantId });

      res.json({
        ok: true,
        message: purge ? 'Tenant and all its data deleted' : 'Tenant deleted (data retained)',
        purged
      });
    } catch (error) {
      console.error('[deleteTenant]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Profile Management (monitoring profiles / sources + linked POI)
  //
  // These endpoints let the super admin configure a tenant's monitoring profiles
  // on the tenant's behalf. They impersonate the tenant (actAsTenant) and then
  // delegate to the SAME sourceController functions the tenant app uses, so the
  // behaviour is identical: Source creation + POI auto-link/create + background
  // profile fetch & initial scan + audit logging — all scoped to the tenant.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/profiles
  // Server-side paginated, tenant-scoped list of monitoring profiles (sources)
  // plus aggregate counts (per-platform totals/active + risk levels) so the admin
  // UI can render metrics & platform badges without loading every record.
  // Query: ?platform=&search=&category=&status=&page=&limit=
  listTenantProfiles: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { platform, search, category, status } = req.query;
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const skip = (page - 1) * limit;

      // Page query (tenant-scoped + active filters)
      const query = { ...withTenant(req) };
      if (platform && platform !== 'all') query.platform = platform;
      if (category && category !== 'all') query.category = String(category).toLowerCase();
      if (status === 'active') query.is_active = true;
      else if (status === 'paused') query.is_active = false;
      if (search) {
        const esc = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rx = { $regex: esc, $options: 'i' };
        query.$or = [{ identifier: rx }, { display_name: rx }];
      }

      // Counts query: tenant-scoped, honours search/category/status but NOT platform
      // (so platform tab badges show totals across platforms for the current filters).
      const countsQuery = { ...withTenant(req) };
      if (category && category !== 'all') countsQuery.category = String(category).toLowerCase();
      if (status === 'active') countsQuery.is_active = true;
      else if (status === 'paused') countsQuery.is_active = false;
      if (search) {
        const esc = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rx = { $regex: esc, $options: 'i' };
        countsQuery.$or = [{ identifier: rx }, { display_name: rx }];
      }

      const [data, total, byPlatform] = await Promise.all([
        Source.find(query).sort({ created_at: -1 }).skip(skip).limit(limit).lean(),
        Source.countDocuments(query),
        Source.aggregate([
          { $match: countsQuery },
          {
            $group: {
              _id: '$platform',
              total: { $sum: 1 },
              active: { $sum: { $cond: ['$is_active', 1, 0] } },
              high: { $sum: { $cond: [{ $in: ['$risk_level', ['high', 'critical']] }, 1, 0] } },
              medium: { $sum: { $cond: [{ $eq: ['$risk_level', 'medium'] }, 1, 0] } }
            }
          }
        ])
      ]);

      const platformCounts = {};
      for (const p of byPlatform) {
        platformCounts[p._id] = { total: p.total, active: p.active, high: p.high, medium: p.medium };
      }

      res.json({
        data,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
        platformCounts
      });
    } catch (error) {
      console.error('[listTenantProfiles]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/profiles
  createTenantProfile: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return sourceController.createSource(req, res);
    } catch (error) {
      console.error('[createTenantProfile]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/profiles/:id
  updateTenantProfile: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return sourceController.updateSource(req, res);
    } catch (error) {
      console.error('[updateTenantProfile]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/profiles/:id
  deleteTenantProfile: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return sourceController.deleteSource(req, res);
    } catch (error) {
      console.error('[deleteTenantProfile]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/profiles/:id/toggle
  toggleTenantProfile: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return sourceController.toggleSourceStatus(req, res);
    } catch (error) {
      console.error('[toggleTenantProfile]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/profiles/:id/scan
  scanTenantProfile: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return sourceController.scanNow(req, res);
    } catch (error) {
      console.error('[scanTenantProfile]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ── BluGate credentials ────────────────────────────────────────────────
  // BluGate issues ONE API key + client code per tenant; the same pair serves
  // every platform. Stored in the tenant's own database, write-only over the
  // wire: responses say whether a credential is set, never what it is.
  //
  // Reached only from here, never from a tenant-facing route. These are
  // provisioned centrally — a tenant admin has no business reading or rotating
  // the key that meters their own quota.
  //
  // The tenant's DATABASE is already in scope: router.param('tenantId') entered
  // it around next(), so blugateConfigController reads and writes the row in
  // that tenant's own database without being told which one.

  // GET /api/super-admin/tenants/:tenantId/blugate
  getTenantBlugate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return blugateConfigController.get(req, res);
    } catch (error) {
      console.error('[getTenantBlugate]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/blugate
  updateTenantBlugate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return blugateConfigController.upsert(req, res);
    } catch (error) {
      console.error('[updateTenantBlugate]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/blugate
  deleteTenantBlugate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return blugateConfigController.remove(req, res);
    } catch (error) {
      console.error('[deleteTenantBlugate]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/blugate/test/:slug
  testTenantBlugate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return blugateConfigController.test(req, res);
    } catch (error) {
      console.error('[testTenantBlugate]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/profiles/:id/poi
  // Returns the POI linked to a source (used to populate the edit form, mirrors
  // the tenant app's /poi/by-source/:sourceId call).
  getTenantProfilePOI: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      // poiController.getPoiBySourceId reads req.params.sourceId
      req.params.sourceId = req.params.id;
      return poiController.getPoiBySourceId(req, res);
    } catch (error) {
      console.error('[getTenantProfilePOI]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Keyword Management (monitoring keywords for grievance fetching +
  // matched-keyword detection in alert content from profile monitoring).
  // Impersonates the tenant and delegates to the SAME keywordController the
  // tenant app uses, so behaviour & tenant scoping are identical.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/keywords
  listTenantKeywords: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return keywordController.getKeywords(req, res);
    } catch (error) {
      console.error('[listTenantKeywords]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/keywords
  createTenantKeyword: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return keywordController.createKeyword(req, res);
    } catch (error) {
      console.error('[createTenantKeyword]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/keywords/:id
  deleteTenantKeyword: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return keywordController.deleteKeyword(req, res);
    } catch (error) {
      console.error('[deleteTenantKeyword]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/keywords/scan
  // Retroactively re-scans this tenant's recent content against its keywords.
  scanTenantKeywords: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return keywordController.triggerRescan(req, res);
    } catch (error) {
      console.error('[scanTenantKeywords]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Event Management (event-based monitoring: name, location, date range,
  // multilingual keywords + polling interval). Impersonates the tenant and
  // delegates to the SAME eventController the tenant app uses, so behaviour,
  // payload normalization, status lifecycle and tenant scoping are identical.
  //
  // NOTE: the tenant eventController reads the event id from req.params.id, so
  // these routes must use :id (not :eventId).
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/events  (?status=)
  listTenantEvents: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.listEvents(req, res);
    } catch (error) {
      console.error('[listTenantEvents]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/events
  createTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.createEvent(req, res);
    } catch (error) {
      console.error('[createTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/events/:id
  updateTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.updateEvent(req, res);
    } catch (error) {
      console.error('[updateTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/events/:id
  deleteTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.deleteEvent(req, res);
    } catch (error) {
      console.error('[deleteTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/events/:id/pause
  pauseTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.pauseEvent(req, res);
    } catch (error) {
      console.error('[pauseTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/events/:id/resume
  resumeTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.resumeEvent(req, res);
    } catch (error) {
      console.error('[resumeTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/events/:id/archive
  archiveTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.archiveEvent(req, res);
    } catch (error) {
      console.error('[archiveTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/events/:id/scan
  // Manually fetch & analyse new content for the event ("Fetch Now").
  scanTenantEvent: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return eventController.runEventScan(req, res);
    } catch (error) {
      console.error('[scanTenantEvent]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Grievance Management (POLITICAL).
  //
  // CONFIG = the monitored government "mention handles" (GrievanceSource records)
  // used for grievance content fetching. The rest is read-only analytics for the
  // grievance visuals (totals, sentiment positive/moderate/negative, platform-wise,
  // category-wise, topics). Keywords used for grievance keyword-search live in the
  // shared Keyword collection (managed under the Keywords config tab).
  //
  // Impersonates the tenant and delegates to the SAME grievanceController the
  // tenant app uses — identical behaviour, profile lookup, caps and tenant scoping.
  // (grievanceController source handlers read the source id from req.params.id.)
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/grievance-sources  (?platform=)
  listTenantGrievanceSources: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return grievanceController.getSources(req, res);
    } catch (error) {
      console.error('[listTenantGrievanceSources]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/grievance-sources
  createTenantGrievanceSource: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return grievanceController.addSource(req, res);
    } catch (error) {
      console.error('[createTenantGrievanceSource]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/grievance-sources/:id
  updateTenantGrievanceSource: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return grievanceController.updateSource(req, res);
    } catch (error) {
      console.error('[updateTenantGrievanceSource]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/grievance-sources/:id
  deleteTenantGrievanceSource: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return grievanceController.deleteSource(req, res);
    } catch (error) {
      console.error('[deleteTenantGrievanceSource]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/grievance-stats
  getTenantGrievanceStats: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return grievanceController.getStats(req, res);
    } catch (error) {
      console.error('[getTenantGrievanceStats]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/grievance-dashboard  (platform-wise)
  // Force client_only=false so the platform totals reflect ALL grievances and
  // reconcile with the Total card (the tenant app's getDashboardStats otherwise
  // defaults to the client-relevant subset).
  getTenantGrievanceDashboard: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.query = { ...req.query, client_only: 'false' };
      return grievanceController.getDashboardStats(req, res);
    } catch (error) {
      console.error('[getTenantGrievanceDashboard]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/grievance-sentiment  (political-only)
  // Returns { distribution: { positive, neutral, negative } }.
  //
  // IMPORTANT: this mirrors the tenant Grievances page's pill counts (the
  // `sentiment_counts` computed inside grievanceController.getGrievances), NOT
  // getSentimentAnalytics. The pills count EVERY active grievance and bucket
  // anything that isn't explicitly positive/negative (including null / not-yet-
  // analyzed) into "neutral", with no relevance filter — so the three buckets sum to
  // the Total. getSentimentAnalytics instead excludes un-analyzed rows and
  // applies client_only=true, which under-counts and won't reconcile with the Total.
  getTenantGrievanceSentiment: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const rows = await Grievance.aggregate([
        { $match: { ...withTenant(req), is_active: true } },
        { $group: { _id: '$analysis.sentiment', count: { $sum: 1 } } }
      ]);

      const distribution = { positive: 0, neutral: 0, negative: 0 };
      for (const r of rows) {
        const k = r._id === 'positive' || r._id === 'negative' ? r._id : 'neutral';
        distribution[k] += r.count || 0;
      }

      res.json({ distribution });
    } catch (error) {
      console.error('[getTenantGrievanceSentiment]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/grievance-categories  (political-only)
  // Returns { categories: [{name,count}], topics: [{name,count}] }.
  // Force client_only=false so the breakdown spans ALL analyzed grievances,
  // consistent with the unfiltered totals shown elsewhere on the page.
  getTenantGrievanceCategories: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.query = { ...req.query, client_only: 'false' };
      return grievanceController.getCategoryAnalytics(req, res);
    } catch (error) {
      console.error('[getTenantGrievanceCategories]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Threshold / Configuration Management.
  //
  // Lets the super admin control a tenant's monitoring configuration: the
  // per-platform/per-category monitoring frequency matrix, events & grievance
  // intervals + on/off switches, risk levels (all in Settings.api_config), and
  // the per-platform viral velocity thresholds (AlertThreshold). Impersonates the
  // tenant and delegates to the SAME settings / alert-threshold controllers the
  // tenant app uses — identical behaviour and tenant scoping.
  //
  // The tenant settings/threshold controllers gate writes on a superadmin/analyst
  // role, so we elevate the synthetic actor's role accordingly before delegating.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/settings
  getTenantSettings: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return settingsController.getSettings(req, res);
    } catch (error) {
      console.error('[getTenantSettings]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/settings
  updateTenantSettings: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.user.role = 'superadmin'; // pass the controller's role gate
      return settingsController.updateSettings(req, res);
    } catch (error) {
      console.error('[updateTenantSettings]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/alert-thresholds
  getTenantAlertThresholds: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return alertThresholdController.getAlertThresholds(req, res);
    } catch (error) {
      console.error('[getTenantAlertThresholds]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/alert-thresholds/bulk
  updateTenantAlertThresholds: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.user.role = 'superadmin'; // pass the controller's role gate
      return alertThresholdController.bulkUpdateThresholds(req, res);
    } catch (error) {
      console.error('[updateTenantAlertThresholds]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ───────────────────────────────────────────────────────────────────────────
  // Tenant Access Management (officers/users + page/feature permissions).
  //
  // Lets the super admin create application users for a tenant and assign
  // page/feature-level permissions. Impersonates the tenant (actAsTenant) and
  // delegates to the SAME rbacController / authController the tenant app uses, so
  // every read/write is tenant-scoped (withTenant + tenant_id binding) exactly
  // like the tenant's own Access Management page.
  //
  // NOTE: rbac handlers read the user id from req.params.userId.
  // ───────────────────────────────────────────────────────────────────────────

  // GET /api/super-admin/tenants/:tenantId/users
  listTenantUsers: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.getAllUsers(req, res);
    } catch (error) {
      console.error('[listTenantUsers]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/access-pages
  // The catalog of pages + their features (static; same for every tenant).
  getTenantAccessPages: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.getAllPages(req, res);
    } catch (error) {
      console.error('[getTenantAccessPages]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/users
  // Create an application user bound to this tenant. actAsTenant sets req.tenantId
  // from the URL, and rbacController.createUser binds the new user to req.tenantId —
  // so the user can only ever belong to the targeted tenant.
  createTenantUser: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.createUser(req, res);
    } catch (error) {
      console.error('[createTenantUser]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/users/:userId
  updateTenantUser: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.updateUser(req, res);
    } catch (error) {
      console.error('[updateTenantUser]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/super-admin/tenants/:tenantId/users/:userId
  deleteTenantUser: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.deleteUser(req, res);
    } catch (error) {
      console.error('[deleteTenantUser]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/super-admin/tenants/:tenantId/users/:userId/permissions
  getTenantUserPermissions: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.getUserPermissions(req, res);
    } catch (error) {
      console.error('[getTenantUserPermissions]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/tenants/:tenantId/users/:userId/permissions
  updateTenantUserPermissions: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return rbacController.updateUserPermissions(req, res);
    } catch (error) {
      console.error('[updateTenantUserPermissions]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Viral Campaign requests (cross-tenant; service-key only) ───────────────
  // The orchestrator aggregates requests from every tenant of this vertical so the
  // super admin can validate them. This is intentionally NOT tenant-scoped — it is
  // reachable only via the service-key super-admin routes, never the tenant JWT.

  // GET /api/super-admin/viral-campaigns?status=
  listAllViralCampaigns: async (req, res) => {
    try {
      const ViralCampaign = require('../models/ViralCampaign');
      const query = {};
      if (req.query.status && req.query.status !== 'all') query.status = req.query.status;
      const requests = await ViralCampaign.find(query).sort({ created_at: -1 }).lean();
      // Decorate with tenant display name for the super-admin list.
      const tenantIds = [...new Set(requests.map((r) => r.tenant_id).filter(Boolean))];
      const tenants = await Tenant.find({ id: { $in: tenantIds } }).select('id name slug type').lean();
      const tenantById = new Map(tenants.map((t) => [t.id, t]));
      // This merged app serves BOTH political and state tenants; the campaign's own
      // `type` is a fixed vertical and can't tell them apart. Expose the tenant's real
      // type so the Super Admin lists each request ONCE under the correct vertical.
      res.json({
        ok: true,
        requests: requests.map((r) => {
          const t = tenantById.get(r.tenant_id);
          return {
            ...r,
            tenant_name: t?.name || t?.slug || r.tenant_id,
            tenant_type: t?.type || r.type || 'political',
          };
        }),
      });
    } catch (error) {
      console.error('[listAllViralCampaigns]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/viral-campaigns/:id
  // Updates super-admin review fields (status / approved_budget / approved_target_reach /
  // approved_deadline / offer_type / fixed_amount / linked_campaign_id / rejection_reason)
  // by the campaign's `id`.
  updateViralCampaignAdmin: async (req, res) => {
    try {
      const ViralCampaign = require('../models/ViralCampaign');
      const campaign = await ViralCampaign.findOne({ id: req.params.id });
      if (!campaign) return res.status(404).json({ message: 'Viral campaign not found' });

      const prevStatus = campaign.status;
      const allowed = ['status', 'approved_budget', 'approved_target_reach', 'approved_deadline', 'offer_type', 'fixed_amount', 'linked_campaign_id', 'rejection_reason', 'results'];
      allowed.forEach((f) => { if (req.body[f] !== undefined) campaign[f] = req.body[f]; });

      // Audit trail — the Super Admin passes actor_name/actor_role so we record WHO
      // approved / rejected and WHEN, plus a history entry per status transition.
      if (!Array.isArray(campaign.history)) campaign.history = [];
      const actor = req.body.actor_name || 'Super Admin';
      const role = req.body.actor_role || 'superadmin';
      const now = new Date();
      // The reviewer can cut the reach / deadline the tenant asked for before approving.
      // The requested fields are never overwritten, so the approval note spells out
      // "requested → approved" for whichever of them actually moved, and degrades to the
      // original bare `Budget ₹X (type)` line when the numbers were accepted as-is.
      const inr = (v) => Number(v).toLocaleString('en-IN');
      const day = (v) => new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      const approvalNote = () => {
        const parts = [];
        if (campaign.approved_budget != null) parts.push(`Budget ₹${campaign.approved_budget} (${campaign.offer_type || 'auction'})`);
        const reachWas = Number(campaign.target_reach);
        const reachNow = Number(campaign.approved_target_reach);
        if (Number.isFinite(reachNow) && reachNow !== reachWas) {
          parts.push(`Reach ${Number.isFinite(reachWas) ? `${inr(reachWas)} → ` : ''}${inr(reachNow)}`);
        }
        const dueWas = campaign.deadline ? new Date(campaign.deadline) : null;
        const dueNow = campaign.approved_deadline ? new Date(campaign.approved_deadline) : null;
        const hadDue = dueWas && !Number.isNaN(dueWas.getTime());
        // Same-day is not a change — the two sides arrive as a Date and an ISO string.
        if (dueNow && !Number.isNaN(dueNow.getTime()) && !(hadDue && dueWas.toDateString() === dueNow.toDateString())) {
          parts.push(`Deadline ${hadDue ? `${day(dueWas)} → ` : ''}${day(dueNow)}`);
        }
        return parts.join(' · ');
      };

      if (req.body.status && req.body.status !== prevStatus) {
        if (req.body.status === 'open') {
          campaign.approved_by = actor; campaign.approved_at = now;
          campaign.history.push({ action: 'approved', by: actor, role, note: approvalNote(), at: now });
        } else if (req.body.status === 'rejected') {
          campaign.rejected_by = actor; campaign.rejected_at = now;
          campaign.history.push({ action: 'rejected', by: actor, role, note: campaign.rejection_reason || '', at: now });
        } else {
          campaign.history.push({ action: `status:${req.body.status}`, by: actor, role, at: now });
        }
      }
      await campaign.save();
      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[updateViralCampaignAdmin]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/viral-campaigns
  // Super Admin raises a viral request ON BEHALF OF a tenant. Created as 'pending'
  // so it still flows through the normal approval step, but tagged (created_by_role
  // = 'superadmin') for the audit trail.
  createViralCampaignForTenant: async (req, res) => {
    try {
      const ViralCampaign = require('../models/ViralCampaign');
      const tenant = await Tenant.findOne({ id: req.params.tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { title, description, target_platforms, target_reach, budget, location, deadline, actor_name } = req.body;
      if (!title) return res.status(400).json({ message: 'title is required' });
      // A campaign with no platform cannot be delivered or measured: deliverables fall back
  // to one post per platform, the creator is never told where to post, and nothing can be
  // matched or counted against it. Refuse it rather than publish an unworkable auction.
      const platforms = (Array.isArray(target_platforms) ? target_platforms : []).filter(Boolean);
      if (!platforms.length) return res.status(400).json({ message: 'Select at least one platform' });

      const actor = actor_name || 'Super Admin';
      const now = new Date();
      const { buildCreative } = require('../utils/viralCreative');
      const campaign = await ViralCampaign.create({
        tenant_id: tenant.id,
        type: tenant.type === 'police' ? 'police' : 'political', // ViralCampaign enum is political|police
        requested_by: actor,
        created_by: actor,
        created_by_role: 'superadmin',
        history: [{ action: 'created', by: actor, role: 'superadmin', note: 'Raised by Super Admin for tenant', at: now }],
        title,
        description: description || '',
        ...buildCreative(req.body),   // content_type, content_url, caption, hashtags, media, platform_content
        target_platforms: platforms,
        target_reach: Number(target_reach) || undefined,
        budget: Number(budget) || undefined,
        location: location || undefined,
        deadline: deadline ? new Date(deadline) : undefined,
        status: 'pending',
      });
      res.status(201).json({ ok: true, campaign });
    } catch (error) {
      console.error('[createViralCampaignForTenant]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ── AI Campaign Suggestions (cross-tenant; service-key only) ───────────────
  // Generated on demand from a single tenant's own grievances + alerts.

  // GET /api/super-admin/campaign-suggestions?status=
  listAllCampaignSuggestions: async (req, res) => {
    try {
      const CampaignSuggestion = require('../models/CampaignSuggestion');
      const query = {};
      if (req.query.status && req.query.status !== 'all') query.status = req.query.status;
      else if (!req.query.status) query.status = 'new';
      const suggestions = await CampaignSuggestion.find(query)
        .sort({ impact_score: -1, urgency_score: -1, created_at: -1 }).lean();
      const tenantIds = [...new Set(suggestions.map((s) => s.tenant_id).filter(Boolean))];
      const tenants = await Tenant.find({ id: { $in: tenantIds } }).select('id name slug').lean();
      const nameById = new Map(tenants.map((t) => [t.id, t.name || t.slug || t.id]));
      res.json({ ok: true, suggestions: suggestions.map((s) => ({ ...s, tenant_name: nameById.get(s.tenant_id) || s.tenant_id })) });
    } catch (error) {
      console.error('[listAllCampaignSuggestions]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/super-admin/tenants/:tenantId/campaign-suggestions/generate
  generateCampaignSuggestions: async (req, res) => {
    try {
      const tenant = await Tenant.findOne({ id: req.params.tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      const { generateForTenant } = require('../services/campaignSuggestionService');
      const days = Math.min(Math.max(Number(req.body?.days) || 7, 1), 30);
      const sources = Array.isArray(req.body?.sources) ? req.body.sources : undefined;
      const suggestions = await generateForTenant(tenant.id, {
        days, sources,
        generatedBy: req.body?.actor_name || 'Super Admin',
        generatedByRole: 'superadmin',
      });
      res.json({ ok: true, suggestions });
    } catch (error) {
      if (error.code === 'AI_NOT_CONFIGURED') return res.status(503).json({ message: error.message });
      console.error('[generateCampaignSuggestions]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/super-admin/campaign-suggestions/:id  (status / linked_campaign_id)
  updateCampaignSuggestion: async (req, res) => {
    try {
      const CampaignSuggestion = require('../models/CampaignSuggestion');
      const suggestion = await CampaignSuggestion.findOne({ id: req.params.id });
      if (!suggestion) return res.status(404).json({ message: 'Suggestion not found' });
      ['status', 'linked_campaign_id'].forEach((f) => { if (req.body[f] !== undefined) suggestion[f] = req.body[f]; });
      await suggestion.save();
      res.json({ ok: true, suggestion });
    } catch (error) {
      console.error('[updateCampaignSuggestion]', error);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Candidate management (STATE product) ───────────────────────────────────
  // Delegate to the SAME candidateController the tenant app uses, scoped via
  // actAsTenant(req, :tenantId) so all reads/writes stay tenant‑isolated.
  listTenantCandidates: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return candidateController.list(req, res);
    } catch (error) { console.error('[listTenantCandidates]', error); res.status(500).json({ message: error.message }); }
  },
  createTenantCandidate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return candidateController.create(req, res);
    } catch (error) { console.error('[createTenantCandidate]', error); res.status(500).json({ message: error.message }); }
  },
  updateTenantCandidate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.params.id = req.params.candidateId;
      return candidateController.update(req, res);
    } catch (error) { console.error('[updateTenantCandidate]', error); res.status(500).json({ message: error.message }); }
  },
  // POST /api/super-admin/tenants/:tenantId/retag-grievances
  // Re-run location tagging over the tenant's EXISTING grievances against the current
  // (whole-state) location_config. Needed after the state is (re)configured so grievances
  // ingested earlier get a constituency and start populating the per-candidate views.
  retagTenantGrievances: async (req, res) => {
    try {
      const tenant = await Tenant.findOne({ id: req.params.tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      const result = await require('../services/grievanceService').retagTenantGrievances(tenant.id);
      res.json({ ok: true, ...result });
    } catch (error) { console.error('[retagTenantGrievances]', error); res.status(500).json({ message: error.message }); }
  },
  setTenantCandidateConstituency: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.params.id = req.params.candidateId;
      return candidateController.setConstituency(req, res);
    } catch (error) { console.error('[setTenantCandidateConstituency]', error); res.status(500).json({ message: error.message }); }
  },
  deleteTenantCandidate: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      req.params.id = req.params.candidateId;
      return candidateController.delete(req, res);
    } catch (error) { console.error('[deleteTenantCandidate]', error); res.status(500).json({ message: error.message }); }
  },

  // ── Booth-level roll import ───────────────────────────────────────────────
  // Same actAsTenant delegation as candidates: req.tenantId is set, so every
  // query inside boothImportController is withTenant()-scoped and one tenant's
  // roll can never be written into or read from another's.
  listTenantBoothImports: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.listImports(req, res);
    } catch (error) { console.error('[listTenantBoothImports]', error); res.status(500).json({ message: error.message }); }
  },
  createTenantBoothImport: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.createImport(req, res);
    } catch (error) { console.error('[createTenantBoothImport]', error); res.status(500).json({ message: error.message }); }
  },
  getTenantBoothImport: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.getImport(req, res);
    } catch (error) { console.error('[getTenantBoothImport]', error); res.status(500).json({ message: error.message }); }
  },
  uploadTenantBoothParts: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.uploadParts(req, res);
    } catch (error) { console.error('[uploadTenantBoothParts]', error); res.status(500).json({ message: error.message }); }
  },
  commitTenantBoothImport: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.commitImport(req, res);
    } catch (error) { console.error('[commitTenantBoothImport]', error); res.status(500).json({ message: error.message }); }
  },
  abortTenantBoothImport: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.abortImport(req, res);
    } catch (error) { console.error('[abortTenantBoothImport]', error); res.status(500).json({ message: error.message }); }
  },
  setTenantBoothImportYear: async (req, res) => {
    try {
      const tenant = await actAsTenant(req, req.params.tenantId);
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
      return boothImportController.setImportYear(req, res);
    } catch (error) { console.error('[setTenantBoothImportYear]', error); res.status(500).json({ message: error.message }); }
  },

  // POST /api/super-admin/tenants/:tenantId/candidate-photo-upload
  // Accepts a base64 data-URL image and stores it on THIS saga's public folder
  // under /uploads/candidates (same disk-storage approach as branding), so the
  // tenant app + party dashboard load the candidate photo directly, same-origin.
  // Body: { image: 'data:image/...;base64,...' }
  uploadTenantCandidatePhoto: async (req, res) => {
    try {
      const { tenantId } = req.params;
      const tenant = await Tenant.findOne({ id: tenantId });
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { image } = req.body;
      const m = /^data:(image\/(png|jpe?g|webp|gif|avif|svg\+xml));base64,(.+)$/i.exec(image || '');
      if (!m) return res.status(400).json({ message: 'Invalid image data' });

      const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : (m[2].toLowerCase() === 'svg+xml' ? 'svg' : m[2].toLowerCase());
      const buf = Buffer.from(m[3], 'base64');
      if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ message: 'Image too large (max 5MB)' });

      const fs = require('fs');
      const path = require('path');
      const dir = path.join(__dirname, '../../public/uploads/candidates');
      fs.mkdirSync(dir, { recursive: true });
      const filename = `${tenantId}-cand-${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(dir, filename), buf);

      // Relative URL — resolves against whatever tenant subdomain the browser is on.
      res.json({ ok: true, url: `/uploads/candidates/${filename}` });
    } catch (error) {
      console.error('[uploadTenantCandidatePhoto]', error);
      res.status(500).json({ message: error.message });
    }
  }
};

module.exports = superAdminController;
