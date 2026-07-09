const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    slug: { type: String, unique: true, required: true, index: true },
    type: { type: String, enum: ['political', 'police'], required: true },
    name: { type: String, required: true },
    status: { type: String, enum: ['trial', 'active', 'suspended', 'terminated'], default: 'trial' },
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
      party_name: String,
      party_logo_url: String,
      constituency: String,
      state: String,
      monitoring_languages: [String],
      default_keywords: [String],
      location_keywords: [String],
      ai_context: String
    },

    police_config: {
      department_name: String,
      department_aliases: [String],
      state: String,
      districts: [String],
      commandant_name: String,
      jurisdiction_type: String,
      ai_context: String
    },

    location_config: {
      region_type: { type: String, enum: ['state', 'district', 'constituency', 'custom'] },
      region_name: String,
      country: { type: String, default: 'India' },
      state_name: String,
      state_code: String,
      geojson_url: String,
      geojson_local_file: String,
      city_to_district_map: mongoose.Schema.Types.Mixed,
      districts: [String],
      constituencies: [String],
      assembly_segments: [{ name: String, district: String, aliases: [String] }],
      generic_location_terms: [String],
      primary_locations: [String],
      secondary_locations: [String]
    },

    ai_config: {
      model: { type: String, default: 'gpt-4' },
      temperature: { type: Number, default: 0.7 },
      max_tokens: { type: Number, default: 2000 },
      system_prompt: String,
      sentiment_context: String,
      analysis_focus_areas: [String],
      entity_recognition_context: String,
      // Per-tenant LLM classification prompt (configured in Super Admin → AI Prompts).
      // When set (non-empty), it REPLACES the built-in default prompt. Supports
      // {{CATEGORIES}}, {{CATEGORY_DEFINITIONS}}, {{CONTENT}} placeholders filled at
      // runtime (see promptTemplateService). Empty = use the built-in default.
      classification_prompt: String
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
      tutorials_dismissed: [String]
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

module.exports = mongoose.model('Tenant', tenantSchema);
