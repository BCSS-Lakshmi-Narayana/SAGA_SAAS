/**
 * Map Reference Service
 * ─────────────────────
 * Serves the bundled, read-only India geographic reference data used to build
 * tenant maps and drive grievance location tagging:
 *   - state AC polygon GeoJSON          (data/maps/states/<slug>.geojson)
 *   - per-state AC -> villages lookup    (data/maps/ac-villages/<slug>.json)
 *   - a states catalog                   (data/maps/catalog.json)
 *
 * This is shared reference data (NOT tenant-scoped). A tenant gets its own
 * isolated slice copied into Tenant.location_config at onboarding; this service
 * is only the master library those slices are built from.
 */
const fs = require('fs');
const path = require('path');
const booleanPointInPolygon = require('@turf/boolean-point-in-polygon').default;

const MAPS_DIR = path.join(__dirname, '..', 'data', 'maps');
const STATES_DIR = path.join(MAPS_DIR, 'states');
const VILLAGES_DIR = path.join(MAPS_DIR, 'ac-villages');
const CATALOG_FILE = path.join(MAPS_DIR, 'catalog.json');

// ── in-memory caches (reference data never changes at runtime) ──
let _catalog = null;
const _indexCache = new Map();   // slug -> { state, slug, pcs:[...], districts:[...] }
const _geojsonCache = new Map(); // slug -> parsed FeatureCollection
const _villagesCache = new Map();// slug -> { state_slug, acs:{...} }

const normAC = (s) => String(s || '')
  .toLowerCase()
  .replace(/\s*\(.*?\)\s*/g, ' ')   // drop "(SC)", "(ST)", "(Urban)" etc.
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const safeSlug = (slug) => String(slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');

/** List of states with high-level counts (from catalog.json). */
function getStates() {
  if (!_catalog) {
    _catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
  }
  return _catalog.states.map((s) => ({
    state: s.state,
    slug: s.slug,
    ac_count: s.ac_count,
    pc_count: s.pc_count,
    district_count: s.district_count,
    pre_delimitation: (s.status || []).some((x) => /pre/i.test(x)),
  }));
}

function stateExists(slug) {
  slug = safeSlug(slug);
  return fs.existsSync(path.join(STATES_DIR, `${slug}.geojson`));
}

/** Raw GeoJSON FeatureCollection for a state (cached). */
function getStateGeojson(slug) {
  slug = safeSlug(slug);
  if (_geojsonCache.has(slug)) return _geojsonCache.get(slug);
  const file = path.join(STATES_DIR, `${slug}.geojson`);
  if (!fs.existsSync(file)) return null;
  const fc = JSON.parse(fs.readFileSync(file, 'utf8'));
  _geojsonCache.set(slug, fc);
  return fc;
}

/**
 * Lightweight dropdown index for a state, built from the GeoJSON properties:
 *   { state, slug, districts:[...], pcs:[ { pc_no, pc_name, ac_count, acs:[ {ac_no, ac_name, district, ac_key, lok_sabha} ] } ] }
 * Cached after first build.
 */
function getStateIndex(slug) {
  slug = safeSlug(slug);
  if (_indexCache.has(slug)) return _indexCache.get(slug);
  const fc = getStateGeojson(slug);
  if (!fc) return null;

  const pcMap = new Map();   // pc_name -> { pc_no, pc_name, acs:[] }
  const districts = new Set();
  let stateName = slug;

  for (const f of fc.features) {
    const p = f.properties || {};
    stateName = p.ST_NAME || stateName;
    const pcName = (p.PC_NAME || '').trim() || '(unassigned)';
    const acName = (p.AC_NAME || '').trim();
    const district = (p.DIST_NAME || '').trim();
    if (district) districts.add(district);
    if (!pcMap.has(pcName)) pcMap.set(pcName, { pc_no: p.PC_NO ?? null, pc_name: pcName, acs: [] });
    pcMap.get(pcName).acs.push({
      ac_no: p.AC_NO ?? null,
      ac_name: acName || '(unnamed)',
      ac_key: normAC(acName),
      district,
      // The parent PC, stamped on the CHILD as well as being the grouping key.
      // Both resolvers below flatten `pcs` into a plain AC list and lose the
      // parent, so without this the Lok Sabha a segment belongs to would have
      // to be re-derived from the geojson a second time.
      lok_sabha: pcName,
    });
  }

  const pcs = [...pcMap.values()].map((pc) => ({
    ...pc,
    ac_count: pc.acs.length,
    acs: pc.acs.sort((a, b) => (a.ac_no || 0) - (b.ac_no || 0)),
  })).sort((a, b) => (a.pc_no || 0) - (b.pc_no || 0));

  const index = {
    state: stateName,
    slug,
    pc_count: pcs.length,
    ac_count: fc.features.length,
    districts: [...districts].sort(),
    pcs,
  };
  _indexCache.set(slug, index);
  return index;
}

/** AC -> villages lookup for a state (cached). */
function getStateVillages(slug) {
  slug = safeSlug(slug);
  if (_villagesCache.has(slug)) return _villagesCache.get(slug);
  const file = path.join(VILLAGES_DIR, `${slug}.json`);
  if (!fs.existsSync(file)) return null;
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  _villagesCache.set(slug, v);
  return v;
}

/**
 * Resolve the full data slice for a chosen constituency, used at onboarding to
 * populate Tenant.location_config.
 * @param {string} slug   state slug
 * @param {('pc'|'ac')} level   'pc' = MP seat (all ACs in the PC), 'ac' = MLA (single AC)
 * @param {string} value  pc_name (for level 'pc') or ac_name/ac_key (for level 'ac')
 * Returns { state, level, label, assembly_segments:[{name, district, ac_no, lok_sabha}], villages_by_ac:{ac_key:[...]}, ac_keys:[...] }
 */
function resolveConstituency(slug, level, value) {
  slug = safeSlug(slug);
  const index = getStateIndex(slug);
  if (!index) return null;
  const villages = getStateVillages(slug);

  let acs = [];
  let label = value;
  if (level === 'pc') {
    const pc = index.pcs.find((p) => p.pc_name.toLowerCase() === String(value).toLowerCase());
    if (!pc) return null;
    acs = pc.acs;
    label = pc.pc_name;
  } else {
    const target = normAC(value);
    for (const pc of index.pcs) {
      for (const ac of pc.acs) {
        if (ac.ac_key === target || ac.ac_name.toLowerCase() === String(value).toLowerCase()) {
          acs.push(ac);
          label = ac.ac_name;
        }
      }
    }
    if (!acs.length) return null;
  }

  const assembly_segments = acs.map((ac) => ({
    name: ac.ac_name,
    district: ac.district,
    ac_no: ac.ac_no,
    aliases: [ac.ac_name],
    lok_sabha: ac.lok_sabha || '',
  }));

  const villages_by_ac = {};
  if (villages && villages.acs) {
    for (const ac of acs) {
      const entry = villages.acs[ac.ac_key];
      villages_by_ac[ac.ac_key] = entry ? entry.villages : [];
    }
  }

  return {
    state: index.state,
    state_slug: slug,
    level,
    label,
    assembly_segments,
    ac_keys: acs.map((a) => a.ac_key),
    districts: [...new Set(acs.map((a) => a.district).filter(Boolean))],
    villages_by_ac,
  };
}

/**
 * Resolve the WHOLE STATE as one location slice — every AC in the state with its
 * villages. Used to populate a STATE‑party tenant's location_config so posts from
 * anywhere in the state get tagged to the correct AC (per‑candidate/CM filtering
 * then happens at query time). Same shape as resolveConstituency.
 */
function resolveStatewide(slug) {
  slug = safeSlug(slug);
  const index = getStateIndex(slug);
  if (!index) return null;
  const villages = getStateVillages(slug);

  const acs = [];
  for (const pc of index.pcs) for (const ac of pc.acs) acs.push(ac);
  if (!acs.length) return null;

  const assembly_segments = acs.map((ac) => ({
    name: ac.ac_name,
    district: ac.district,
    ac_no: ac.ac_no,
    aliases: [ac.ac_name],
    lok_sabha: ac.lok_sabha || '',
  }));

  const villages_by_ac = {};
  if (villages && villages.acs) {
    for (const ac of acs) {
      const entry = villages.acs[ac.ac_key];
      villages_by_ac[ac.ac_key] = entry ? entry.villages : [];
    }
  }

  return {
    state: index.state,
    state_slug: slug,
    level: 'state',
    label: index.state,
    assembly_segments,
    ac_keys: acs.map((a) => a.ac_key),
    districts: index.districts,
    villages_by_ac,
  };
}

/**
 * Reverse-geocode a coordinate to the AC (constituency) whose polygon contains it.
 * Used for platform-supplied post coordinates (e.g. Instagram location tags) where
 * we have a precise lat/lng and want to know which constituency/district it falls in.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {string} [stateSlug]  restrict the search to one state (fast path; a tenant
 *   already knows its own state, so this should almost always be passed). If omitted,
 *   every state in the catalog is searched (slow — only for cross-state/ambiguous cases).
 * @returns {{state, state_slug, ac_name, ac_key, district, ac_no, pc_name} | null}
 */
function resolveByCoordinates(lat, lng, stateSlug) {
  lat = Number(lat);
  lng = Number(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const point = { type: 'Point', coordinates: [lng, lat] };

  const slugsToSearch = stateSlug ? [safeSlug(stateSlug)] : getStates().map((s) => s.slug);

  for (const slug of slugsToSearch) {
    const fc = getStateGeojson(slug);
    if (!fc) continue;
    for (const f of fc.features) {
      try {
        if (booleanPointInPolygon(point, f.geometry)) {
          const p = f.properties || {};
          const acName = (p.AC_NAME || '').trim();
          return {
            state: p.ST_NAME || slug,
            state_slug: slug,
            ac_name: acName || '(unnamed)',
            ac_key: normAC(acName),
            district: (p.DIST_NAME || '').trim(),
            ac_no: p.AC_NO ?? null,
            pc_name: (p.PC_NAME || '').trim(),
          };
        }
      } catch {
        // malformed geometry on a stray feature — skip it, keep scanning
      }
    }
  }
  return null;
}

module.exports = {
  getStates,
  stateExists,
  getStateGeojson,
  getStateIndex,
  getStateVillages,
  resolveConstituency,
  resolveStatewide,
  resolveByCoordinates,
  normAC,
};
