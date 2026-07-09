function defaultTransform(raw, context) {
  return {
    module: 'grievance',
    platform: context.platform,
    source_identifier: context.handle,
    raw_data: raw
  };
}

function punjabTransform(raw, context) {
  return {
    module: 'grievance',
    platform: context.platform,
    source_identifier: context.handle || context.keyword,
    raw_data: {
      ...raw,
      _engine_meta: {
        tenant_strategy: 'punjab_saga',
        grievance_mode: context.mode || 'handle',
        grievance_keyword: context.keyword || null,
        enrichment_flags: ['user_profile', 'location', 'post_history']
      }
    }
  };
}

function apPoliceTransform(raw, context) {
  return {
    module: 'grievance',
    platform: context.platform,
    source_identifier: context.handle,
    raw_data: {
      ...raw,
      _engine_meta: {
        tenant_strategy: 'ap_police',
        alert_linkage_required: true,
        tagged_post_scan: true
      }
    }
  };
}

const STRATEGIES = {
  default: { transform: defaultTransform },
  blura_saga: { transform: defaultTransform },
  punjab_saga: { transform: punjabTransform },
  ap_police: { transform: apPoliceTransform }
};

function getGrievanceStrategy(name) {
  return STRATEGIES[String(name || 'default').toLowerCase()] || STRATEGIES.default;
}

module.exports = {
  getGrievanceStrategy
};
