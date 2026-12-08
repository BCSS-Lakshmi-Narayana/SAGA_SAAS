const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    slug: { type: String, unique: true, required: true, index: true },
    type: { type: String, enum: ['political', 'police', 'state'], required: true },
    name: { type: String, required: true },
    status: { type: String, enum: ['trial', 'active', 'suspended', 'terminated'], default: 'trial' },
    // The host this tenant answers on, matched against the request's Host header
    // before any subdomain rule is tried (see middleware/tenantMiddleware.js).
    // Empty means "resolve me by subdomain slug", which is what every tenant did
    // before this field existed.
    //
    // Store the hostname only — no scheme, no port, no path ("bsk.saga.in", not
    // "https://bsk.saga.in:8002"). Matching is case-insensitive and the port is
    // stripped from the request before comparing, so a value with a port in it
    // would simply never match.
    //
    // Set it to "localhost" to point local development at this tenant without
    // touching any config: the request host on localhost is exactly that, so this
    // tenant wins over DEFAULT_TENANT_SLUG.
    domain: { type: String, default: '', trim: true, lowercase: true, index: true },
    // Which database holds this tenant's data. Left empty it is derived from the
    // slug (config/tenantConnections.dbNameFor); set explicitly, a tenant can be
    // moved to another database without a code change. Ignored while
    // TENANT_DB_MODE is "shared".
    db_name: { type: String, default: '' },
    // Stamped once the tenant's own database has collections and indexes built.
    db_provisioned_at: { type: Date },
    plan: { type: String, enum: ['starter', 'professional', 'enterprise'], default: 'starter' },

    client_name: String,
    client_email: String,
    client_phone: String,
    admin_user_id: String,

    branding: {
      app_name: String,
      tagline: String,
      logo_url: String,
      politician_photo_url: String,
      favicon_url: String,
      primary_color: { type: String, default: '#FF6B00' },
      secondary_color: String,
      accent_color: String,
      dark_mode_default: { type: Boolean, default: false }
    },

    political_config: {
      politician_name: String,
      politician_aliases: [String],
      party_name: String,
      party_logo_url: String,
      party_aliases: [String],
      constituency: String,
      state: String,
      monitoring_languages: [String],
      default_keywords: [String],
      location_keywords: [String],
      ai_context: String,
      focus_topics: [String],
      biography: String,
      position_title: String
    },

    police_config: {
      department_name: String,
      department_aliases: [String],
      state: String,
      districts: [String],
      commandant_name: String,
      ai_context: String,
      jurisdiction_type: String
    },

    // State‑party tenant identity (type: 'state'). The party monitored across ONE state;
    // per‑candidate constituency/geo lives on the Candidate model, not here.
    state_config: {
      party_name: String,
      party_aliases: [String],
      party_logo_url: String,
      state: String,
      // Slug of the bundled state map (data/maps/states/<slug>.geojson) all candidates use.
      state_slug: String,
      monitoring_languages: [String],
      default_keywords: [String],
      ai_context: String,
      allies: [String],
      opposition: [String]
    },

    location_config: {
      region_type: { type: String, enum: ['state', 'district', 'constituency', 'custom'] },
      region_name: String,
      country: { type: String, default: 'India' },
      state_name: String,
      state_code: String,
      // Slug of the bundled state map (data/maps/states/<slug>.geojson) the tenant uses
      state_slug: String,
      // 'state' = whole-state (all ACs) | 'pc' = MP (Lok Sabha, multiple ACs) | 'ac' = MLA (single AC)
      constituency_level: { type: String, enum: ['state', 'pc', 'ac'] },
      selected_constituency: String,
      geojson_url: String,
      geojson_local_file: String,
      city_to_district_map: mongoose.Schema.Types.Mixed,
      districts: [String],
      constituencies: [String],
      assembly_segments: [{
        name: String,
        district: String,
        aliases: [String],
        // Villages/towns inside this AC (from SHRUG) — the tagging detection vocabulary
        villages: [String]
      }],
      generic_location_terms: [String],
      primary_locations: [String],
      secondary_locations: [String],
      landmarks: [{
        name: String,
        type: String,
        description: String,
        image_url: String
      }]
    },

    // Per-tenant letterhead/seed values for the takedown/complaint report
    // generator (GenerateReport). Every field is optional; the frontend falls
    // back to tenant state / generic placeholders when a value is not set, so a
    // new tenant never inherits another tenant's jurisdiction.
    report_config: {
      govt_name: String,          // e.g. "Government of <State>"
      department_name: String,    // e.g. "(POLICE DEPARTMENT)"
      office_name: String,        // e.g. "IT Cell, <City>"
      jurisdiction_city: String,  // e.g. "<City>"
      office_address: String,     // multi-line address block
      contact_mobile: String,
      contact_email: String,
      case_number_prefix: String  // e.g. "Cr.No 11/2026"
    },

    ai_config: {
      model: { type: String, default: 'gpt-4' },
      temperature: { type: Number, default: 0.7 },
      max_tokens: { type: Number, default: 2000 },
      system_prompt: String,
      // Free-text analyst instructions injected into the sentiment/relevance prompts
      sentiment_context: String,
      // Full per-tenant LLM prompt templates (configured in Super Admin). When set,
      // they REPLACE the built-in default prompts. Support {{PLACEHOLDERS}} that the
      // engine fills at runtime (see promptTemplateService). Empty = use default.
      classification_prompt: String,  // moderation category + grievance topic + sentiment
      sentiment_prompt: String,       // target-aware political sentiment (pro/anti)
      // The politician's political map, configured per tenant from Super Admin
      allies: [String],        // allied parties / leaders
      opposition: [String],    // rival parties / leaders
      analysis_focus_areas: [String],
      entity_recognition_context: String
    },

    feature_flags: {
      enable_location_tagging: { type: Boolean, default: true },
      enable_ai_analysis: { type: Boolean, default: true },
      enable_sentiment_analysis: { type: Boolean, default: true },
      enable_map_visualization: { type: Boolean, default: true },
      enable_grievance_workflow: { type: Boolean, default: true },
      enable_real_time_alerts: { type: Boolean, default: true },
      enable_report_generation: { type: Boolean, default: true },
      enable_media_transcription: { type: Boolean, default: true }
    },

    onboarding: {
      wizard_completed: { type: Boolean, default: false },
      branding_set: { type: Boolean, default: false },
      location_set: { type: Boolean, default: false },
      ai_set: { type: Boolean, default: false },
      first_login_done: { type: Boolean, default: false },
      tutorials_dismissed: [String],
      wizard_step: { type: Number, default: 0 },
      wizard_data: mongoose.Schema.Types.Mixed
    },

    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now },
    trial_ends_at: Date
  },
  { collection: 'tenants' }
);

tenantSchema.pre('save', function (next) {
  this.updated_at = Date.now();
  next();
});

// Tenant documents are read on every request through slim, cached lookups
// (services/tenantLookupService, services/tenantGeoService). Invalidating here
// rather than at each of the dozen-odd write sites means a status change or a
// geography edit can never be served stale because one call site forgot.
// Required lazily: those services require this model, so a top-level import
// would be circular.
const invalidateTenantCaches = (doc) => {
  if (!doc) return;
  try { require('../services/tenantLookupService').invalidateTenant(doc); } catch (_) { /* non-fatal */ }
  try { require('../services/tenantGeoService').invalidateTenantGeo(doc.id); } catch (_) { /* non-fatal */ }
};

tenantSchema.post('save', function (doc) { invalidateTenantCaches(doc); });
tenantSchema.post('findOneAndUpdate', function (doc) { invalidateTenantCaches(doc); });
tenantSchema.post('findOneAndDelete', function (doc) { invalidateTenantCaches(doc); });
// updateOne/updateMany yield a write result, not the document, so there is no
// id/slug to target — clear everything. These are rare (bulk admin edits).
tenantSchema.post(['updateOne', 'updateMany', 'deleteMany'], function () {
  try { require('../services/tenantLookupService').invalidateTenant(); } catch (_) { /* non-fatal */ }
  try { require('../services/tenantGeoService').invalidateTenantGeo(); } catch (_) { /* non-fatal */ }
});

// ── Product scoping ─────────────────────────────────────────────────────────
// The tenant registry is one collection shared by every Saga product and the
// Super Admin, so this collection holds police tenants too. This app serves both
// monitoring scopes of the merged Political Saga product — a single politician
// ('political') and a state party ('state') — and nothing here should ever see a
// police tenant: tenantMiddleware resolves a request by slug alone, so an
// unscoped lookup would happily resolve another product's tenant and serve its
// data through this app.
//
// Scoping the model rather than the ~25 call sites means a query added later is
// scoped by default instead of by remembering to. An explicit `type` in a query
// still wins, so a deliberate cross-product lookup remains possible.
const OWNED_TYPES = ['political', 'state'];

function scopeToOwnedTypes(next) {
  const query = this.getQuery();
  if (query.type === undefined) this.where({ type: { $in: OWNED_TYPES } });
  next();
}

// Query middleware only — document middleware ('save', document.deleteOne) acts
// on a record this app already loaded through a scoped query.
for (const op of ['find', 'findOne', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
  'countDocuments', 'distinct', 'updateOne', 'updateMany', 'replaceOne']) {
  tenantSchema.pre(op, scopeToOwnedTypes);
}
for (const op of ['deleteOne', 'deleteMany']) {
  tenantSchema.pre(op, { query: true, document: false }, scopeToOwnedTypes);
}

module.exports = mongoose.model('Tenant', tenantSchema);
module.exports.OWNED_TYPES = OWNED_TYPES;
