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
    // Store the hostname only — no scheme, no port, no path ("acme.saga.in", not
    // "https://acme.saga.in:8002"). Matching is case-insensitive and the port is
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
      position_title: String,

      /* ─── stance engine configuration (tracker D3) ─────────────────────────────────
       * These five scalars are everything the stance pipeline needs that is NOT a roster
       * row. The roster itself lives in the per-tenant PoliticalEntity collection — a
       * [String] list cannot express a person with aliases, handles, a role and a
       * priority, which is what the matrix scores against.
       *
       * ⚠ ALIGNMENT IS TENANT-SPECIFIC. BJP is the ally in one state and the opposition in
       * the next; INC is the client in Karnataka and the opposition in Chhattisgarh. These
       * must be re-derived for every tenant at onboarding. NEVER copy them from another
       * tenant — a wrong camp table inverts every verdict the tenant ever produces, and it
       * does so silently.
       */
      ally_party_codes: [String],          // e.g. ['INC','SKP'] — our camp
      opposition_party_codes: [String],    // e.g. ['BJP','JDS']

      /** Does the client hold office? Decides who an unnamed civic complaint blames. */
      client_in_power: { type: Boolean, default: true },

      /**
       * An independent's camp follows their ALLIANCE, not their party code. Tested against
       * the entity's `alliance` field: a match means ally. Stored as a string so it is
       * configuration, not code; compiled once per tenant by tenantEngineContext.
       */
      independent_ally_regex: { type: String, default: '' },

      /**
       * How praise/attacks on COALITION PARTNERS (ally camp, not the client's own party)
       * score. 'client' (default): the whole ally camp is the client. 'neutral': the
       * junior-partner rule from the JSP clone — only the client's own party, leaders and
       * departments can be helped or hurt; partners and unnamed civic complaints are neutral.
       */
      partner_stance: { type: String, enum: ['client', 'neutral'], default: 'client' },
      /** The client's own party code (e.g. 'JSP'). Empty = the primary target's party. */
      client_party_code: { type: String, default: '' },
      /**
       * Departments the client's ministers run. An unnamed complaint about one lands on
       * that minister (junior-partner rule). [{ minister, department, tokens: [..] }]
       */
      client_departments: { type: [mongoose.Schema.Types.Mixed], default: [] },
      /** State reading notes for the Stage 4 prompt (nicknames, taunts, media slant, idioms). */
      prompt_context: { type: String, default: '' },

      /** Aliases shorter than this are dropped from the index — they match everything. */
      alias_min_length: { type: Number, default: 3 },

      /** ASCII aliases up to this length need a word boundary ('inc' vs 'incident'). */
      short_alias_max_length: { type: Number, default: 4 },

      /**
       * Operator overrides for actor strings the roster does not carry — a district
       * functionary, a recurring commentator. { 'some person': 'opposition' }. Replaces the
       * clone's on-disk CSV, which could not be per-tenant.
       */
      actor_overrides: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },

      /**
       * When the roster was last confirmed accurate. Surfaced in Super Admin because a full
       * derived roster (tracker D10) is complete the day it loads and decays afterwards:
       * by-elections, defections, resignations. A stale alignment mislabels EVERY post about
       * that leader (risk R24).
       */
      roster_as_of: { type: Date, default: null },

      /** Per-tenant review floor; falls back to ANALYSIS_REVIEW_CONFIDENCE_FLOOR (0.6). */
      review_confidence_floor: { type: Number, default: null },

      /**
       * The state's name in its own script (ಕರ್ನಾಟಕ, తెలంగాణ, छत्तीसगढ़…).
       *
       * Needed because a post written in the local script names the state in that
       * script and nowhere in Latin, so a Latin-only test reads it as being about
       * nowhere — and the ingestion gate then drops a post that is squarely on
       * topic. Compiled into the engine's government-mention and state-signal
       * matchers.
       */
      state_name_native: { type: String, default: '' },

      /**
       * How people actually write this state in posts: abbreviations, common
       * misspellings, the demonym, the capital city, a nickname.
       *
       * This is TENANT DATA, not code. The single-client original carried a
       * hardcoded map of spellings per state, which is exactly the kind of thing
       * that cannot be cloned — a new tenant would silently get another state's
       * spellings, or none. Empty is a safe default: the gate then relies on the
       * roster and the configured geography instead of guessing.
       */
      state_aliases: { type: [String], default: () => [] },

      /* ─── signal / taxonomy layer (tracker T4.5) ───────────────────────────────────
       * The single-client original kept all of this in source files: a list of campaign
       * hashtags with the camp each one attacks, a list of regional policy themes with
       * Hindi patterns, and a news watchlist. None of it can be cloned. A second tenant
       * would inherit the first tenant's campaign slogans and read, for instance, an
       * attack on one state's ruling party as an attack on its own client — the verdict
       * inverted, from configuration nobody thought to look at.
       *
       * So the MECHANISM is code and the CONTENT is tenant data. Empty is always safe:
       * every signal here is advisory and adds information, so a tenant that configures
       * none simply gets the body text read on its own.
       */

      /**
       * Campaign hashtags that carry a DIRECTION, not just a name.
       *
       * These cannot be derived from a roster. `#ATMSarkara` names no leader, yet it is
       * a standing attack on a particular government; the direction lives in the slogan.
       * They can only be listed.
       *
       *   tag       the hashtag without '#', lower-case
       *   target    a roster entity key or party code the tag is aimed at
       *   direction 'attack' | 'support' — what the tag does TO that target
       */
      stance_hashtags: [{
        tag: { type: String, required: true },
        target: { type: String, required: true },
        direction: { type: String, enum: ['attack', 'support'], required: true },
        note: { type: String, default: '' }
      }],

      /**
       * Policy and event themes the topic classifier does not separate out.
       *
       * The classifier files posts under broad topics ("Agriculture"). Reviewers ask what
       * the conversation was actually about — paddy procurement, a pay campaign, a
       * specific scheme. A post may match more than one theme.
       *
       *   pattern  a regular expression, stored as a STRING so it is configuration
       *            rather than code. Compiled per tenant, with a length and complexity
       *            guard: a pattern from the database runs against every post, so a
       *            catastrophic one would stall ingestion.
       *   issue    the grievance a reader recognises, for grouping in reports
       *   owner    the department that would answer it
       */
      agenda_themes: [{
        key: { type: String, required: true },
        label: { type: String, required: true },
        pattern: { type: String, required: true },
        flags: { type: String, default: 'i' },
        issue: { type: String, default: '' },
        owner: { type: String, default: '' }
      }],

      /**
       * Outlets worth treating as watched coverage — domains or source names.
       * Matched against an article's source, never against post text.
       */
      news_watchlist: [{ type: String }],

      /**
       * Political-impact score weights and buckets (tracker T4.4).
       *
       * DELIBERATELY SEPARATE from the risk thresholds in utils/riskThresholds. Risk
       * answers "is this content a threat"; impact answers "which constituency is under
       * the most political pressure". They are different scales with different meanings,
       * and folding one into the other would make a noisy-but-harmless constituency look
       * like a safety problem. Null here means use the deployment defaults.
       */
      impact_config: {
        weight_volume: { type: Number, default: null },
        weight_sentiment: { type: Number, default: null },
        weight_engagement: { type: Number, default: null },
        weight_virality: { type: Number, default: null },
        level_critical: { type: Number, default: null },
        level_high: { type: Number, default: null },
        level_medium: { type: Number, default: null }
      }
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
      /**
       * The constituency master. ONE PLACE, not a parallel collection: the
       * Karnataka clone keeps a separate `ConstituencyMaster` document per AC,
       * which would make this a second source of truth for the same segment
       * names that `/api/map-reference` and the location classifier already read
       * from here — and its MLA/MP columns would be a THIRD copy of the roster
       * that lives in `politicalentities`. So the extra tiers were added here.
       *
       * `name`, `district`, `aliases` and `villages` are generated at onboarding
       * from the bundled state map (see services/mapReferenceService). `mandals`
       * and `keywords` are not in that map and are operator-supplied.
       */
      assembly_segments: [{
        name: String,
        district: String,
        aliases: [String],
        // Villages/towns inside this AC (from SHRUG) — the tagging detection vocabulary
        villages: [String],
        // Parent Lok Sabha (parliamentary) constituency, from the map's PC_NAME.
        // Stored on the SEGMENT, never on each located row: a PC is derived from
        // its AC at read time, so a boundary redraw is one config edit rather
        // than a backfill across every grievance, alert and article.
        lok_sabha: String,
        // Mandals/taluks inside this AC. A tier between village and AC: a post
        // naming a mandal places more precisely than one naming only the AC, and
        // the map data carries no mandal layer, so these are entered by hand.
        mandals: [{
          name: String,
          aliases: [String]
        }],
        // Free-form tokens that imply this AC without being a place name in it —
        // 'TTD' and 'Tirumala' for Tirupati, a famous local institution, a river.
        // Matched LAST and at lower confidence than any real place name, because
        // the list is unbounded and operator-written.
        keywords: [String]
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
      /**
       * Step 4 of onboarding: the political roster. Set ONLY by the validation gate in
       * services/stance/rosterValidator.js — never by hand and never by the wizard's
       * "next" button. A tenant whose roster has not passed the gate must not be analysed,
       * because an incomplete camp table does not fail loudly: it quietly labels every post
       * `neutral` or, worse, inverts them.
       */
      roster_set: { type: Boolean, default: false },
      roster_validated_at: { type: Date, default: null },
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
