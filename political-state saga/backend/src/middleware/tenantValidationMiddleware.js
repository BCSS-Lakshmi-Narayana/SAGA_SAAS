const { findActiveTenantById } = require('../services/tenantLookupService');

const tenantValidationMiddleware = async (req, res, next) => {
  try {
    const tenantId = req.tenantId;

    if (!tenantId) {
      console.log('[tenantValidation] No tenant ID provided');
      return res.status(401).json({ error: 'No tenant ID in request' });
    }

    // Slim + cached — this is the second per-request tenant read in the chain
    // and, like the first, only needs identity + status. Pulling the full
    // document here cost ~6s per request on its own.
    const tenant = await findActiveTenantById(tenantId);

    if (!tenant) {
      console.log('[tenantValidation] Tenant not found or inactive:', tenantId);
      return res.status(403).json({ error: 'Tenant not found or inactive' });
    }

    req.tenant = tenant;
    next();
  } catch (error) {
    console.error('[tenantValidation] Error:', error.message);
    return res.status(500).json({ error: 'Tenant validation failed' });
  }
};

module.exports = tenantValidationMiddleware;
