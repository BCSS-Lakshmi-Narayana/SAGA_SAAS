// Restricted grievance/alert controls (edit verdicts, delete posts) are for the
// tenant's administrators. Decided by role, never by a named account; the
// backend enforces the same rule on the matching routes.
const ADMIN_ROLES = new Set(['superadmin', 'super_admin', 'admin', 'tenant_admin']);

const norm = (r) => String(r || '').trim().toLowerCase().replace(/[\s-]+/g, '_');

export const isTenantAdmin = (user) => ADMIN_ROLES.has(norm(user?.role)) || ADMIN_ROLES.has(norm(user?.base_role));

export const canManageRestrictedGrievanceUi = (user) => isTenantAdmin(user);
