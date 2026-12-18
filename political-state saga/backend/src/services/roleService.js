/**
 * Role resolution — the bridge between a tenant's own roles and the fixed roles
 * the backend's guards were written against.
 *
 * Everything that used to ask "is this user an admin?" by comparing the string
 * now asks this service, so a tenant-defined role behaves like the built-in role
 * it is based on.
 */
const Role = require('../models/Role');
const { buildAdminPermissions } = require('./rbacService');

const ADMIN = 'admin';
const OFFICER = 'level-1';
const CONSTITUENCY = 'constituency';

// Roles that predate the Role Master. They still appear on user documents (and
// on the super-admin side), so they must resolve to a base even when no Role
// record exists for them.
const LEGACY_BASE = {
  superadmin: ADMIN,
  super_admin: ADMIN,
  tenant_admin: ADMIN,
  admin: ADMIN,
  analyst: ADMIN,
  'level-1': OFFICER,
  'level-2': OFFICER,
  viewer: OFFICER,
  dial100: OFFICER
};

/** The roles every tenant starts with. */
const SYSTEM_ROLES = [
  {
    slug: ADMIN,
    name: 'Admin',
    description: 'Full access to every module in the tenant.',
    base_role: ADMIN,
    // Rebuilt from ALL_PAGES on read so a newly added page is never missing
    // from the admin grant.
    permissions: {},
    is_system: true
  },
  {
    slug: OFFICER,
    name: 'Officer',
    description: 'Access limited to the modules granted in Access Management.',
    base_role: OFFICER,
    permissions: { '/dashboard': { enabled: true, features: [] } },
    is_system: true
  },
  {
    // The default for a provisioned MLA/MP login: the read-only modules a seat
    // holder uses, with every record narrowed to the seat by the user's scope.
    // Features are listed explicitly, so no monitoring or admin edits are granted.
    slug: CONSTITUENCY,
    name: 'Constituency',
    description: 'MLA/MP seat login: read-only modules, narrowed to the assigned seat.',
    base_role: OFFICER,
    permissions: {
      '/dashboard': { enabled: true, features: [] },
      '/constituency-map': { enabled: true, features: [] },
      '/grievances': { enabled: true, features: ['sentiment_leaders'] },
      '/alerts': { enabled: true, features: ['negative', 'moderate', 'positive', 'viral', 'frequent_engagers'] },
      '/intelligence-dashboard': {
        enabled: true,
        features: ['alerts_reports', 'grievances_reports', 'events_report', 'export_pdf', 'export_excel']
      },
      '/events': { enabled: true, features: ['hcp_recurring', 'hcp_non_recurring'] }
    },
    is_system: true
  }
];

/**
 * Ensure this tenant has the built-in roles, then return every role it has.
 * Seeding lazily on read (rather than at onboarding) means tenants created
 * before the Role Master existed get their roles the first time anyone opens the
 * screen, with no migration to run.
 */
const listRoles = async (tenantId) => {
  const existing = await Role.find({ tenant_id: tenantId }).sort({ is_system: -1, name: 1 }).lean();
  const missing = SYSTEM_ROLES.filter((seed) => !existing.some((role) => role.slug === seed.slug));

  if (missing.length === 0) return existing;

  await Role.insertMany(missing.map((seed) => ({ ...seed, tenant_id: tenantId })), { ordered: false })
    .catch((error) => {
      // A concurrent first-open can race us to the unique index; the rows we
      // wanted exist either way.
      if (error?.code !== 11000) throw error;
    });

  return Role.find({ tenant_id: tenantId }).sort({ is_system: -1, name: 1 }).lean();
};

const findRole = async (tenantId, slug) => {
  if (!slug) return null;
  return Role.findOne({ tenant_id: tenantId, slug }).lean();
};

/**
 * Which built-in role a stored role value behaves as. Falls back to the legacy
 * table, then to Officer — the least privileged option, so an unknown role can
 * never widen access.
 */
const resolveBaseRole = async (tenantId, slug) => {
  if (!slug) return OFFICER;
  const role = await findRole(tenantId, slug);
  return role?.base_role || LEGACY_BASE[slug] || OFFICER;
};

const isAdminRole = async (tenantId, slug) => (await resolveBaseRole(tenantId, slug)) === ADMIN;

/**
 * A role's default page grant. Admin-based roles always get everything, computed
 * from ALL_PAGES rather than stored, so the grant cannot drift as pages are added.
 */
const defaultPermissionsFor = async (tenantId, slug) => {
  const role = await findRole(tenantId, slug);
  const base = role?.base_role || LEGACY_BASE[slug] || OFFICER;
  if (base === ADMIN) return buildAdminPermissions();
  return role?.permissions && Object.keys(role.permissions).length > 0 ? role.permissions : null;
};

/** Slugs a tenant admin is allowed to assign when creating or editing a user. */
const assignableSlugs = async (tenantId) => {
  const roles = await listRoles(tenantId);
  return roles.filter((role) => role.is_active !== false).map((role) => role.slug);
};

const slugify = (name) => String(name || '')
  .trim()
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40);

module.exports = {
  ADMIN,
  OFFICER,
  CONSTITUENCY,
  LEGACY_BASE,
  SYSTEM_ROLES,
  listRoles,
  findRole,
  resolveBaseRole,
  isAdminRole,
  defaultPermissionsFor,
  assignableSlugs,
  slugify
};
