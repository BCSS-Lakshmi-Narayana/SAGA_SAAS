const Tenant = require('../models/Tenant');

const getTenantConfig = async (req, res) => {
  try {
    console.log('[getTenantConfig] req.tenantId:', req.tenantId);
    console.log('[getTenantConfig] req.user:', req.user ? `${req.user.email} (tenant_id: ${req.user.tenant_id})` : 'null');

    if (!req.tenantId) {
      console.log('[getTenantConfig] ERROR: No tenant ID found');
      return res.status(400).json({ message: 'No tenant ID found' });
    }

    const tenant = await Tenant.findOne({ id: req.tenantId });
    console.log('[getTenantConfig] Found tenant:', tenant ? `${tenant.slug} (app_name: ${tenant.branding?.app_name})` : 'null');

    if (!tenant) {
      console.log('[getTenantConfig] ERROR: Tenant not found with id:', req.tenantId);
      return res.status(404).json({ message: 'Tenant not found' });
    }

    res.json({
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name || 'Your App',
      type: tenant.type,
      branding: tenant.branding || {},
      political_config: tenant.political_config || {},
      police_config: tenant.police_config || {},
      state_config: tenant.state_config || {},
      location_config: tenant.location_config || {},
      report_config: tenant.report_config || {},
      feature_flags: tenant.feature_flags || {}
    });
  } catch (error) {
    console.error('[getTenantConfig] ERROR:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// NOTE: Tenant-facing branding customization was removed — branding is now
// configured centrally from the Super Admin. getTenantConfig remains so the app
// can still DISPLAY the configured branding (logo, app name, colors, etc.).

module.exports = { getTenantConfig };
