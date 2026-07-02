/**
 * RBAC Configuration - Role-Based Access Control
 *
 * SUPERADMIN = Platform owner (main dashboard, manage all tenants)
 * TENANT_ADMIN = Default admin created during tenant onboarding (full access to their tenant, can create users)
 * LEVEL-1, LEVEL-2 = Users created by tenant_admin (page-level permissions via Access Management)
 * VIEWER, DIAL100 = Read-only roles
 */

const ROLES = {
  SUPERADMIN: 'superadmin',
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  LEVEL_2: 'level-2',
  LEVEL_1: 'level-1',
  VIEWER: 'viewer',
  DIAL100: 'dial100'
};

/**
 * Role Hierarchy (higher levels have more permissions)
 * superadmin/super_admin > admin > level-2 > level-1 > viewer/dial100
 */
const ROLE_HIERARCHY = {
  [ROLES.SUPERADMIN]: 6,
  [ROLES.SUPER_ADMIN]: 6,
  [ROLES.ADMIN]: 5,
  [ROLES.LEVEL_2]: 3,
  [ROLES.LEVEL_1]: 2,
  [ROLES.VIEWER]: 1,
  [ROLES.DIAL100]: 1
};

/**
 * Permission definitions for each role
 */
const PERMISSIONS = {
  [ROLES.SUPERADMIN]: [
    // System management
    'manage:tenants',
    'manage:users',
    'manage:roles',
    'view:audit-logs',

    // All tenant features
    'manage:keywords',
    'manage:sources',
    'manage:alerts',
    'view:content',
    'manage:content',
    'manage:settings',
    'manage:reports',
    'manage:grievances',
    'manage:events',
    'manage:templates',
    'export:data'
  ],

  [ROLES.SUPER_ADMIN]: [
    // Same as superadmin
    'manage:tenants',
    'manage:users',
    'manage:roles',
    'view:audit-logs',
    'manage:keywords',
    'manage:sources',
    'manage:alerts',
    'view:content',
    'manage:content',
    'manage:settings',
    'manage:reports',
    'manage:grievances',
    'manage:events',
    'manage:templates',
    'export:data'
  ],

  [ROLES.ADMIN]: [
    // Full access - admin can do everything in their tenant
    'manage:users',
    'view:users',
    'manage:keywords',
    'view:keywords',
    'manage:sources',
    'view:sources',
    'manage:alerts',
    'view:alerts',
    'view:content',
    'manage:content',
    'manage:settings',
    'view:settings',
    'manage:reports',
    'view:reports',
    'manage:grievances',
    'view:grievances',
    'manage:events',
    'view:events',
    'manage:templates',
    'view:templates',
    'export:data',
    'view:audit-logs'
  ],

  [ROLES.LEVEL_2]: [
    // Limited monitoring access
    'view:keywords',
    'view:sources',
    'view:alerts',
    'view:content',
    'view:reports',
    'view:grievances',
    'view:events',
    'export:data'
  ],

  [ROLES.LEVEL_1]: [
    // Read-only access
    'view:keywords',
    'view:sources',
    'view:alerts',
    'view:content',
    'view:reports',
    'view:grievances'
  ],

  [ROLES.VIEWER]: [
    // Minimal read-only
    'view:content',
    'view:keywords',
    'view:reports'
  ],

  [ROLES.DIAL100]: [
    // Dial 100 read-only access
    'view:content',
    'view:alerts',
    'view:grievances'
  ]
};

/**
 * Route-based access control
 * Maps routes to required permissions
 */
const ROUTE_PERMISSIONS = {
  // Keywords
  'GET /api/keywords': 'view:keywords',
  'POST /api/keywords': 'manage:keywords',
  'PUT /api/keywords/:id': 'manage:keywords',
  'DELETE /api/keywords/:id': 'manage:keywords',

  // Sources
  'GET /api/sources': 'view:sources',
  'POST /api/sources': 'manage:sources',
  'PUT /api/sources/:id': 'manage:sources',
  'DELETE /api/sources/:id': 'manage:sources',

  // Alerts
  'GET /api/alerts': 'view:alerts',
  'POST /api/alerts': 'manage:alerts',
  'PUT /api/alerts/:id': 'manage:alerts',
  'DELETE /api/alerts/:id': 'manage:alerts',

  // Content
  'GET /api/content': 'view:content',
  'POST /api/content': 'manage:content',
  'PUT /api/content/:id': 'manage:content',
  'DELETE /api/content/:id': 'manage:content',

  // Settings
  'GET /api/settings': 'view:settings',
  'PUT /api/settings': 'manage:settings',

  // Reports
  'GET /api/reports': 'view:reports',
  'POST /api/reports': 'manage:reports',
  'PUT /api/reports/:id': 'manage:reports',
  'DELETE /api/reports/:id': 'manage:reports',

  // Users
  'GET /api/users': 'view:users',
  'POST /api/users': 'manage:users',
  'PUT /api/users/:id': 'manage:users',
  'DELETE /api/users/:id': 'manage:users',

  // Grievances
  'GET /api/grievances': 'view:grievances',
  'POST /api/grievances': 'manage:grievances',
  'PUT /api/grievances/:id': 'manage:grievances',
  'DELETE /api/grievances/:id': 'manage:grievances',

  // Events
  'GET /api/events': 'view:events',
  'POST /api/events': 'manage:events',
  'PUT /api/events/:id': 'manage:events',
  'DELETE /api/events/:id': 'manage:events',

  // Templates
  'GET /api/templates': 'view:templates',
  'POST /api/templates': 'manage:templates',
  'PUT /api/templates/:id': 'manage:templates',
  'DELETE /api/templates/:id': 'manage:templates',

  // Audit logs
  'GET /api/audit': 'view:audit-logs',

  // Export
  'POST /api/export': 'export:data'
};

/**
 * Check if role has permission
 */
const hasPermission = (role, permission) => {
  const rolePermissions = PERMISSIONS[role] || [];
  return rolePermissions.includes(permission);
};

/**
 * Check if role can access resource (uses hierarchy)
 */
const hasRole = (userRole, requiredRole) => {
  const userLevel = ROLE_HIERARCHY[userRole] || 0;
  const requiredLevel = ROLE_HIERARCHY[requiredRole] || 0;
  return userLevel >= requiredLevel;
};

/**
 * Get permission for a route
 */
const getRoutePermission = (method, path) => {
  const routeKey = `${method} ${path}`;

  // Check exact match first
  if (ROUTE_PERMISSIONS[routeKey]) {
    return ROUTE_PERMISSIONS[routeKey];
  }

  // Check pattern match (e.g., /api/keywords/:id)
  for (const [route, permission] of Object.entries(ROUTE_PERMISSIONS)) {
    const pattern = route.replace(/:\w+/g, '[^/]+');
    const regex = new RegExp(`^${pattern}$`);
    if (regex.test(routeKey)) {
      return permission;
    }
  }

  return null;
};

module.exports = {
  ROLES,
  PERMISSIONS,
  ROUTE_PERMISSIONS,
  ROLE_HIERARCHY,
  hasPermission,
  hasRole,
  getRoutePermission
};
