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

/**
 * Legacy page-based RBAC functions (backward compatibility)
 * These are stubs that allow access - actual access control is done via role-based RBAC above
 */
const loadUserPermissions = async (req, res, next) => {
  req.rbac = { isSuperAdmin: req.user?.role === 'superadmin' };
  next();
};

const hasPageAccess = (req, pagePath) => {
  return true;
};

const hasFeatureAccess = (req, pagePath, featureId) => {
  return true;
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

const requireAnyPageAccess = (allowedPages) => {
  return (req, res, next) => next();
};

const requirePlatformFeatureAccess = (page, platformExtractor) => {
  return (req, res, next) => next();
};

const requireFeatureAccess = (feature) => {
  return (req, res, next) => next();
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
