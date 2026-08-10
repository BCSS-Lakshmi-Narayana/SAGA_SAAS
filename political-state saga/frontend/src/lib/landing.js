/**
 * Where a user should land after signing in, or when they hit "/".
 *
 * This used to be a hardcoded /dashboard (login) and /constituency-map (root).
 * Both are fine for an Admin, who holds every page — but a role that does not
 * grant them drops the user straight onto the Access Denied screen the moment
 * they log in, which reads as "the account is broken" rather than "that one
 * page isn't yours". Landing on a page the user actually holds fixes that.
 */
const normalize = (value) => {
  if (!value || typeof value !== 'string') return '/';
  const path = value.replace(/\/+$/, '') || '/';
  return path.startsWith('/') ? path : `/${path}`;
};

// Tried in order, so an ordinary user still lands where they always have.
const PREFERRED = ['/dashboard', '/constituency-map'];

export const landingPathFor = (allowedPages, role) => {
  // Dial 100 is a single-purpose account and has always bypassed this.
  if (role === 'dial100') return '/dial-100-incident-reporting';

  const allowed = Array.isArray(allowedPages) ? allowedPages.map(normalize) : [];
  // No list yet (permissions still loading, or an admin whose grant is implied):
  // keep the historical destination.
  if (allowed.length === 0) return '/dashboard';

  const preferred = PREFERRED.find((path) => allowed.includes(path));
  return preferred || allowed[0];
};

export default landingPathFor;
