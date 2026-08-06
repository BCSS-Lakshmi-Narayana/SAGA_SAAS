const PagePermission = require('../models/PagePermission');
const { ALL_PAGES, PAGE_FEATURES } = require('../config/rbacConfig');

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
const resolveUserPermissions = async (user) => {
  if (user.role === 'admin') {
    const permissions = buildAdminPermissions();
    return {
      allowed_pages: enabledPagesFromPermissions(permissions),
      permissions,
      is_admin: true
    };
  }

  const permissionDoc = await PagePermission.findOne({ user_id: user.id });
  if (!permissionDoc) {
    const defaultPermissions = buildDefaultPermissions();
    return {
      allowed_pages: enabledPagesFromPermissions(defaultPermissions),
      permissions: defaultPermissions,
      has_custom_permissions: false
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
  resolveUserPermissions
};
