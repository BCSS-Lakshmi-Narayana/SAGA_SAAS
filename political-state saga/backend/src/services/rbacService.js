const PagePermission = require('../models/PagePermission');
const { ALL_PAGES, PAGE_FEATURES, DASHBOARD_WIDGETS } = require('../config/rbacConfig');

const PAGE_PATHS = new Set(ALL_PAGES.map((page) => page.path));
const FEATURE_IDS_BY_PAGE = Object.fromEntries(
  Object.entries(PAGE_FEATURES).map(([path, features]) => [path, new Set(features.map((feature) => feature.id))])
);

const normalizePath = (value) => {
  if (!value || typeof value !== 'string') return '/';
  const path = value.replace(/\/+$/, '') || '/';
  return path.startsWith('/') ? path : `/${path}`;
};

const uniqueStrings = (value) => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((entry) => typeof entry === 'string'))];
};

const buildPermissionsFromAllowedPages = (allowedPages = []) => {
  const permissions = {};
  uniqueStrings(allowedPages).forEach((rawPath) => {
    const pagePath = normalizePath(rawPath);
    if (!PAGE_PATHS.has(pagePath)) return;
    const featureIds = PAGE_FEATURES[pagePath]?.map((feature) => feature.id) || [];
    permissions[pagePath] = { enabled: true, features: featureIds };
  });
  return permissions;
};

const buildDefaultPermissions = () => ({
  '/dashboard': { enabled: true, features: [] }
});

const buildAdminPermissions = () => {
  const permissions = {};
  ALL_PAGES.forEach((page) => {
    permissions[page.path] = {
      enabled: true,
      features: PAGE_FEATURES[page.path]?.map((feature) => feature.id) || []
    };
  });
  return permissions;
};

const normalizePermissionsForRead = (rawPermissions = {}, { fillMissingFeatures = false } = {}) => {
  const permissions = {};
  Object.entries(rawPermissions || {}).forEach(([rawPagePath, rawPermission]) => {
    const pagePath = normalizePath(rawPagePath);
    if (!PAGE_PATHS.has(pagePath)) return;

    const enabled = Boolean(rawPermission?.enabled);
    const featureSet = FEATURE_IDS_BY_PAGE[pagePath];
    let features = uniqueStrings(rawPermission?.features);

    if (featureSet && featureSet.size > 0) {
      features = features.filter((featureId) => featureSet.has(featureId));
      if (enabled && fillMissingFeatures && features.length === 0) {
        features = [...featureSet];
      }
    } else {
      features = [];
    }

    permissions[pagePath] = { enabled, features };
  });
  return permissions;
};

const enabledPagesFromPermissions = (permissions = {}) => (
  Object.entries(permissions)
    .filter(([, permission]) => permission?.enabled)
    .map(([pagePath]) => pagePath)
);

/**
 * Resolves the effective page permissions for one user — the same
 * admin/PagePermission-lookup/default-fallback branching that used to live
 * inline in rbacController.getMyPermissions. Pulled out here so it can also
 * be called from authController's login/getMe, letting the login response
 * carry allowed_pages/permissions directly instead of costing the frontend
 * a separate GET /api/rbac/my-permissions round trip.
 */
/** The display name of a user's role, so the UI never has to render the slug. */
const resolveRoleLabel = async (tenantId, slug) => {
  const roleService = require('./roleService');
  const role = await roleService.findRole(tenantId, slug);
  if (role?.name) return role.name;
  const seeded = roleService.SYSTEM_ROLES.find((r) => r.slug === slug);
  return seeded?.name || slug || '';
};

/**
 * The dashboard cards this user may see, resolved to a plain allow-list.
 *
 * Sent alongside the page permissions so the dashboard reads one array instead
 * of re-deriving the allow-all rule. A user with no assignment (and every user
 * who predates the feature) gets the whole catalogue, so turning the feature on
 * never blanks a dashboard that already worked.
 */
const resolveDashboardWidgets = (user) => {
  const all = DASHBOARD_WIDGETS.map((w) => w.id);
  if (!user || user.allow_all_widgets !== false) return all;
  const enabled = new Set(Array.isArray(user.enabled_widgets) ? user.enabled_widgets : []);
  return all.filter((id) => enabled.has(id));
};

const resolveUserPermissions = async (user) => {
  // Required lazily: roleService reads buildAdminPermissions from this module,
  // so a top-level import here would be circular.
  const roleService = require('./roleService');
  const tenantId = user.tenant_id;
  const dashboard_widgets = resolveDashboardWidgets(user);

  // Admin-based roles get every page, computed rather than stored, so a page
  // added later is never missing from the grant.
  if (await roleService.isAdminRole(tenantId, user.role)) {
    const permissions = buildAdminPermissions();
    return {
      allowed_pages: enabledPagesFromPermissions(permissions),
      permissions,
      // Administrators are unrestricted, and the user form hides the widget
      // picker for them accordingly — so a list left on the document by an
      // earlier role is ignored rather than leaving a promoted user with a
      // truncated dashboard and no control to restore it.
      dashboard_widgets: DASHBOARD_WIDGETS.map((w) => w.id),
      is_admin: true
    };
  }

  const permissionDoc = await PagePermission.findOne({ user_id: user.id });
  if (!permissionDoc) {
    // No per-user grant: fall back to the defaults defined on the user's role in
    // the Role Master, and only then to the bare default.
    const roleDefaults = await roleService.defaultPermissionsFor(tenantId, user.role);
    const permissions = roleDefaults
      ? normalizePermissionsForRead(roleDefaults, { fillMissingFeatures: true })
      : buildDefaultPermissions();
    const resolved = Object.keys(permissions).length > 0 ? permissions : buildDefaultPermissions();
    return {
      allowed_pages: enabledPagesFromPermissions(resolved),
      permissions: resolved,
      dashboard_widgets,
      has_custom_permissions: false,
      from_role_defaults: Boolean(roleDefaults)
    };
  }

  let permissions = permissionDoc.permissions
    ? normalizePermissionsForRead(permissionDoc.permissions, { fillMissingFeatures: true })
    : buildPermissionsFromAllowedPages(permissionDoc.allowed_pages || []);

  if (Object.keys(permissions).length === 0) {
    permissions = buildDefaultPermissions();
  }

  return {
    allowed_pages: enabledPagesFromPermissions(permissions),
    permissions,
    dashboard_widgets,
    has_custom_permissions: true
  };
};

module.exports = {
  PAGE_PATHS,
  FEATURE_IDS_BY_PAGE,
  normalizePath,
  uniqueStrings,
  buildPermissionsFromAllowedPages,
  buildDefaultPermissions,
  buildAdminPermissions,
  normalizePermissionsForRead,
  enabledPagesFromPermissions,
  resolveUserPermissions,
  resolveDashboardWidgets,
  resolveRoleLabel
};
