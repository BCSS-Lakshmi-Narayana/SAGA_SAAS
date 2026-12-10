/**
 * featureAccessMiddleware — route-level defense-in-depth for per-user feature grants.
 *
 * Background: this app enforces coarse ROLE access on the backend (see
 * rbacMiddleware / config/rbac), but the fine-grained per-feature grants shown in
 * Access Management (e.g. "unrest_predictor_tab_access") have historically been
 * enforced only on the FRONTEND (RbacContext.hasFeatureAccess) — the backend
 * feature helpers in rbacMiddleware.js are deliberate allow-all stubs shared by
 * many routes, so they must NOT be changed.
 *
 * This middleware adds an OPT-IN, self-contained server-side check for a single
 * (page, feature) pair, so a route can refuse a caller who bypasses the UI. It
 * reuses `resolveUserPermissions` — the exact same source of truth the frontend
 * reads via GET /api/rbac/my-permissions — and replicates RbacContext's
 * `hasFeatureAccess` rule verbatim, so the API can never be more permissive than
 * the visible tab (and never stricter):
 *
 *   • role === 'admin'  → resolveUserPermissions grants every page+feature ⇒ allowed
 *   • granted user      → permissions[page].enabled && features.includes(featureId)
 *   • everyone else     → 403 RBAC_FEATURE_DENIED
 *
 * Fail-closed: any error while resolving permissions denies access. Admins never
 * touch the DB in resolveUserPermissions (their branch returns synchronously), so
 * this check can never lock a tenant admin out of the feature during a DB hiccup.
 *
 * Scope: apply it ONLY on the routes that opt in. It imports nothing that other
 * routes depend on and mutates no shared state, so it cannot affect any other
 * feature.
 */

const { resolveUserPermissions, normalizePath } = require('../services/rbacService');

/**
 * Build a middleware that requires the caller to hold `featureId` on `pagePath`.
 * @param {string} pagePath  e.g. '/settings'
 * @param {string} featureId e.g. 'unrest_predictor_tab_access'
 */
const requirePageFeature = (pagePath, featureId) => {
  const page = normalizePath(pagePath);
  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    try {
      const { permissions } = await resolveUserPermissions(req.user);
      const pagePerm = permissions && permissions[page];
      const granted = Boolean(
        pagePerm &&
        pagePerm.enabled &&
        Array.isArray(pagePerm.features) &&
        pagePerm.features.includes(featureId)
      );

      if (!granted) {
        return res.status(403).json({
          code: 'RBAC_FEATURE_DENIED',
          message: 'You do not have access to this feature',
          page,
          feature: featureId
        });
      }
      return next();
    } catch (err) {
      // Fail closed — a permission-resolution failure must never grant access.
      console.error(`[FeatureAccess] ${page}:${featureId} check failed for ${req.user?.email}: ${err.message}`);
      return res.status(500).json({ message: 'Permission check failed' });
    }
  };
};

/*
 * NOTE: a `requireAnyPage` used to live here, added when `rbacMiddleware`'s page guards
 * were still allow-all stubs and could not be touched safely. Those are now implemented,
 * so this duplicate was removed rather than left to drift — page-level checks belong to
 * `rbacMiddleware.requireAnyPageAccess`. This file keeps only the per-FEATURE grant check.
 */

module.exports = { requirePageFeature };
