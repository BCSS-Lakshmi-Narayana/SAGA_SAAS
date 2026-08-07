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
 *
 * On top of that tenant scope sits a per-USER one: an admin can assign a user a
 * subset of the tenant's assembly constituencies in Access Management, and the
 * districts those seats sit in are all that user's Geographic Intelligence
 * screens will offer. Because every endpoint in that module already honours
 * req.geoScope — filtering leaderboards, refusing out-of-scope district detail —
 * narrowing it here is what makes the assignment real, with no per-endpoint
 * change. Superadmins and unassigned users are unaffected.
 */

const { resolveTenantGeo } = require('../services/tenantGeoService');
const { constituencyScopeFor } = require('../services/userScopeService');

const loadGeoScope = async (req, res, next) => {
  try {
    const geo = await resolveTenantGeo(req.tenantId);
    const userScope = await constituencyScopeFor(req);
    req.tenantGeo = geo;

    const districts = userScope.unrestricted ? geo.districts : userScope.districts;
    const constituencies = userScope.unrestricted
      ? geo.constituencies
      : geo.constituencies.filter((c) => userScope.keys.has(c.key));

    req.geoScope = {
      // A restricted user is never "see all", even when their seats happen to
      // span every district the tenant has — the AC list still narrows.
      canSeeAll: userScope.unrestricted && geo.districts.length === 0,
      level: geo.constituencyLevel || 'state',
      districtKeys: new Set(districts.map((d) => d.key)),
      districts,
      constituencies,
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
