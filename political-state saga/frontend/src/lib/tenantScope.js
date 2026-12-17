/**
 * tenantScope
 * ───────────
 * One source of truth for "which geography does this tenant cover?", derived from
 * the `location_config` the super-admin map picker writes onto the tenant.
 *
 *   level 'pc'       → MP seat: many assembly segments, usually across several districts
 *   level 'ac'       → MLA seat: exactly one assembly segment, one district
 *   level 'state'    → whole state (state-party tenants — every AC is in scope)
 *   level 'district' → legacy tenants with no segments configured, whose
 *                      "constituency" actually names a district, not a segment
 *
 * Every map / dashboard / profile screen resolves membership and aggregates
 * through here so a PC tenant, an AC tenant and a district tenant all behave
 * correctly without any page re-deriving the rules.
 */

/** Normalised assembly-constituency key — drops "(SC)"/"(ST)" suffixes + punctuation. */
export const normAC = (s) => String(s || '')
  .toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Full seat key that keeps bracket words: "Prathipadu (SC)" -> "prathipadu sc". */
export const fullACKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * One seat's stats. `bySeat` (full names) keeps "Prathipadu" and "Prathipadu (SC)"
 * apart; `byConstituency` (normAC keys) sums them and is the fallback.
 */
export const seatStatsOf = (byConstituency, bySeat, name) =>
  bySeat?.[fullACKey(name)] || byConstituency?.[normAC(name)];

/** Districts are compared on the same normalised form as ACs. */
export const normDistrict = normAC;

const LEVEL_LABELS = {
  pc: 'Parliamentary Constituency',
  ac: 'Assembly Constituency',
  district: 'District',
  state: 'State',
};

const LEVEL_SHORT = { pc: 'PC', ac: 'AC', district: 'District', state: 'State' };

/** Seat-holder title implied by the level — used for the header sub-line. */
const LEVEL_SEAT = { pc: 'MP', ac: 'MLA', district: 'District', state: 'State' };

const titleCaseName = (value) => String(value || '')
  .toLowerCase()
  .replace(/\b\w/g, (c) => c.toUpperCase())
  .trim();

/**
 * Resolve a tenant's geographic scope.
 *
 * @param {object} tenant       the tenant config (TenantContext)
 * @param {object} [locCfg]     optional override location_config — the state-party
 *                              app passes the SELECTED CANDIDATE's constituency here
 *                              so the same helpers work per-candidate.
 */
export function getTenantScope(tenant, locCfg) {
  const cfg = locCfg || tenant?.location_config || {};
  const political = tenant?.political_config || {};

  const segments = (Array.isArray(cfg.assembly_segments) ? cfg.assembly_segments : [])
    .map((s) => (typeof s === 'string' ? { name: s, district: '' } : s))
    .filter((s) => s && s.name);

  const acNames = segments.map((s) => s.name);
  const acKeys = new Set(acNames.map(normAC).filter(Boolean));

  // Districts: the resolver stores them explicitly; fall back to the districts
  // carried on the segments themselves (and finally to nothing).
  const districtList = (Array.isArray(cfg.districts) && cfg.districts.length)
    ? cfg.districts
    : [...new Set(segments.map((s) => s.district).filter(Boolean))];
  const districts = districtList.filter(Boolean);
  const districtKeys = new Set(districts.map(normDistrict).filter(Boolean));

  // Explicit level wins; otherwise infer from what's actually configured so
  // legacy tenants (no constituency_level) still resolve sensibly.
  const explicit = cfg.constituency_level;
  let level;
  if (explicit && LEVEL_LABELS[explicit]) level = explicit;
  else if (cfg.region_type === 'state') level = 'state';
  else if (acKeys.size > 1) level = 'pc';
  else if (acKeys.size === 1) level = 'ac';
  else level = 'district';

  const label = cfg.selected_constituency
    || cfg.region_name
    || political.constituency
    || cfg.state_name
    || '';

  return {
    level,
    levelLabel: LEVEL_LABELS[level] || LEVEL_LABELS.district,
    levelShort: LEVEL_SHORT[level] || LEVEL_SHORT.district,
    seatTitle: LEVEL_SEAT[level] || '',
    label,
    displayLabel: titleCaseName(label),
    stateName: cfg.state_name || political.state || tenant?.state_config?.state || '',
    stateSlug: cfg.state_slug || tenant?.state_config?.state_slug || '',
    segments,
    acNames,
    acKeys,
    districts,
    districtKeys,
    hasSegments: acKeys.size > 0,
    // A PC covers several ACs; an AC/district tenant is a single unit. Screens use
    // this to decide whether a per-segment / per-district breakdown is worth showing.
    isMultiSegment: acKeys.size > 1,
  };
}

/**
 * Is this geojson feature inside the tenant's scope?
 * AC list first (pc / ac / state tenants), then the district list, then a
 * last-resort name match for tenants with neither configured.
 */
export function isFeatureInScope(scope, feature) {
  if (!scope || !feature) return false;
  const p = feature.properties || {};
  if (scope.acKeys.size) return scope.acKeys.has(normAC(p.AC_NAME));
  if (scope.districtKeys.size) return scope.districtKeys.has(normDistrict(p.DIST_NAME));
  const key = normAC(scope.label);
  if (!key) return false;
  return normDistrict(p.DIST_NAME) === key || normAC(p.AC_NAME) === key;
}

/** Human sub-line for a scope: "5 assembly segments · 2 districts". */
export function describeScope(scope) {
  if (!scope) return '';
  const bits = [];
  if (scope.acKeys.size > 1) bits.push(`${scope.acKeys.size} assembly segments`);
  else if (scope.acKeys.size === 1) bits.push('1 assembly segment');
  if (scope.districts.length > 1) bits.push(`${scope.districts.length} districts`);
  else if (scope.districts.length === 1) bits.push(scope.districts[0]);
  return bits.join(' · ');
}

const emptyStats = () => ({ total: 0, count: 0, positive: 0, negative: 0, neutral: 0, categories: [] });

/**
 * Sum per-AC stats (the `/grievances/constituency-stats` payload, keyed by
 * normalised AC name) across the tenant's scope.
 *
 * A PC tenant gets its whole seat's totals; an AC tenant gets its one segment.
 * Tenants with no segment list fall back to every key in the payload — which is
 * already tenant-scoped server-side, so that stays correct.
 */
export function aggregateScopeStats(scope, byConstituency = {}, bySeat = null) {
  const acc = emptyStats();
  const perSegment = [];

  const inScopeKey = (key) => (scope?.acKeys?.size ? scope.acKeys.has(key) : true);

  for (const [key, stats] of Object.entries(byConstituency || {})) {
    if (!inScopeKey(key)) continue;
    acc.positive += stats.positive || 0;
    acc.negative += stats.negative || 0;
    acc.neutral += stats.neutral || 0;
    acc.total += stats.count || 0;
    acc.count += stats.count || 0;
    if (Array.isArray(stats.categories)) acc.categories = acc.categories.concat(stats.categories);
  }

  // One row per configured segment (including zero-data ones) so a PC's
  // breakdown lists every seat it owns, not only the ones with mentions.
  for (const seg of (scope?.segments || [])) {
    const key = normAC(seg.name);
    const stats = seatStatsOf(byConstituency, bySeat, seg.name) || emptyStats();
    perSegment.push({
      name: seg.name,
      key,
      district: seg.district || '',
      total: stats.count || 0,
      positive: stats.positive || 0,
      negative: stats.negative || 0,
      neutral: stats.neutral || 0,
      categories: Array.isArray(stats.categories) ? stats.categories : [],
    });
  }
  perSegment.sort((a, b) => b.total - a.total);

  return { ...acc, perSegment };
}

/**
 * District-wise rollup of a scope's segments — the view a PC tenant needs
 * ("how is each district inside my seat doing?"). Districts with no segments
 * configured produce an empty list, and callers simply skip the panel.
 */
export function groupScopeByDistrict(scope, byConstituency = {}, bySeat = null) {
  const { perSegment } = aggregateScopeStats(scope, byConstituency, bySeat);
  const map = new Map();
  for (const seg of perSegment) {
    const name = seg.district || 'Unassigned';
    if (!map.has(name)) {
      map.set(name, { district: name, total: 0, positive: 0, negative: 0, neutral: 0, segments: [] });
    }
    const row = map.get(name);
    row.total += seg.total;
    row.positive += seg.positive;
    row.negative += seg.negative;
    row.neutral += seg.neutral;
    row.segments.push(seg);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.district.localeCompare(b.district));
}

/** Positivity share as a whole percentage, 0 when there is no data. */
export const positiveShare = (stats) => {
  const total = (stats?.positive || 0) + (stats?.negative || 0) + (stats?.neutral || 0);
  return total > 0 ? Math.round(((stats?.positive || 0) / total) * 100) : 0;
};

/** Net sentiment index in [-100, 100] — same formula the backend leaderboard uses. */
export const sentimentIndexOf = (stats) => {
  const total = (stats?.positive || 0) + (stats?.negative || 0) + (stats?.neutral || 0);
  return total > 0 ? Math.round((((stats?.positive || 0) - (stats?.negative || 0)) / total) * 100) : 0;
};
