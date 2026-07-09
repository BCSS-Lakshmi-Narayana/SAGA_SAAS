const { getTenantPipeline } = require('../tenants/pipelines');

function getModulesForTenant(tenantName) {
  const pipeline = getTenantPipeline(tenantName);
  return Object.keys(pipeline.modules || {}).filter((name) => pipeline.modules[name] !== false);
}

module.exports = {
  getModulesForTenant
};
