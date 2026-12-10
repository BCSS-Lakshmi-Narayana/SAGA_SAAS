const { hasPermission, getRoutePermission, hasRole } = require('../config/rbac');

/**
 * RBAC Middleware - Enforces role-based access control
 */
const rbacMiddleware = (req, res, next) => {
  // Skip for public routes
  if (!req.user) {
    return next();
  }

  // Get the required permission for this route
  const requiredPermission = getRoutePermission(req.method, req.path);

  // If no permission is required, allow access
  if (!requiredPermission) {
    return next();
  }

  // Check if user has the permission
  const userRole = req.user.role;
  const authorized = hasPermission(userRole, requiredPermission);

  if (!authorized) {
    console.log(`[RBAC] Access denied for ${req.user.email} (${userRole}) to ${req.method} ${req.path}`);
    return res.status(403).json({
      message: 'Insufficient permissions',
      required_permission: requiredPermission,
      user_role: userRole
    });
  }

  console.log(`[RBAC] Access granted for ${req.user.email} (${userRole}) to ${req.method} ${req.path}`);
  next();
};

/**
 * Middleware factory: Authorize specific roles
 */
const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const hasAllowedRole = allowedRoles.some(role => {
      return req.user.role === role || hasRole(req.user.role, role);
    });

    if (!hasAllowedRole) {
      console.log(`[RBAC] Role authorization denied for ${req.user.email} (${req.user.role})`);
      return res.status(403).json({
        message: 'Insufficient role',
        required_roles: allowedRoles,
        user_role: req.user.role
      });
    }

    console.log(`[RBAC] Role authorization granted for ${req.user.email} (${req.user.role})`);
    next();
  };
};

/**
 * Middleware factory: Require specific permission
 */
const requirePermission = (permission) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const authorized = hasPermission(req.user.role, permission);

    if (!authorized) {
      console.log(`[RBAC] Permission denied: ${permission} for ${req.user.email} (${req.user.role})`);
      return res.status(403).json({
        message: 'Insufficient permissions',
        required_permission: permission,
        user_role: req.user.role
      });
    }

    console.log(`[RBAC] Permission granted: ${permission} for ${req.user.email} (${req.user.role})`);
    next();
  };
};

/* ══════════════════════════════════════════════════════════════════════════════════════
   PAGE / FEATURE RBAC
   ──────────────────────────────────────────────────────────────────────────────────────
   These were allow-all stubs — `(req, res, next) => next()` and `return true` — for the
   whole life of the project, while reading like real guards. Every page and feature grant
   configured in Access Management was enforced on the FRONTEND only: the sidebar hid the
   link, and the API served anyone who asked directly.

   They are now real. Three rules make that safe to turn on, and each one exists because
   the naive version breaks the product:

   ── RULE A · A PAGE THAT IS NOT IN ALL_PAGES CANNOT BE REQUIRED ──────────────────────
   `ALL_PAGES` was pruned at some point ("Non-nav routes (monitors, campaign-suggestions,
   unified-reports, announcements, standalone sources, person-of-interest) were removed")
   but the route guards still name those pages. A page absent from `ALL_PAGES` can never be
   granted to anyone — admin permissions are COMPUTED from `ALL_PAGES`
   (rbacService.buildAdminPermissions), so not even a tenant admin can hold it. Requiring
   it would therefore deny everybody, which is a worse bug than the one being fixed.
   So unregistered pages are dropped from the check, and a guard left with no registered
   page degrades to "authenticated only" and warns once, loudly, naming itself. 7 of the 23
   page lists in routes/ are in that state today.

   ── RULE B · A FEATURE THAT IS NOT IN PAGE_FEATURES CANNOT BE REQUIRED ───────────────
   Same argument one level down. `hasFeatureAccess(req, '/grievances', 'reports')` names a
   feature that is not in `PAGE_FEATURES['/grievances']`, so no user and no admin holds it.
   Requiring it would 403 every caller of the criticism, query, suggestion and
   grievance-workflow report routes — verified by simulation against admin permissions
   before this was written. An unregistered feature falls back to page-level access.

   ── RULE C · FAIL CLOSED, EXCEPT WHERE THAT WOULD LOCK OUT AN ADMIN ──────────────────
   A permission-resolution failure denies. Admins never touch the DB in
   resolveUserPermissions (their branch returns synchronously), so a DB hiccup cannot lock
   a tenant admin out.

   `RBAC_PAGE_ENFORCE=false` is an emergency rollback: it restores the old allow-all
   behaviour without a redeploy. It defaults to ENFORCING — a security control that
   defaults to off is not a control.
   ══════════════════════════════════════════════════════════════════════════════════════ */

const { ALL_PAGES, PAGE_FEATURES } = require('../config/rbacConfig');

/** Off only when explicitly set to 'false'. Anything else — unset included — enforces. */
const ENFORCING = String(process.env.RBAC_PAGE_ENFORCE ?? 'true').toLowerCase() !== 'false';

const REGISTERED_PAGES = new Set(ALL_PAGES.map((p) => p.path));
const registeredFeatures = (pagePath) => new Set((PAGE_FEATURES[pagePath] || []).map((f) => f.id));

/** Warn once per guard, not once per request — this must not become a log flood. */
const warned = new Set();
const warnOnce = (key, message) => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[RBAC] ${message}`);
};

/**
 * Resolve the caller's page/feature grants onto `req.rbac` once per request.
 *
 * `req.rbac.permissions` is the shape the route resolvers already read (see
 * alertRoutes.resolveAlertStatusFromQuery), which is what this was always meant to fill.
 *
 * Mounted explicitly on ~10 routers. The guards below also call it themselves when it has
 * not run, so a route that forgot to mount it is still enforced rather than silently open.
 */
const loadUserPermissions = async (req, res, next) => {
  try {
    await ensurePermissions(req);
    return next();
  } catch (err) {
    console.error(`[RBAC] Permission load failed for ${req.user?.email}: ${err.message}`);
    return res.status(500).json({ message: 'Permission check failed' });
  }
};

/**
 * Populate req.rbac if it is not already there. Throws on failure so every caller can
 * decide how to deny; nothing here ever grants on error.
 */
const ensurePermissions = async (req) => {
  if (req.rbac && req.rbac.permissions) return req.rbac;

  const isSuperAdmin = req.user?.role === 'superadmin';
  if (!req.user) {
    req.rbac = { isSuperAdmin: false, permissions: {}, is_admin: false };
    return req.rbac;
  }
  // Required lazily: rbacService pulls in models, and this middleware is imported by
  // routes that load before the DB connection exists.
  const { resolveUserPermissions } = require('../services/rbacService');
  const resolved = await resolveUserPermissions(req.user);
  req.rbac = {
    isSuperAdmin,
    permissions: resolved.permissions || {},
    is_admin: Boolean(resolved.is_admin),
    allowed_pages: resolved.allowed_pages || [],
  };
  return req.rbac;
};

/**
 * Does the caller hold this page?
 *
 * Synchronous, because it is called from inside route guards that already ran
 * loadUserPermissions. If permissions were never loaded it returns false — fail closed —
 * rather than guessing.
 *
 * RULE A: an unregistered page is not a grantable thing, so it reports false here and the
 * `require*` wrappers drop it from their list instead of denying on it.
 */
const hasPageAccess = (req, pagePath) => {
  if (!ENFORCING) return true;
  if (req.rbac?.isSuperAdmin || req.rbac?.is_admin) return true;
  const perm = req.rbac?.permissions?.[pagePath];
  return Boolean(perm && perm.enabled);
};

/**
 * Does the caller hold this feature on this page?
 *
 * RULE B: a feature absent from PAGE_FEATURES[page] cannot be granted to anyone, so
 * requiring it would deny everyone. Those fall back to page-level access.
 */
const hasFeatureAccess = (req, pagePath, featureId) => {
  if (!ENFORCING) return true;
  if (req.rbac?.isSuperAdmin || req.rbac?.is_admin) return true;
  if (!hasPageAccess(req, pagePath)) return false;

  if (!registeredFeatures(pagePath).has(featureId)) {
    warnOnce(`feat:${pagePath}:${featureId}`,
      `'${featureId}' is not a registered feature of ${pagePath} — nobody can hold it, so `
      + 'page-level access is being accepted instead. Register it in PAGE_FEATURES or stop requiring it.');
    return true;
  }
  const features = req.rbac?.permissions?.[pagePath]?.features;
  return Array.isArray(features) && features.includes(featureId);
};

const denyPageAccess = (res, requiredPages = []) => {
  return res.status(403).json({
    code: 'RBAC_PAGE_DENIED',
    message: 'You do not have access to this module',
    required_pages: requiredPages
  });
};

const denyFeatureAccess = (res, pagePath, featureId) => {
  return res.status(403).json({
    code: 'RBAC_FEATURE_DENIED',
    message: 'You do not have access to this feature',
    page: pagePath,
    feature: featureId
  });
};

/**
 * Require PAGE access to at least one of `allowedPages`.
 *
 * RULE A in action: pages absent from ALL_PAGES are dropped, because requiring one denies
 * everybody. If that leaves nothing to check, the guard lets authenticated callers through
 * and says so once — the same behaviour as before this change, but now visible instead of
 * silent. Fix those by registering the page or by pointing the guard at a real one.
 */
const requireAnyPageAccess = (allowedPages) => {
  const requested = Array.isArray(allowedPages) ? allowedPages : [allowedPages].filter(Boolean);
  const pages = requested.filter((p) => REGISTERED_PAGES.has(p));
  const label = requested.join('|') || '(none)';

  return async (req, res, next) => {
    if (!ENFORCING) return next();
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });

    if (!pages.length) {
      warnOnce(`pages:${label}`,
        `route guard [${label}] names no page that exists in ALL_PAGES, so it cannot be `
        + 'enforced and is passing authenticated callers through. Register the page(s) or update the guard.');
      return next();
    }
    try {
      await ensurePermissions(req);
    } catch (err) {
      console.error(`[RBAC] page check [${label}] failed for ${req.user?.email}: ${err.message}`);
      return res.status(500).json({ message: 'Permission check failed' });
    }
    if (pages.some((p) => hasPageAccess(req, p))) return next();
    return denyPageAccess(res, requested);
  };
};

/**
 * Require the feature that `featureResolver` reads off the request, on `page`.
 *
 * The stub's signature was `(feature)`, which never matched a single caller — every call
 * site passes `(page, resolver, opts)`. The real contract, from those call sites:
 *
 * @param {string}   page              e.g. '/alerts'
 * @param {Function} featureResolver   (req) => featureId | null
 * @param {object}   [opts]
 * @param {object}   [opts.aliases]    map a request value onto a registered feature id
 *                                     (e.g. GRIEVANCE_FEATURE_ALIASES: escalated → pending)
 * @param {boolean}  [opts.allowWhenMissing]  when the resolver yields nothing, allow on
 *                                     page access alone. Used on write routes where the
 *                                     body need not name a category.
 */
const requireFeatureAccess = (page, featureResolver, opts = {}) => {
  const { aliases = {}, allowWhenMissing = false } = opts;

  return async (req, res, next) => {
    if (!ENFORCING) return next();
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });

    try {
      await ensurePermissions(req);
    } catch (err) {
      console.error(`[RBAC] feature check on ${page} failed for ${req.user?.email}: ${err.message}`);
      return res.status(500).json({ message: 'Permission check failed' });
    }

    // RULE A: the page itself may not be registered (e.g. '/monitors'); then there is
    // nothing to enforce and denying would take the route away from everyone.
    if (!REGISTERED_PAGES.has(page)) {
      warnOnce(`featpage:${page}`,
        `feature guard on ${page} cannot be enforced — that page is not in ALL_PAGES.`);
      return next();
    }
    if (!hasPageAccess(req, page)) return denyPageAccess(res, [page]);

    const raw = typeof featureResolver === 'function' ? featureResolver(req) : featureResolver;
    const resolved = raw && aliases[raw] ? aliases[raw] : raw;

    if (!resolved) {
      if (allowWhenMissing) return next();
      return denyFeatureAccess(res, page, null);
    }
    if (hasFeatureAccess(req, page, resolved)) return next();
    return denyFeatureAccess(res, page, resolved);
  };
};

/**
 * Require the platform named on the request as a feature of `page`.
 *
 * Every live call site targets '/monitors', which is not in ALL_PAGES — so by RULE A this
 * is currently a no-op that warns. Kept faithful anyway, so registering '/monitors' later
 * turns it on without another code change.
 */
const requirePlatformFeatureAccess = (page, platformExtractor) => {
  return async (req, res, next) => {
    if (!ENFORCING) return next();
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });

    if (!REGISTERED_PAGES.has(page)) {
      warnOnce(`platpage:${page}`,
        `platform guard on ${page} cannot be enforced — that page is not in ALL_PAGES.`);
      return next();
    }
    try {
      await ensurePermissions(req);
    } catch (err) {
      console.error(`[RBAC] platform check on ${page} failed for ${req.user?.email}: ${err.message}`);
      return res.status(500).json({ message: 'Permission check failed' });
    }
    if (!hasPageAccess(req, page)) return denyPageAccess(res, [page]);

    const platform = typeof platformExtractor === 'function' ? platformExtractor(req) : platformExtractor;
    // No platform named = the unfiltered view; page access governs it.
    if (!platform) return next();
    if (hasFeatureAccess(req, page, platform)) return next();
    return denyFeatureAccess(res, page, platform);
  };
};

module.exports = {
  rbacMiddleware,
  authorize,
  requirePermission,
  loadUserPermissions,
  hasPageAccess,
  hasFeatureAccess,
  denyPageAccess,
  denyFeatureAccess,
  requireAnyPageAccess,
  requirePlatformFeatureAccess,
  requireFeatureAccess
};
