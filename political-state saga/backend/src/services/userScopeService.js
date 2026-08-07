/**
 * Per-user data scope — which RECORDS a user sees, as opposed to which SCREENS.
 *
 * An admin assigns profiles, keywords and assembly constituencies to a user in
 * Access Management. Alerts, Mentions and every geography-keyed screen are then
 * filtered to that assignment. Everything here is additive to the tenant filter;
 * it never widens a query.
 *
 * ── Lenient by design ─────────────────────────────────────────────────────────
 * A record is hidden only when it IS linked to a profile/keyword the user was
 * not given. A record with no link recorded stays visible to everyone.
 *
 * That choice is deliberate and worth understanding: in this database alerts do
 * not currently carry `source_id` (the link lives on the joined Content) and
 * `matched_keywords` is empty, while grievances carry no `grievance_source_id`.
 * A strict filter would therefore show a scoped user an entirely empty screen —
 * indistinguishable from a broken page. Being lenient means scoping takes effect
 * exactly as fast as the pipeline stamps those fields, and never blanks a page
 * in the meantime. The cost is that an unlinked record is hidden from nobody.
 */
const Source = require('../models/Source');
const Keyword = require('../models/Keyword');
const { normalizeRole } = require('../utils/authIdentity');
const { resolveTenantGeo } = require('./tenantGeoService');
const { normalizeConstituencyKey } = require('./mlaReferenceService');

// Superadmins operate across the platform and are never scoped.
const UNSCOPED_ROLES = new Set(['superadmin', 'super_admin']);

const isUnscoped = (user) => UNSCOPED_ROLES.has(normalizeRole(user?.role));

const asArray = (value) => (Array.isArray(value) ? value.filter(Boolean) : []);

/**
 * The scope a request runs under. `profiles`/`keywords` are only meaningful when
 * the matching allow_all flag is false.
 */
const scopeFor = (user) => {
  if (!user || isUnscoped(user)) {
    return {
      unscoped: true,
      allowAllProfiles: true,
      allowAllKeywords: true,
      allowAllConstituencies: true,
      profiles: [],
      keywords: [],
      constituencies: []
    };
  }
  return {
    unscoped: false,
    // Absent on users created before scoping existed — treat as unrestricted.
    allowAllProfiles: user.allow_all_profiles !== false,
    allowAllKeywords: user.allow_all_keywords !== false,
    allowAllConstituencies: user.allow_all_constituencies !== false,
    profiles: asArray(user.allowed_profiles),
    keywords: asArray(user.allowed_keywords),
    constituencies: asArray(user.allowed_constituencies)
  };
};

/**
 * Profile ids in this tenant the user was NOT given.
 *
 * Filtering on the denied set rather than the allowed one is what makes the
 * "no link recorded" case fall through: a record whose source_id is missing
 * satisfies `$nin` automatically, with no extra clause.
 */
const deniedProfileIds = async (req, allowed) => {
  const allowedSet = new Set(allowed);
  const sources = await Source.find({ tenant_id: req.tenantId }, { id: 1 }).lean();
  return sources.map((s) => s.id).filter((id) => id && !allowedSet.has(id));
};

/** Keyword text for the assigned ids — alerts store both the id and the text. */
const allowedKeywordTexts = async (req, allowed) => {
  if (allowed.length === 0) return [];
  const keywords = await Keyword.find({ tenant_id: req.tenantId, id: { $in: allowed } }, { keyword: 1 }).lean();
  return keywords.map((k) => String(k.keyword || '').trim().toLowerCase()).filter(Boolean);
};

/**
 * Mongo clauses to AND into an Alert query. Returns {} when the user is
 * unrestricted, so callers can spread it unconditionally.
 */
const alertScopeFilter = async (req) => {
  // Memoized per request: a single page load hits the list and the stats
  // builder, and neither should repeat the source/keyword lookups.
  if (req.__alertScopeFilter) return req.__alertScopeFilter;

  const scope = scopeFor(req.user);
  if (scope.unscoped) return (req.__alertScopeFilter = {});

  const clauses = [];

  if (!scope.allowAllProfiles) {
    const denied = await deniedProfileIds(req, scope.profiles);
    // Nothing is denied when the user happens to hold every profile.
    if (denied.length > 0) clauses.push({ source_id: { $nin: denied } });
  }

  if (!scope.allowAllKeywords) {
    const texts = await allowedKeywordTexts(req, scope.keywords);
    clauses.push({
      $or: [
        // Linked to a keyword the user holds — by id or by the stored text.
        { 'matched_keywords.keyword_id': { $in: scope.keywords } },
        ...(texts.length > 0 ? [{ matched_keywords_normalized: { $in: texts } }] : []),
        // Or carries no keyword link at all, which nobody is scoped out of.
        { matched_keywords: { $size: 0 } },
        { matched_keywords: { $exists: false } }
      ]
    });
  }

  const filter = clauses.length === 0
    ? {}
    : (clauses.length === 1 ? clauses[0] : { $and: clauses });
  return (req.__alertScopeFilter = filter);
};

/* ── Constituency scope ─────────────────────────────────────────────────────
 *
 * A tenant's geography is a list of assembly segments: one for an MLA tenant,
 * ~17 for an MP tenant, ~68 for a state party. Giving a user a subset of those
 * seats is what "this officer handles Mandi" means, and it narrows every screen
 * that is keyed on geography.
 *
 * The same lenient rule applies as above, for the same reason: a mention whose
 * text names no place is tagged with an empty constituency, and hiding those
 * would empty the screen for everyone assigned a seat.
 */

/**
 * The tagger writes back the configured spelling, so an exact match is normally
 * enough — but a hand-entered or re-imported record can differ in case, and a
 * $nin miss silently *grants* access. The variants cost nothing and close that.
 */
const nameVariants = (seat) => {
  const raw = String(seat.name || '').trim();
  if (!raw) return [];
  return [...new Set([raw, raw.toLowerCase(), raw.toUpperCase()])];
};

/**
 * The tenant's own seats, intersected with what the user was assigned.
 *
 * Resolved against the tenant rather than trusted from the user document, so an
 * assignment left behind by a geography change (the super admin moving a tenant
 * from Mandi to Hamirpur) cannot grant a seat the tenant no longer holds.
 */
const constituencyScopeFor = async (req) => {
  if (req.__constituencyScope) return req.__constituencyScope;

  const scope = scopeFor(req.user);
  const geo = await resolveTenantGeo(req.tenantId);
  const tenantSeats = geo.constituencies || [];

  // Unrestricted also covers a tenant with no geography configured at all —
  // there is nothing to divide, so nothing to enforce.
  if (scope.unscoped || scope.allowAllConstituencies || tenantSeats.length === 0) {
    return (req.__constituencyScope = {
      unrestricted: true,
      names: tenantSeats.map((c) => c.name),
      keys: new Set(tenantSeats.map((c) => c.key)),
      deniedNames: [],
      districts: geo.districts || [],
      districtKeys: new Set((geo.districts || []).map((d) => d.key))
    });
  }

  const assignedKeys = new Set(scope.constituencies.map(normalizeConstituencyKey).filter(Boolean));
  const allowed = tenantSeats.filter((c) => assignedKeys.has(c.key));
  const denied = tenantSeats.filter((c) => !assignedKeys.has(c.key));

  // Districts follow from the seats — a user who holds two Mandi segments covers
  // Mandi, and the district-level screens narrow to exactly that. When the
  // segments carry no district (older tenant configs stored bare AC names), fall
  // back to the tenant's own list rather than leaving the user with none, which
  // would blank the district screens instead of narrowing them.
  const districtNames = new Set(allowed.map((c) => c.district).filter(Boolean));
  const matched = (geo.districts || []).filter((d) => districtNames.has(d.name));
  const districts = matched.length > 0 ? matched : (geo.districts || []);

  return (req.__constituencyScope = {
    unrestricted: false,
    names: allowed.map((c) => c.name),
    keys: new Set(allowed.map((c) => c.key)),
    // Matching on the denied set is what lets an untagged record through.
    deniedNames: denied.flatMap(nameVariants),
    districts,
    districtKeys: new Set(districts.map((d) => d.key))
  });
};

/**
 * Clause for any collection carrying `detected_location` — grievances and news
 * both do. Returns {} for an unrestricted user.
 */
const constituencyMatch = async (req, path = 'detected_location.constituency') => {
  const cons = await constituencyScopeFor(req);
  if (cons.unrestricted || cons.deniedNames.length === 0) return {};
  return { [path]: { $nin: cons.deniedNames } };
};

/**
 * Mongo clauses to AND into a Grievance query.
 *
 * Profiles and constituencies: a grievance records no monitoring keyword, so a
 * keyword scope has nothing here to match against and is deliberately not
 * applied.
 */
const grievanceScopeFilter = async (req) => {
  if (req.__grievanceScopeFilter) return req.__grievanceScopeFilter;

  const scope = scopeFor(req.user);
  if (scope.unscoped) return (req.__grievanceScopeFilter = {});

  const filter = {};

  if (!scope.allowAllProfiles) {
    // Assigned ids may name a Source or a GrievanceSource; only the latter can
    // match here, and an unmatched id is simply inert.
    const allowedSet = new Set(scope.profiles);
    const GrievanceSource = require('../models/GrievanceSource');
    const sources = await GrievanceSource.find({ tenant_id: req.tenantId }, { id: 1 }).lean();
    const denied = sources.map((s) => s.id).filter((id) => id && !allowedSet.has(id));
    if (denied.length > 0) filter.grievance_source_id = { $nin: denied };
  }

  Object.assign(filter, await constituencyMatch(req));

  return (req.__grievanceScopeFilter = filter);
};

/**
 * A short, stable signature of a user's scope, for cache keys.
 *
 * Both list endpoints cache per tenant + query. Without this in the key, the
 * first user to load a page would populate a cache entry that a differently
 * scoped user then reads — handing them records they were never granted. This
 * is the difference between a filter and a leak, so it is not optional.
 */
const scopeCacheKey = (user) => {
  const scope = scopeFor(user);
  if (scope.unscoped || (scope.allowAllProfiles && scope.allowAllKeywords && scope.allowAllConstituencies)) {
    return 'all';
  }
  const profiles = scope.allowAllProfiles ? 'all' : [...scope.profiles].sort().join(',');
  const keywords = scope.allowAllKeywords ? 'all' : [...scope.keywords].sort().join(',');
  const seats = scope.allowAllConstituencies ? 'all' : [...scope.constituencies].sort().join(',');
  return `p:${profiles}|k:${keywords}|c:${seats}`;
};

/* ── Authorship scope ───────────────────────────────────────────────────────
 *
 * Separate from the assignment-based scopes above, and role-based rather than
 * per-user: on Search History, Events and Viral Content a sub-user sees only
 * what they themselves created. An admin sees the whole tenant's.
 */

/** Admins (and superadmins) see every record; everyone else sees their own. */
const canSeeAllRecords = async (req) => {
  if (isUnscoped(req.user)) return true;
  const roleService = require('./roleService');
  // req.baseRole is resolved by `protect`; fall back for callers without it.
  const base = req.baseRole || (await roleService.resolveBaseRole(req.tenantId, req.user?.role));
  return base === roleService.ADMIN;
};

/**
 * Clause restricting a collection to the records this user created, or {} for a
 * user who may see them all.
 *
 * `fields` names the authorship columns to try. They hold an email or a user id
 * depending on when the record was written, so both candidate values are matched
 * against every field rather than assuming one shape.
 *
 * A display name is deliberately NOT an identity here: two users can share one,
 * and matching on it would show each of them the other's records.
 */
const ownRecordsFilter = async (req, fields = ['created_by']) => {
  if (await canSeeAllRecords(req)) return {};

  const identities = [req.user?.id, req.user?.email].filter(Boolean);
  // No usable identity would otherwise produce a filter matching everything —
  // match nothing instead, which is the safe direction.
  if (identities.length === 0) return { _id: null };

  const or = fields.map((field) => ({ [field]: { $in: identities } }));
  return or.length === 1 ? or[0] : { $or: or };
};

module.exports = {
  isUnscoped,
  scopeFor,
  alertScopeFilter,
  grievanceScopeFilter,
  constituencyScopeFor,
  constituencyMatch,
  canSeeAllRecords,
  ownRecordsFilter,
  scopeCacheKey
};
