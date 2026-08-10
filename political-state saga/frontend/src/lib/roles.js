/**
 * Single source of truth for turning a stored role value into the label an
 * operator sees.
 *
 * Roles are tenant-defined (Access Management > Role Master), so the real names
 * live in the database. What is stored on a user is the role's slug, and the
 * built-in slugs are historical: 'level-1' (and the legacy 'level-2') predate
 * the "Officer" naming, and route-level authorize() checks across the backend
 * still key off those exact strings — so the value is left alone and only the
 * display changes.
 *
 * BUILT_IN covers the slugs the product ships with, so a label is available
 * before any roles have been fetched (the sidebar header renders immediately).
 * registerRoles() layers the tenant's own names on top once they arrive.
 */
const BUILT_IN = {
  superadmin: 'Super Admin',
  super_admin: 'Super Admin',
  admin: 'Admin',
  'level-1': 'Officer',
  'level-2': 'Officer',
  analyst: 'Analyst',
  viewer: 'Viewer',
  dial100: 'Dial 100',
};

let labels = { ...BUILT_IN };

/**
 * Merge a fetched role list into the label map. Called by whichever screen
 * loaded /roles; every other screen benefits without fetching again.
 */
export const registerRoles = (roles = []) => {
  const next = { ...BUILT_IN };
  roles.forEach((role) => {
    if (role?.slug) next[role.slug] = role.name || role.slug;
  });
  labels = next;
};

export const roleLabel = (role) => labels[role] || role || '—';

export const ROLE_LABELS = labels;

export default roleLabel;
