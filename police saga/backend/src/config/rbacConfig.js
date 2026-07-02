const ALL_PAGES = [
  { path: '/dashboard', name: 'Dashboard', icon: 'LayoutDashboard' },
  { path: '/alerts', name: 'Alerts', icon: 'AlertTriangle' },
  { path: '/monitors', name: 'SM Handles', icon: 'Monitor' },
  { path: '/grievances', name: 'Grievances', icon: 'MessageSquare' },
  { path: '/global-search', name: 'Global Search', icon: 'Globe' },
  { path: '/events', name: 'Events', icon: 'CalendarDays' },
  { path: '/viral-campaigns', name: 'Viral Campaign', icon: 'Megaphone' },
  { path: '/campaign-suggestions', name: 'AI Campaign Suggestions', icon: 'Sparkles' },
  { path: '/events-report', name: 'Events Report', icon: 'FileText' },
  { path: '/unified-reports', name: 'Unified Reports', icon: 'FileText' },
  { path: '/settings', name: 'Settings', icon: 'Settings' },
  { path: '/help', name: 'Help Guide', icon: 'HelpCircle' },
  { path: '/announcements', name: 'Announcements', icon: 'Megaphone' },
  { path: '/sources', name: 'Sources', icon: 'Rss' },
  { path: '/person-of-interest', name: 'Profile', icon: 'UserSearch' },
  { path: '/access-management', name: 'Access Management', icon: 'ShieldCheck' }
];

const PAGE_FEATURES = {
  '/alerts': [
    { id: 'active', label: 'Active' },
    { id: 'false_positive', label: 'False Positive' },
    { id: 'acknowledged', label: 'Acknowledged' },
    { id: 'escalated', label: 'Escalated' },
    { id: 'reports', label: 'Reports' }
  ],
  '/monitors': [
    { id: 'x', label: 'X Monitor' },
    { id: 'facebook', label: 'Facebook Monitor' },
    { id: 'instagram', label: 'Instagram Monitor' },
    { id: 'youtube', label: 'YouTube Monitor' }
  ],
  '/grievances': [
    { id: 'all', label: 'All' },
    { id: 'pending', label: 'Pending' },
    { id: 'closed', label: 'Closed' },
    { id: 'fir', label: 'FIR' },
    { id: 'reports', label: 'Reports' }
  ]
};

const GRIEVANCE_FEATURE_ALIASES = {
  escalated: 'pending'
};

// Role-Based Access Control (for multi-tenant)
// SUPERADMIN = Platform owner (main dashboard, manage all tenants)
// ADMIN = Default admin created during tenant onboarding (full access to their tenant, can create users)
// LEVEL-1, LEVEL-2 = Users created by admin (page-level permissions via Access Management)
const ROLES = {
  SUPERADMIN: 'superadmin',
  ADMIN: 'admin',
  LEVEL_2: 'level-2',
  LEVEL_1: 'level-1'
};

const ROLE_HIERARCHY = {
  [ROLES.SUPERADMIN]: 4,
  [ROLES.ADMIN]: 3,
  [ROLES.LEVEL_2]: 2,
  [ROLES.LEVEL_1]: 1
};

const PERMISSIONS = {
  [ROLES.SUPERADMIN]: [
    'manage:tenants',
    'manage:users',
    'manage:roles',
    'view:audit-logs',
    'manage:sources',
    'manage:alerts',
    'view:alerts',
    'view:content',
    'manage:content',
    'manage:settings',
    'manage:grievances',
    'view:grievances',
    'manage:events',
    'view:events',
    'export:data'
  ],
  [ROLES.ADMIN]: [
    'manage:users',
    'view:users',
    'manage:sources',
    'view:sources',
    'manage:alerts',
    'view:alerts',
    'view:content',
    'manage:content',
    'manage:settings',
    'view:settings',
    'manage:grievances',
    'view:grievances',
    'manage:events',
    'view:events',
    'export:data',
    'view:audit-logs'
  ],
  [ROLES.LEVEL_2]: [
    'view:sources',
    'view:alerts',
    'view:content',
    'view:grievances',
    'view:events',
    'export:data'
  ],
  [ROLES.LEVEL_1]: [
    'view:sources',
    'view:alerts',
    'view:content',
    'view:grievances'
  ]
};

const ROUTE_PERMISSIONS = {
  'GET /api/sources': 'view:sources',
  'POST /api/sources': 'manage:sources',
  'PUT /api/sources/:id': 'manage:sources',
  'DELETE /api/sources/:id': 'manage:sources',
  'GET /api/alerts': 'view:alerts',
  'POST /api/alerts': 'manage:alerts',
  'PUT /api/alerts/:id': 'manage:alerts',
  'DELETE /api/alerts/:id': 'manage:alerts',
  'GET /api/content': 'view:content',
  'POST /api/content': 'manage:content',
  'PUT /api/content/:id': 'manage:content',
  'DELETE /api/content/:id': 'manage:content',
  'GET /api/settings': 'view:settings',
  'PUT /api/settings': 'manage:settings',
  'GET /api/grievances': 'view:grievances',
  'POST /api/grievances': 'manage:grievances',
  'PUT /api/grievances/:id': 'manage:grievances',
  'DELETE /api/grievances/:id': 'manage:grievances',
  'GET /api/events': 'view:events',
  'POST /api/events': 'manage:events',
  'PUT /api/events/:id': 'manage:events',
  'DELETE /api/events/:id': 'manage:events',
  'GET /api/users': 'view:users',
  'POST /api/users': 'manage:users',
  'PUT /api/users/:id': 'manage:users',
  'DELETE /api/users/:id': 'manage:users'
};

const hasPermission = (role, permission) => {
  const rolePermissions = PERMISSIONS[role] || [];
  return rolePermissions.includes(permission);
};

const hasRole = (userRole, requiredRole) => {
  const userLevel = ROLE_HIERARCHY[userRole] || 0;
  const requiredLevel = ROLE_HIERARCHY[requiredRole] || 0;
  return userLevel >= requiredLevel;
};

const getRoutePermission = (method, path) => {
  const routeKey = `${method} ${path}`;
  if (ROUTE_PERMISSIONS[routeKey]) {
    return ROUTE_PERMISSIONS[routeKey];
  }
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
  ALL_PAGES,
  PAGE_FEATURES,
  GRIEVANCE_FEATURE_ALIASES,
  ROLES,
  ROLE_HIERARCHY,
  PERMISSIONS,
  ROUTE_PERMISSIONS,
  hasPermission,
  hasRole,
  getRoutePermission
};
