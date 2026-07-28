/**
 * tenantGeoService
 * ─────────────────────────────────────────────────────────────────────
 * Resolves the geography a tenant is actually configured to monitor —
 * its state, its districts, and its assembly constituencies — so the
 * Geographic Intelligence and Constituency War Room modules derive their
 * scope from tenant config instead of a hardcoded Andhra Pradesh roster.
 *
 * The same shape covers both tenant types, because both store their
 * geography in `location_config`:
 *   • type 'political' — one politician, constituency_level 'ac' or 'pc'.
 *     districts/assembly_segments cover only that seat's footprint.
 *   • type 'state' — a party across a whole state, constituency_level
 *     'state'. districts/assembly_segments cover the entire state.
 * A tenant with no configured geography yields empty lists, which callers
 * treat as "no restriction" so pre-existing tenants keep working.
 */

const Tenant = require('../models/Tenant');
const { normalizeConstituencyKey } = require('./mlaReferenceService');

// District keys strip whitespace/punctuation but keep every alphanumeric,
// matching the $reduce key expression the geo-intel aggregations group by.
const normalizeDistrictKey = (v) => String(v || '').toLowerCase().replace(/[\s.\-',/()]/g, '');

const titleCase = (v) => String(v || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).trim();

const TTL_MS = 60000;
const cache = new Map();

const EMPTY_GEO = {
  tenant: null,
  tenantType: null,
  stateName: '',
  stateSlug: '',
  constituencyLevel: null,
  selectedConstituency: '',
  districts: [],
  constituencies: [],
};

const buildGeo = (tenant) => {
  const loc = tenant.location_config || {};
  const districts = (loc.districts || [])
    .filter(Boolean)
    .map((name) => ({ key: normalizeDistrictKey(name), name: titleCase(name) }));

  // assembly_segments carries the district each AC sits in, which the plain
  // `constituencies` string array does not — prefer it, fall back otherwise.
  const segments = (loc.assembly_segments || []).filter((s) => s && s.name);
  const rawConstituencies = segments.length
    ? segments.map((s) => ({ name: String(s.name).trim(), district: titleCase(s.district || '') }))
    : (loc.constituencies || []).filter(Boolean).map((name) => ({ name: String(name).trim(), district: '' }));

  const seen = new Set();
  const constituencies = [];
  for (const c of rawConstituencies) {
    const key = normalizeConstituencyKey(c.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    constituencies.push({ key, name: c.name, district: c.district });
  }

  return {
    tenant,
    tenantType: tenant.type || null,
    stateName: titleCase(loc.state_name || tenant.state_config?.state || tenant.political_config?.state || ''),
    stateSlug: loc.state_slug || tenant.state_config?.state_slug || '',
    constituencyLevel: loc.constituency_level || null,
    selectedConstituency: loc.selected_constituency || tenant.political_config?.constituency || '',
    districts,
    constituencies,
  };
};

/**
 * Note: resolve by tenant ID, never `req.tenant` — the global tenant
 * middleware sets that from the request host, which on a bare domain
 * (localhost, IP) falls back to DEFAULT_TENANT_SLUG, while `req.tenantId`
 * is corrected to the JWT's tenant by `protect` afterwards.
 */
const resolveTenantGeo = async (tenantId) => {
  if (!tenantId) return EMPTY_GEO;
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.geo;

  // Excludes the two location-tagging blobs — the per-AC village vocabulary and
  // the village→district map — which together are ~0.5MB and roughly 40x the
  // cost of this query. Only the tagging pipeline needs them; the seat and
  // district names used here live outside them.
  const tenant = await Tenant.findOne(
    { id: tenantId },
    { 'location_config.assembly_segments.villages': 0, 'location_config.city_to_district_map': 0 },
  ).lean();
  const geo = tenant ? buildGeo(tenant) : EMPTY_GEO;
  cache.set(tenantId, { geo, at: Date.now() });
  return geo;
};

const invalidateTenantGeo = (tenantId) => {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
};

module.exports = {
  resolveTenantGeo,
  invalidateTenantGeo,
  normalizeDistrictKey,
  titleCase,
};
