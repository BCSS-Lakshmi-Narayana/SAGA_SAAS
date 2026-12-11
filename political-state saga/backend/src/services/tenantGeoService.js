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

/**
 * Display casing for a name the map stores in caps ("TIRUPATI (SC)").
 *
 * The trailing reservation marker is re-upper-cased after the title pass.
 * Without that step `(SC)` came out as `(Sc)` and `(ST)` as `(St)` — a visible
 * typo on every reserved seat in the country, and the Lok Sabha dropdown D4
 * added is the first place a PC name is shown to an operator at all. The filter
 * itself was never affected: both sides of `?lok_sabha=` normalize the name away.
 */
const titleCase = (v) => String(v || '')
  .toLowerCase()
  .replace(/\b\w/g, (c) => c.toUpperCase())
  .replace(/\(([A-Za-z]{1,3})\)/g, (_m, g) => `(${g.toUpperCase()})`)
  .trim();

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
  lokSabhas: [],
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
    ? segments.map((s) => ({
      name: String(s.name).trim(),
      district: titleCase(s.district || ''),
      lokSabha: titleCase(s.lok_sabha || ''),
    }))
    : (loc.constituencies || []).filter(Boolean).map((name) => ({ name: String(name).trim(), district: '', lokSabha: '' }));

  const seen = new Set();
  const constituencies = [];
  for (const c of rawConstituencies) {
    const key = normalizeConstituencyKey(c.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    constituencies.push({ key, name: c.name, district: c.district, lokSabha: c.lokSabha });
  }

  /**
   * The parliamentary tier, DERIVED from the seats above rather than stored as
   * its own list. One source of truth: a seat moved between PCs changes this
   * automatically, and a PC can never appear here with no seats under it.
   *
   * Empty for a tenant onboarded before `lok_sabha` was carried through, and
   * empty is empty — a caller must render that as "not configured", never as
   * "this state has no parliamentary constituencies".
   */
  const pcMap = new Map();
  for (const c of constituencies) {
    if (!c.lokSabha) continue;
    const key = normalizeConstituencyKey(c.lokSabha);
    if (!pcMap.has(key)) pcMap.set(key, { key, name: c.lokSabha, constituencyKeys: [] });
    pcMap.get(key).constituencyKeys.push(c.key);
  }
  const lokSabhas = [...pcMap.values()].sort((a, b) => a.name.localeCompare(b.name));

  return {
    tenant,
    tenantType: tenant.type || null,
    stateName: titleCase(loc.state_name || tenant.state_config?.state || tenant.political_config?.state || ''),
    stateSlug: loc.state_slug || tenant.state_config?.state_slug || '',
    constituencyLevel: loc.constituency_level || null,
    selectedConstituency: loc.selected_constituency || tenant.political_config?.constituency || '',
    districts,
    constituencies,
    lokSabhas,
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
