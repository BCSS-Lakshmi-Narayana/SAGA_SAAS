const Tenant = require('../models/Tenant');

const tenantMiddleware = async (req, res, next) => {
  try {
    const host = req.headers.host || '';
    let slug = null;

    if (host.includes('localhost') || host.includes('127.0.0.1')) {
      // Development: use X-Tenant-Slug header or DEFAULT_TENANT_SLUG env var
      slug = req.headers['x-tenant-slug'] || process.env.DEFAULT_TENANT_SLUG || 'default';
    } else {
      // Production: extract subdomain from host (e.g., "hydpolice.saga.in" -> "hydpolice")
      const parts = host.split('.');
      slug = parts[0];
    }

    if (!slug) {
      console.log('[tenantMiddleware] No tenant slug resolved from host:', host);
      return res.status(400).json({ error: 'Unable to resolve tenant' });
    }

    // Find tenant by slug
    const tenant = await Tenant.findOne({ slug });

    if (!tenant) {
      console.log('[tenantMiddleware] Tenant not found for slug:', slug);
      return res.status(403).json({ error: 'Tenant not found' });
    }

    // Set tenantId on request (use UUID id, not slug)
    req.tenantId = tenant.id;
    req.tenantSlug = tenant.slug;

    next();
  } catch (error) {
    console.error('[tenantMiddleware] Error:', error.message);
    res.status(500).json({ error: 'Tenant resolution failed' });
  }
};

module.exports = tenantMiddleware;
