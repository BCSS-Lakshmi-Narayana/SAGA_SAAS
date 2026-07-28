/**
 * scopeMiddleware — Geographic Intelligence
 * ─────────────────────────────────────────────────────────────────────
 * This app isolates data by tenant_id (see utils/tenantFilter.withTenant),
 * not by per-role row-level access. What varies between tenants is the
 * geography each one monitors, so the geo scope is derived from the
 * tenant's own location_config (see services/tenantGeoService):
 *   • 'political' tenant — its single seat's districts/ACs.
 *   • 'state' tenant — the whole state's districts/ACs.
 * A tenant with no configured districts falls back to canSeeAll, so
 * whatever geography its data happens to contain is shown unfiltered.
 */

const { resolveTenantGeo } = require('../services/tenantGeoService');

const loadGeoScope = async (req, res, next) => {
  try {
    const geo = await resolveTenantGeo(req.tenantId);
    req.tenantGeo = geo;
    req.geoScope = {
      canSeeAll: geo.districts.length === 0,
      level: geo.constituencyLevel || 'state',
      districtKeys: new Set(geo.districts.map((d) => d.key)),
      districts: geo.districts,
      constituencies: geo.constituencies,
      stateName: geo.stateName,
      stateSlug: geo.stateSlug,
      selectedConstituency: geo.selectedConstituency,
    };
    next();
  } catch (err) {
    console.error('[scopeMiddleware] Failed to resolve tenant geography:', err.message);
    res.status(500).json({ success: false, message: 'Failed to resolve geographic scope' });
  }
};

module.exports = { loadGeoScope };
