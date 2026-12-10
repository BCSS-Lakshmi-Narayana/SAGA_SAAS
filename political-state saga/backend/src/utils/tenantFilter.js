// Fail-closed sentinel: when a request has no resolved tenant, scope queries to a
// tenant_id that can never exist so they return NOTHING (instead of every tenant's
// data). Protected routes always have req.tenantId (tenantValidationMiddleware 401s
// otherwise), so this only trips on a wiring bug — and it fails safe, not open.
const NO_TENANT = '__NO_TENANT__';

/**
 * Add tenant_id to a query filter
 * Usage: Alert.findOne(withTenant(req, { status: 'active' }))
 */
const withTenant = (req, filter = {}) => {
  if (!req || !req.tenantId) {
    console.warn('[withTenant] missing req.tenantId — failing closed (no data)');
    return { ...filter, tenant_id: NO_TENANT };
  }
  return {
    ...filter,
    tenant_id: req.tenantId
  };
};

/**
 * Add tenant_id to multiple query filters
 */
const withTenantMulti = (req, filters = []) => {
  const tid = req && req.tenantId ? req.tenantId : NO_TENANT;
  if (tid === NO_TENANT) console.warn('[withTenantMulti] missing req.tenantId — failing closed (no data)');
  return filters.map(filter => ({
    ...filter,
    tenant_id: tid
  }));
};

/**
 * Same contract as withTenant, but for work with no `req`.
 *
 * Schedulers and sweeps run inside a tenant context rather than a request, so they
 * have a tenant id from config/tenantContext.getTenantId() and no req to pass. They
 * must still fail CLOSED: a sweep that silently dropped its tenant filter would read
 * and — worse — write across every tenant.
 *
 * Usage: Grievance.find(withTenantId(getTenantId(), { analysis_status: 'pending' }))
 */
const withTenantId = (tenantId, filter = {}) => {
  if (!tenantId) {
    console.warn('[withTenantId] no tenant in scope — failing closed (no data)');
    return { ...filter, tenant_id: NO_TENANT };
  }
  return { ...filter, tenant_id: tenantId };
};

module.exports = { withTenant, withTenantMulti, withTenantId, NO_TENANT };
