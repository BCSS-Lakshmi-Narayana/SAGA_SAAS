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

/**
 * Does this request run without any data scope at all?
 *
 * True for superadmins and for any ADMIN-based role — an administrator runs the
 * tenant, so every assignment below is ignored for them. Enforced here as well
 * as cleared at write time (see rbacController) so an account that was narrowed
 * and later promoted to admin is not left quietly filtered by a restriction
 * nobody can see or remove.
 *
 * `req.baseRole` is resolved by `protect`; the fallback covers callers that
 * build a request by hand.
 */
const isUnscopedRequest = async (req) => {
  if (isUnscoped(req?.user)) return true;
  const roleService = require('./roleService');
  const base = req?.baseRole || (await roleService.resolveBaseRole(req?.tenantId, req?.user?.role));
  return base === roleService.ADMIN;
};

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
      allowAllCandidates: true,
      profiles: [],
      keywords: [],
      constituencies: [],
      candidates: []
    };
  }
  return {
    unscoped: false,
    // Absent on users created before scoping existed — treat as unrestricted.
    allowAllProfiles: user.allow_all_profiles !== false,
    allowAllKeywords: user.allow_all_keywords !== false,
    allowAllConstituencies: user.allow_all_constituencies !== false,
    allowAllCandidates: user.allow_all_candidates !== false,
    profiles: asArray(user.allowed_profiles),
    keywords: asArray(user.allowed_keywords),
    constituencies: asArray(user.allowed_constituencies),
    candidates: asArray(user.allowed_candidates)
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

  if (await isUnscopedRequest(req)) return (req.__alertScopeFilter = {});
  const scope = scopeFor(req.user);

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

  // Seat scope: alerts carry the same detected_location as mentions and news.
  const seat = await constituencyMatch(req);
  if (Object.keys(seat).length > 0) clauses.push(seat);

  // Always under $and: callers Object.assign this into queries that later set
  // their own $or (category, keyword search), which would replace a bare $or.
  const filter = clauses.length === 0 ? {} : { $and: clauses };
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
  if (await isUnscopedRequest(req) || scope.allowAllConstituencies || tenantSeats.length === 0) {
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

  if (await isUnscopedRequest(req)) return (req.__grievanceScopeFilter = {});
  const scope = scopeFor(req.user);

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
const scopeCacheKey = (req) => {
  // Accepts a request (preferred — it carries the resolved base role) or a bare
  // user, so a caller without a request still gets a correct, if coarser, key.
  const user = req?.user || req;
  const scope = scopeFor(user);
  const unrestricted = scope.allowAllProfiles && scope.allowAllKeywords
    && scope.allowAllConstituencies && scope.allowAllCandidates;
  // An admin reads unfiltered whatever is stored on them, so their rows must
  // land in the unrestricted bucket — sharing a key with an identically
  // restricted officer would hand that officer the admin's rows.
  const isAdmin = req?.baseRole === 'admin';
  if (scope.unscoped || isAdmin || unrestricted) return 'all';
  const profiles = scope.allowAllProfiles ? 'all' : [...scope.profiles].sort().join(',');
  const keywords = scope.allowAllKeywords ? 'all' : [...scope.keywords].sort().join(',');
  const seats = scope.allowAllConstituencies ? 'all' : [...scope.constituencies].sort().join(',');
  const cands = scope.allowAllCandidates ? 'all' : [...scope.candidates].sort().join(',');
  return `p:${profiles}|k:${keywords}|c:${seats}|n:${cands}`;
};

/* ── Candidate scope ────────────────────────────────────────────────────────
 *
 * A state party tracks a roster of candidates; a sub-user can be given a subset
 * of it. Unlike the location scopes above this one is EXACT, not lenient: an
 * admin picking two names off a list means those two, so a candidate the user
 * was not given is hidden even if their seat is in scope.
 */

/**
 * Narrow a list of candidate documents to what this user may see.
 *
 * Two independent rules, applied together so each can only narrow further:
 *   • the explicit candidate assignment, exact;
 *   • the constituency assignment, which a candidate passes by holding any seat
 *     the user covers.
 *
 * A statewide candidate (a CM pick, `constituency_level: 'state'`) belongs to no
 * single seat and survives the constituency rule, as does one whose seat is not
 * resolved yet — but neither survives an explicit assignment that omits them.
 */
const filterCandidates = async (req, candidates) => {
  if (await isUnscopedRequest(req)) return candidates;
  const scope = scopeFor(req.user);

  let rows = candidates;

  if (!scope.allowAllCandidates) {
    const allowed = new Set(scope.candidates);
    rows = rows.filter((c) => allowed.has(c.id));
  }

  const cons = await constituencyScopeFor(req);
  if (!cons.unrestricted) {
    rows = rows.filter((c) => {
      const cfg = c.constituency || {};
      if (!cfg.selected_constituency || cfg.constituency_level === 'state') return true;
      // A PC candidate covers several ACs — holding any one of them is enough.
      const segments = (cfg.assembly_segments || []).map((s) => s?.name).filter(Boolean);
      const seats = segments.length > 0 ? segments : [cfg.selected_constituency];
      return seats.some((name) => cons.keys.has(normalizeConstituencyKey(name)));
    });
  }

  return rows;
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

/* ─── MONITORING-INPUT OWNERSHIP (tracker T5.4) ───────────────────────────────
 *
 * "A constituency user owns their own keywords and sources; a flag marks the ones
 * shared party-wide." Keyword and Source both carry `owner_user_id` and
 * `is_party_wide` for this.
 *
 * ── AN UNOWNED ROW IS SHARED, NOT PRIVATE ───────────────────────────────────
 * The single most important rule here. Every keyword and source that exists
 * today was written before ownership existed, so all of them have
 * `owner_user_id: null`. Treating null as "belongs to nobody, so nobody but an
 * admin may see it" would make the entire existing corpus vanish for every
 * scoped user the moment this shipped — the exact failure the User model's
 * `allow_all_*` defaults are written to prevent:
 *
 *     "turning the feature on can never silently take data away from an
 *      account that already worked"
 *
 * So only a row with an EXPLICIT owner is private. Null is shared.
 */

/**
 * Clause restricting monitoring inputs to the ones this user may see:
 * party-wide rows, unowned (pre-ownership) rows, and their own.
 *
 * Returns `{}` for an admin or super admin, who sees everything.
 */
const monitoringOwnershipFilter = async (req) => {
  if (await canSeeAllRecords(req)) return {};

  const identities = [req.user?.id, req.user?.email].filter(Boolean);
  const or = [
    { is_party_wide: true },
    { owner_user_id: null },
    { owner_user_id: { $exists: false } },
  ];
  // A user with no usable identity simply sees the shared set — there is no
  // "their own" to add. Returning a match-nothing filter here would blank the
  // screen instead, which is the wrong direction for a read of shared config.
  if (identities.length) or.push({ owner_user_id: { $in: identities } });

  return { $or: or };
};

/**
 * May this user change this particular keyword / source?
 *
 * An admin may change anything. A scoped user may change only a row they own:
 * a party-wide row is the party's, and an unowned row predates ownership and is
 * therefore shared — letting one constituency user delete either would remove a
 * monitoring input from every other user of the tenant.
 */
const canEditMonitoringInput = async (req, doc) => {
  if (await canSeeAllRecords(req)) return true;
  const owner = doc?.owner_user_id;
  if (!owner) return false;
  return [req.user?.id, req.user?.email].filter(Boolean).includes(owner);
};

/**
 * Ownership fields to stamp on a newly created keyword / source.
 *
 * A scoped user's row becomes theirs. An admin's row is left unowned, which by
 * the rule above means shared — an administrator configuring the tenant is
 * configuring it for everyone, not for themselves.
 *
 * `is_party_wide` is honoured from the body only for an admin: a scoped user
 * must not be able to publish into every other user's monitoring set.
 */
const monitoringOwnershipOnCreate = async (req, body = {}) => {
  if (await canSeeAllRecords(req)) {
    return { owner_user_id: null, is_party_wide: body.is_party_wide === true };
  }
  return { owner_user_id: req.user?.id || req.user?.email || null, is_party_wide: false };
};

/**
 * A stable discriminator for a response cache that now depends on WHO is asking.
 *
 * `getSources` caches its list under a tenant-only key. Once the read is filtered
 * by ownership that key is wrong: the first scoped user to call it would populate
 * the cache with their narrowed list and every later caller, admin included,
 * would be served it. This goes in the key.
 */
const monitoringOwnershipCacheKey = async (req) => (
  (await canSeeAllRecords(req)) ? 'all' : `own=${req.user?.id || req.user?.email || 'anon'}`
);

module.exports = {
  isUnscoped,
  scopeFor,
  alertScopeFilter,
  grievanceScopeFilter,
  constituencyScopeFor,
  constituencyMatch,
  filterCandidates,
  canSeeAllRecords,
  ownRecordsFilter,
  monitoringOwnershipFilter,
  canEditMonitoringInput,
  monitoringOwnershipOnCreate,
  monitoringOwnershipCacheKey,
  scopeCacheKey
};
