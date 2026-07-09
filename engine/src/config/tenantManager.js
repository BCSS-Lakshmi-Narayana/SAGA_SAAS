/**
 * Tenant Manager — Multi-Database Connector & Settings Loader
 * 
 * Connects to each tenant's MongoDB using separate Mongoose connections.
 * Loads Settings, Sources, Events, and Grievance config from each tenant DB.
 * Re-reads settings every cycle so admin changes take effect without restart.
 */

const mongoose = require('mongoose');
const { getTempContentModel } = require('../models/TempContent');

// Schemas (lightweight copies — only fields the engine needs to READ)
const settingsSchema = new mongoose.Schema({}, { strict: false, collection: 'settings' });
const sourceSchema = new mongoose.Schema({}, { strict: false, collection: 'sources' });
const eventSchema = new mongoose.Schema({}, { strict: false, collection: 'events' });
const telegramGroupSchema = new mongoose.Schema({}, { strict: false, collection: 'telegramgroups' });
const grievanceSourceSchema = new mongoose.Schema({}, { strict: false, collection: 'grievancesources' });
const keywordSchema = new mongoose.Schema({}, { strict: false, collection: 'keywords' });

function buildDefaultSettings() {
  const defaultFreq = 5;
  const categories = ['political', 'communal', 'trouble_makers', 'defamation', 'narcotics', 'history_sheeters', 'others'];
  const monitoringFreq = categories.reduce((acc, cat) => {
    acc[cat] = defaultFreq;
    return acc;
  }, {});

  return {
    id: 'global_settings',
    monitoring_interval_minutes: defaultFreq,
    api_config: {
      monitoring: {
        enabled: true,
        frequencies: {
          x: { ...monitoringFreq },
          instagram: { ...monitoringFreq },
          facebook: { ...monitoringFreq },
          youtube: { ...monitoringFreq }
        }
      },
      events: {
        enabled: true,
        x: defaultFreq,
        instagram: defaultFreq,
        facebook: defaultFreq,
        youtube: defaultFreq
      },
      grievances: {
        enabled: true,
        x: 10,
        facebook: 10,
        instagram: 10,
        youtube: 10
      },
      telegram: {
        enabled: true,
        sync_interval: 3
      }
    }
  };
}

class TenantManager {
  constructor() {
    this.tenants = new Map();
    this.initialized = false;
  }

  /**
   * Parse tenant configs from environment variables.
   * Format: TENANT_1_NAME, TENANT_1_DB_URI, TENANT_2_NAME, TENANT_2_DB_URI, ...
   */
  parseTenantConfigs() {
    const configs = [];
    for (let i = 1; i <= 20; i++) {
      const name = process.env[`TENANT_${i}_NAME`];
      const dbUri = process.env[`TENANT_${i}_DB_URI`];
      if (!name || !dbUri) continue;
      configs.push({ name: name.trim(), dbUri: dbUri.trim() });
    }
    if (configs.length === 0) {
      throw new Error('No tenant configurations found in .env. Need at least TENANT_1_NAME and TENANT_1_DB_URI');
    }
    return configs;
  }

  /**
   * Connect to all tenant databases and register models.
   */
  async initialize() {
    const configs = this.parseTenantConfigs();
    console.log(`[TenantManager] Found ${configs.length} tenant(s): ${configs.map(c => c.name).join(', ')}`);

    for (const config of configs) {
      try {
        const connection = await mongoose.createConnection(config.dbUri, {
          maxPoolSize: 5,
          serverSelectionTimeoutMS: 10000,
          socketTimeoutMS: 45000
        }).asPromise();

        console.log(`[TenantManager] ✅ Connected to ${config.name} (${config.dbUri.replace(/\/\/.*@/, '//***@')})`);

        // Register models on this tenant's connection
        const Settings = connection.model('Settings', settingsSchema);
        const Source = connection.model('Source', sourceSchema);
        const Event = connection.model('Event', eventSchema);
        const TelegramGroup = connection.model('TelegramGroup', telegramGroupSchema);
        const GrievanceSource = connection.model('GrievanceSource', grievanceSourceSchema);
        const Keyword = connection.model('Keyword', keywordSchema);
        const TempContent = getTempContentModel(connection);

        // Resolve the real UUID id from the tenants collection if it exists
        let realId = config.name;
        try {
          const tenantDoc = await connection.db.collection('tenants').findOne({ slug: config.name });
          if (tenantDoc && tenantDoc.id) {
            realId = tenantDoc.id;
            console.log(`[TenantManager] Resolved real UUID for ${config.name} -> ${realId}`);
          }
        } catch (e) {
          console.warn(`[TenantManager] Could not resolve real UUID for ${config.name}, falling back to slug:`, e.message);
        }

        this.tenants.set(config.name, {
          name: config.name,
          id: realId,
          dbUri: config.dbUri,
          connection,
          models: { Settings, Source, Event, TelegramGroup, GrievanceSource, Keyword, TempContent },
          // Cached data (refreshed every cycle)
          settings: null,
          sources: [],
          events: [],
          telegramGroups: [],
          grievanceSources: [],
          keywords: []
        });
      } catch (err) {
        console.error(`[TenantManager] ❌ Failed to connect to ${config.name}: ${err.message}`);
      }
    }

    if (this.tenants.size === 0) {
      throw new Error('Failed to connect to any tenant database');
    }

    this.initialized = true;
    console.log(`[TenantManager] Initialized with ${this.tenants.size} tenant(s)`);
  }

  /**
   * Refresh settings, sources, events from all tenant databases.
   * Called at the start of every engine cycle.
   */
  async refreshAll() {
    for (const [name, tenant] of this.tenants) {
      try {
        await this.refreshTenant(tenant);
      } catch (err) {
        console.error(`[TenantManager] Error refreshing ${name}: ${err.message}`);
      }
    }
  }

  async refreshTenant(tenant) {
    const { name, id, models } = tenant;

    // Load settings
    let settings = await models.Settings.findOne({ tenant_id: id }).lean();
    if (!settings) {
      settings = await models.Settings.findOne({ id: 'global_settings' }).lean();
    }
    if (!settings) {
      console.warn(`[TenantManager] ⚠️ No settings found for ${tenant.name}. Using default engine settings.`);
      tenant.settings = buildDefaultSettings();
    } else {
      tenant.settings = settings;
    }

    // Load active sources; fallback to all sources for legacy tenants where is_active is missing.
    let sources = await models.Source.find({ tenant_id: id, is_active: true }).lean();
    if (sources.length === 0) {
      sources = await models.Source.find({ is_active: true }).lean();
    }
    if (sources.length === 0) {
      sources = await models.Source.find({ tenant_id: id }).lean();
    }
    if (sources.length === 0) {
      sources = await models.Source.find({}).lean();
    }
    tenant.sources = sources;

    // Load all events; module-level tenant strategy decides inclusion rules.
    let events = await models.Event.find({ tenant_id: id }).lean();
    if (events.length === 0) {
      events = await models.Event.find({}).lean();
    }
    tenant.events = events;

    // Load telegram groups
    let telegramGroups = await models.TelegramGroup.find({ tenant_id: id, is_active: true, status: 'joined' }).lean();
    if (telegramGroups.length === 0) {
      telegramGroups = await models.TelegramGroup.find({ is_active: true, status: 'joined' }).lean();
    }
    tenant.telegramGroups = telegramGroups;

    // Load active grievance sources (Punjab-compatible dedicated source model)
    let grievanceSources = await models.GrievanceSource.find({ tenant_id: id, is_active: true }).lean();
    if (grievanceSources.length === 0) {
      grievanceSources = await models.GrievanceSource.find({ is_active: true }).lean();
    }
    tenant.grievanceSources = grievanceSources;

    // Load active keywords (used by tenant-specific keyword grievance strategies)
    let keywords = await models.Keyword.find({ tenant_id: id, is_active: true }).lean();
    if (keywords.length === 0) {
      keywords = await models.Keyword.find({ is_active: true }).lean();
    }
    tenant.keywords = keywords;

    console.log(`[TenantManager] 🔄 ${tenant.name}: ${tenant.sources.length} sources, ${tenant.events.length} events, ${tenant.grievanceSources.length} grievance sources, ${tenant.keywords.length} keywords`);
  }

  /**
   * Get all connected tenants.
   */
  getAllTenants() {
    return Array.from(this.tenants.values());
  }

  /**
   * Get a specific tenant by name.
   */
  getTenant(name) {
    return this.tenants.get(name);
  }

  /**
   * Write raw fetched data to a tenant's temp_content collection.
   */
  async writeTempContent(tenantName, items) {
    const tenant = this.tenants.get(tenantName);
    if (!tenant) {
      console.error(`[TenantManager] Cannot write temp content — tenant "${tenantName}" not found`);
      return;
    }

    if (!items || items.length === 0) return;

    // Blura flow: only profile content should enter temp->analysis pipeline.
    if (String(tenantName).toLowerCase() === 'blura_saga') {
      items = items.filter((item) => String(item?.module || '').toLowerCase() === 'profile');
      if (items.length === 0) {
        console.log('[TenantManager] ⏭️ Dropped non-profile temp items for blura_saga');
        return;
      }
    }

    try {
      const docs = items.map(item => ({
        tenant_id: tenant.id || tenantName,
        tenant_name: tenantName,
        module: item.module,
        platform: item.platform,
        source_id: item.source_id || null,
        source_identifier: item.source_identifier || null,
        source_category: item.source_category || null,
        source_display_name: item.source_display_name || null,
        event_id: item.event_id || null,
        event_name: item.event_name || null,
        event_keywords: item.event_keywords || [],
        raw_data: item.raw_data,
        status: 'pending',
        attempts: 0,
        created_at: new Date()
      }));

      await tenant.models.TempContent.insertMany(docs, { ordered: false });
      console.log(`[TenantManager] 📥 Wrote ${docs.length} temp items for ${tenantName} (${items[0]?.platform || '?'})`);
    } catch (err) {
      // Ignore duplicate key errors from insertMany
      if (err.code === 11000) {
        console.log(`[TenantManager] Some duplicates skipped for ${tenantName}`);
      } else {
        console.error(`[TenantManager] Error writing temp content for ${tenantName}: ${err.message}`);
      }
    }
  }

  /**
   * Graceful shutdown — close all connections.
   */
  async shutdown() {
    for (const [name, tenant] of this.tenants) {
      try {
        await tenant.connection.close();
        console.log(`[TenantManager] Closed connection to ${name}`);
      } catch (err) {
        console.error(`[TenantManager] Error closing ${name}: ${err.message}`);
      }
    }
  }
}

// Singleton
const tenantManager = new TenantManager();
module.exports = tenantManager;
