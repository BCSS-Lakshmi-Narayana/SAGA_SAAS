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

/**
 * loadSeatScope — populates `req.scope`, the per-SEAT narrowing.
 *
 * WHY THIS EXISTS: `req.scope` was read in 10 places across
 * `voterProfileController` (4) and `leaderPopularityController` (6) and was
 * **assigned nowhere in the codebase**. Every one of those guards therefore
 * evaluated as "no scope attached", which both controllers treat as
 * unrestricted:
 *
 *   · `isInScope()` returns true on a falsy scope, so a constituency-scoped
 *     login could read ANY seat's booth data and voter roll.
 *   · `if (req.scope && !req.scope.canSeeAll)` is never entered, so leader
 *     popularity skipped its seat narrowing entirely and its cache key
 *     degraded to the empty string for every caller.
 *
 * Tenant isolation was never affected — `withTenant` is independent of this and
 * still fails closed. What was missing is the per-user layer ON TOP of it. The
 * live blast radius was nil only because both live tenants hold admins only,
 * who are unrestricted anyway; the first seat login provisioned by the Section E
 * screen would have read every seat in the tenant.
 *
 * The source of truth is `constituencyScopeFor`, the same resolver
 * `loadGeoScope` above and `userScopeService` already use — NOT a second
 * reimplementation of what 'assigned a seat' means.
 */
const loadSeatScope = async (req, res, next) => {
  try {
    const userScope = await constituencyScopeFor(req);
    req.scope = {
      // `unrestricted` already covers an admin, a superadmin, a user with
      // allow_all_constituencies, and a tenant with no geography configured —
      // the last because there is nothing to divide, so nothing to enforce.
      canSeeAll: userScope.unrestricted,
      constituencyKeys: userScope.keys || new Set(),
      constituencyNames: userScope.names || [],
    };
    next();
  } catch (err) {
    /**
     * FAILS CLOSED, unlike loadGeoScope's 500. A scope that cannot be resolved
     * must not become "see everything": these routes serve individual electors'
     * names, relations, house numbers and ages. Refusing is recoverable; a
     * silent widening is not.
     */
    console.error('[scopeMiddleware] Failed to resolve seat scope:', err.message);
    res.status(500).json({ success: false, message: 'Failed to resolve constituency scope' });
  }
};

module.exports = { loadGeoScope, loadSeatScope };
