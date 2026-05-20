const bluraSagaPipeline = require('./blura_saga/pipeline');
const punjabSagaPipeline = require('./punjab_saga/pipeline');
const apPolicePipeline = require('./ap_police/pipeline');

const DEFAULT_PIPELINE = {
  modules: {
    profile: true,
    event: true,
    grievance: true,
    telegram: true,
    media_backfill: true,
    tagged_posts: false
  },
  strategy: {
    grievance: 'default'
  }
};

const TENANT_PIPELINES = {
  blura_saga: bluraSagaPipeline,
  punjab_saga: punjabSagaPipeline,
  ap_police: apPolicePipeline
};

function getTenantPipeline(tenantName) {
  const key = String(tenantName || '').trim().toLowerCase();
  return TENANT_PIPELINES[key] || DEFAULT_PIPELINE;
}

function isModuleEnabled(tenantName, moduleName) {
  const pipeline = getTenantPipeline(tenantName);
  return pipeline.modules?.[moduleName] !== false;
}

function getStrategyName(tenantName, moduleName) {
  const pipeline = getTenantPipeline(tenantName);
  return pipeline.strategy?.[moduleName] || 'default';
}

module.exports = {
  DEFAULT_PIPELINE,
  getTenantPipeline,
  isModuleEnabled,
  getStrategyName
};
