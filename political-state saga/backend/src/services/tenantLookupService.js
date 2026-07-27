/**
 * tenantLookupService
 * ─────────────────────────────────────────────────────────────────────
 * Slim, cached tenant lookups for the per-request middleware chain.
 *
 * Why this exists: a tenant document is large — `location_config` carries the
 * location-tagging vocabulary (`assembly_segments[].villages`, ~15k strings)
 * and `city_to_district_map` (~15k keys), together ~0.5 MB. Loading the whole
 * document costs ~6s against Atlas, and the middleware chain was doing it
 * TWICE on every authenticated request (tenantMiddleware resolves the host's
 * tenant, tenantValidationMiddleware re-checks the JWT's tenant) for fields
 * neither of them reads. Projecting to the handful of scalar fields they
 * actually need takes the same query to ~50ms; caching removes it entirely on
 * the hot path.
 *
 * The heavy sub-documents are still read where they're genuinely needed — the
 * grievance tagging pipeline loads the tenant itself and is not routed
 * through here.
 */

const Tenant = require('../models/Tenant');

// Everything the middleware chain touches: tenant identity + activation state.
const SLIM_PROJECTION = { id: 1, slug: 1, type: 1, name: 1, status: 1, plan: 1 };

const TTL_MS = Number(process.env.TENANT_CACHE_TTL_MS || 60000);
const bySlug = new Map();
const byId = new Map();

const fresh = (entry) => entry && Date.now() - entry.at < TTL_MS;

const findTenantBySlug = async (slug) => {
  if (!slug) return null;
  const hit = bySlug.get(slug);
  if (fresh(hit)) return hit.doc;
  const doc = await Tenant.findOne({ slug }, SLIM_PROJECTION).lean();
  bySlug.set(slug, { doc, at: Date.now() });
  return doc;
};

/** Active-only lookup used to validate the JWT's tenant on each request. */
const findActiveTenantById = async (id) => {
  if (!id) return null;
  const hit = byId.get(id);
  if (fresh(hit)) return hit.doc;
  const doc = await Tenant.findOne({ id, status: { $in: ['trial', 'active'] } }, SLIM_PROJECTION).lean();
  byId.set(id, { doc, at: Date.now() });
  return doc;
};

/**
 * Drops cached copies of a tenant. Call after any write that changes tenant
 * identity, status or configuration, so a suspension or a geography change is
 * not served from cache for up to the TTL.
 */
const invalidateTenant = (tenant) => {
  if (!tenant) { bySlug.clear(); byId.clear(); return; }
  if (typeof tenant === 'string') { byId.delete(tenant); bySlug.delete(tenant); return; }
  if (tenant.id) byId.delete(tenant.id);
  if (tenant.slug) bySlug.delete(tenant.slug);
};

module.exports = { findTenantBySlug, findActiveTenantById, invalidateTenant, SLIM_PROJECTION };
