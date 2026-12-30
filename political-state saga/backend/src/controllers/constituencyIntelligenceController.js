/**
 * constituencyIntelligenceController
 * ─────────────────────────────────────────────────────────────────────
 * "Constituency War Room" — party-strategist intelligence across every
 * assembly constituency the tenant monitors.
 *
 * Aggregates the existing Grievance collection (ingested social mentions +
 * citizen grievances) BY CONSTITUENCY to produce a ranked, filterable view of:
 *   • neutral public sentiment per seat (positive/negative/neutral)
 *   • grievance volume & negative-mention pressure
 *   • the top civic issues being raised
 *
 * The seat roster comes from the tenant's own configured geography
 * (location_config.assembly_segments — see services/tenantGeoService), so it
 * covers both tenant types: a 'political' tenant sees the ACs inside its
 * single seat, a 'state' tenant sees every AC in its state. Candidate identity
 * is layered on from the tenant's own Candidate collection where one exists.
 *
 * Sentiment here is NEUTRAL per-constituency (analysis.sentiment), i.e.
 * about the seat/MLA on their own merits — NOT the party-relative score.
 */

const Grievance = require('../models/Grievance');
const Candidate = require('../models/Candidate');
const { withTenant } = require('../utils/tenantFilter');
const { sentimentAccumulators, readBucket } = require('../utils/stanceAggregation');
const cacheService = require('../services/cacheService');
const { resolveTenantGeo } = require('../services/tenantGeoService');
const { grievanceGate, applyGate } = require('../config/displayGate');
const {
  normalizeConstituencyKey,
  classifyIssues,
  ISSUE_CATEGORIES,
} = require('../services/mlaReferenceService');
const {
  constituencyScopeFor,
  constituencyMatch,
  filterCandidates,
  scopeCacheKey,
} = require('../services/userScopeService');

/* Seat names routinely carry a reservation suffix — "Karsog (SC)" — that the
 * location tagger usually omits when writing detected_location.constituency.
 * Match on the base name with the suffix optional, and escape it either way so
 * the parentheses are not read as a regex group (which would match nothing). */
const escapeRegex = (v) => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const seatNameMatch = (name) => {
  const base = String(name || '').replace(/\([^)]*\)/g, '').trim();
  return new RegExp(`^${escapeRegex(base)}(\\s*\\([^)]*\\))?$`, 'i');
};

/**
 * Tenant's own candidates, indexed by normalized constituency key.
 *
 * Narrowed to whoever the requesting user was assigned, which is what makes the
 * dashboard's Statewide Leader Sentiment board show one sub-user their two
 * candidates and another the whole roster — the board is one row per candidate,
 * so filtering here filters the widget.
 */
const loadCandidates = async (req) => {
  // A deactivated candidate (e.g. a seat holder removed from the roster) is not listed.
  const all = await Candidate.find(withTenant(req, { is_active: { $ne: false } })).lean();
  const candidates = await filterCandidates(req, all);
  const byKey = new Map();
  for (const c of candidates) {
    const key = normalizeConstituencyKey(c.constituency?.selected_constituency || '');
    if (key && !byKey.has(key)) byKey.set(key, c);
  }
  return { candidates, byKey };
};

const loadCandidatesByKey = async (req) => (await loadCandidates(req)).byKey;

/**
 * Every assembly-constituency key a candidate's seat covers.
 *
 * Grievances are ALWAYS tagged with the assembly segment they were detected in —
 * never a PC name and never the state name. So looking a candidate up by their
 * `selected_constituency` alone finds nothing for anyone above AC level:
 *   • MLA/MLC/minister (level 'ac') → their one segment. Already worked.
 *   • MP (level 'pc')              → the segments the PC owns, stored on the doc.
 *   • CM (level 'state')           → every AC in the tenant's state. Stored
 *     empty on purpose (inlining 68 ACs with villages would bloat the doc), so
 *     it is expanded here against the tenant's own geography.
 */
const seatKeysForCandidate = (candidate, geo) => {
  const c = candidate?.constituency || {};
  if (c.constituency_level === 'state') {
    return geo.constituencies.map((s) => s.key).filter(Boolean);
  }
  const fromSegments = (Array.isArray(c.assembly_segments) ? c.assembly_segments : [])
    .map((s) => normalizeConstituencyKey(typeof s === 'string' ? s : s?.name))
    .filter(Boolean);
  if (fromSegments.length) return [...new Set(fromSegments)];

  const own = normalizeConstituencyKey(c.selected_constituency || '');
  return own ? [own] : [];
};

/* Sum per-seat aggregation rows across every key a candidate covers. */
const sumStats = (keys, statsByKey) => {
  const acc = { total: 0, positive: 0, negative: 0, neutral: 0, high_priority: 0 };
  for (const key of keys) {
    const s = statsByKey.get(key);
    if (!s) continue;
    acc.total += s.total || 0;
    acc.positive += s.positive || 0;
    acc.negative += s.negative || 0;
    acc.neutral += s.neutral || 0;
    acc.high_priority += s.high_priority || 0;
  }
  return acc;
};

const identityOf = (candidate, rulingParty) => (candidate
  ? {
      name: candidate.name || null,
      party: candidate.party_name || null,
      alliance: candidate.party_name && rulingParty && candidate.party_name === rulingParty ? 'Ruling' : 'Opposition',
      criminalCases: candidate.criminal_cases ?? null,
      education: candidate.education ?? null,
      assets: candidate.assets ?? null,
    }
  : { name: null, party: null, alliance: null, criminalCases: null, education: null, assets: null });

// The client's party is "Ruling" only when it holds office (political_config.
// client_in_power, which the roster editor writes for both tenant types).
const rulingPartyOf = (geo) => {
  const t = geo.tenant || {};
  if (t.political_config && t.political_config.client_in_power === false) return null;
  return t.state_config?.party_name || t.political_config?.party_name || null;
};

/**
 * Resolves an inbound seat param against the tenant's configured geography so
 * the canonical spelling (and its district) is used for matching, falling back
 * to the raw name for tenants with no assembly segments configured.
 */
const resolveSeat = async (req, rawConstituency) => {
  const decoded = decodeURIComponent(rawConstituency || '');
  const key = normalizeConstituencyKey(decoded);
  const geo = await resolveTenantGeo(req.tenantId);
  const match = geo.constituencies.find((c) => c.key === key);
  return { key, name: match?.name || decoded, district: match?.district || '', geo };
};

/* ─── caching ─────────────────────────────────────────────────────────
 * Every seat aggregation here is a pure function of (tenant, window), so
 * results are cached under a tenant-scoped key for a short TTL — matching the
 * `geo:` convention in geoIntelController. Keys are prefixed `consint:` so
 * grievanceController's invalidateGrievanceCaches() can drop them wholesale
 * when new grievances land. Only the aggregation is cached; presentation
 * concerns (filter/sort/limit) are applied per request on the cached rows.
 */
const CACHE_TTL = 60;

const cached = async (key, ttl, compute) => {
  const hit = await cacheService.get(key);
  if (hit) return hit;
  const value = await compute();
  await cacheService.set(key, value, ttl);
  return value;
};

const winKey = (days) => `days=${Number(days) > 0 ? Number(days) : 'all'}`;

/* ─── helpers ─────────────────────────────────────────────────────── */

const normSeat = (s) => String(s || '')
  .toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Build the `detected_location.constituency` filter for a requested seat.
 *
 * Grievances are always tagged with the ASSEMBLY SEGMENT they were detected in.
 * A Parliamentary constituency is not itself a tag value, so matching a PC by
 * name would find nothing — expand it to the assembly segments the tenant's
 * location_config says it owns. Assembly-level seats keep the exact-name match.
 */
const buildSeatFilter = (req, seatName) => {
  const cfg = req.tenant?.location_config || {};
  const ownSeat = cfg.selected_constituency || cfg.region_name || '';
  const rawSegments = Array.isArray(cfg.assembly_segments) ? cfg.assembly_segments : [];
  const segments = rawSegments
    .map((s) => (typeof s === 'string' ? s : s?.name))
    .filter(Boolean);

  const isOwnSeat = ownSeat && normSeat(ownSeat) === normSeat(seatName);

  // The tenant's own seat: match every assembly segment it owns. Covers a PC
  // (many segments), a statewide seat (every AC) and an MLA seat (one) alike.
  // seatNameMatch keeps the "(SC)" suffix optional, which the tagger omits.
  if (isOwnSeat && segments.length) {
    return { $in: segments.map(seatNameMatch) };
  }

  /**
   * ANY Lok Sabha seat, not just the tenant's own: expand it to the assembly
   * segments `location_config` says sit inside it.
   *
   * Before `assembly_segments[].lok_sabha` was carried through from the map,
   * only the branch above could do this, and only for the one PC a tenant was
   * onboarded on. A statewide tenant asking for any OTHER PC fell through to
   * the exact-name match below, which can never hit: the tagger writes the
   * ASSEMBLY segment into `detected_location.constituency`, never the PC, so
   * the query returned an empty result rather than that PC's numbers.
   */
  const inPc = rawSegments
    .filter((s) => s && typeof s === 'object' && s.lok_sabha && normSeat(s.lok_sabha) === normSeat(seatName))
    .map((s) => s.name)
    .filter(Boolean);
  if (inPc.length) return { $in: inPc.map(seatNameMatch) };

  // Any other seat: match that one constituency by name. resolveSeat has already
  // canonicalised the spelling against the tenant's own geography.
  return seatNameMatch(seatName);
};

const buildBaseMatch = async (req, days) => {
  const match = {
    is_active: true,
    'detected_location.constituency': { $exists: true, $nin: [null, ''] },
  };
  const windowDays = Number(days);
  if (Number.isFinite(windowDays) && windowDays > 0) {
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    match.post_date = { $gte: since };
  }
  // The requesting user's assigned seats. Under $and because it targets the same
  // field as the "is tagged" test above, which would otherwise replace it.
  const userMatch = await constituencyMatch(req);
  if (Object.keys(userMatch).length > 0) match.$and = [userMatch];
  // A post Mentions still hides, because it has not been analysed yet, is not counted here either.
  return withTenant(req, applyGate(match, grievanceGate()));
};

/**
 * Reject a seat the requesting user was not assigned.
 *
 * The seat endpoints are addressed by name, so without this a scoped user could
 * simply type another constituency into the URL and read its intelligence.
 */
const seatOutOfScope = async (req, seat) => {
  const scope = await constituencyScopeFor(req);
  return !scope.unrestricted && !scope.keys.has(seat.key);
};

// Sentiment index in [-100, 100]: net positivity share.
const sentimentIndex = (pos, neg, total) =>
  total > 0 ? Math.round(((pos - neg) / total) * 100) : 0;

const SENTIMENT_BUCKET = (idx, total) => {
  if (total === 0) return 'no_data';
  if (idx <= -25) return 'critical';
  if (idx < 0) return 'negative';
  if (idx < 25) return 'mixed';
  return 'positive';
};

/* ─── GET /api/constituency-intel/leaderboard ─────────────────────────
 * Ranked list of every constituency with sentiment + grievance pressure.
 * Query: ?party=TDP&alliance=NDA&district=GUNTUR&sort=negative|volume|index
 *        &order=asc|desc&days=30&limit=200
 */
const getLeaderboard = async (req, res) => {
  try {
    const { party, alliance, district, lok_sabha: lokSabha, sort = 'negative', order, days, limit } = req.query;

    // Two callers want two different rosters from the same aggregation:
    //   'candidates' (default) — one row per tracked candidate. What the
    //     dashboard's Statewide Leader Sentiment and the compare picker show,
    //     and the historical behaviour of this endpoint.
    //   'seats' — one row per assembly constituency the tenant monitors, from
    //     its own location_config. Needed by Geo Intel's Constituency Explorer,
    //     which must list every seat: a single-politician tenant has no
    //     Candidate records at all, so a candidate roster leaves it empty.
    // Defaulting to 'candidates' keeps every pre-existing caller unchanged.
    const rosterMode = String(req.query.roster || '').toLowerCase() === 'seats' ? 'seats' : 'candidates';

    // Cached on (tenant, window, roster) only — the rows are identical whatever
    // the caller asks to filter/sort by, so every sort order and every seat
    // click on the tab shares a single computation.
    // v3: rows gained position/constituency_level/seats_covered and now sum a
    // candidate's stats across every segment their seat covers.
    // v4: rows gained lok_sabha, and `?lok_sabha=` FILTERS on it — a cached v3
    // payload has no such field, so without the bump that filter would drop
    // every row for a full TTL and read as "this PC has no seats".
    let rows = await cached(`consint:leaderboard:v4:tenant=${req.tenantId}:scope=${scopeCacheKey(req)}:${winKey(days)}:${rosterMode}`, CACHE_TTL, async () => {
      const agg = await Grievance.aggregate([
        { $match: await buildBaseMatch(req, days) },
        {
          $group: {
            _id: '$detected_location.constituency',
            total: { $sum: 1 },
            positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
            negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
            neutral: { $sum: { $cond: [{ $in: ['$analysis.sentiment', ['neutral', 'moderate']] }, 1, 0] } },
            high_priority: {
              $sum: { $cond: [{ $in: ['$complaint.priority', ['high', 'critical']] }, 1, 0] },
            },
          },
        },
      ]);

      // Index aggregation results by normalized constituency key.
      const statsByKey = new Map();
      for (const row of agg) {
        statsByKey.set(normalizeConstituencyKey(row._id), row);
      }

      const [geo, { candidates, byKey: candidatesByKey }, userSeats] = await Promise.all([
        resolveTenantGeo(req.tenantId),
        loadCandidates(req),
        constituencyScopeFor(req),
      ]);
      const rulingParty = rulingPartyOf(geo);

      // The seats this REQUEST may list: the tenant's geography narrowed to the
      // user's assignment. Taken from the scope rather than from geo directly —
      // the roster is a visible list, not just an aggregation input, so a user
      // assigned five seats must be offered five, not all 68 with the other 63
      // reading "NO DATA".
      const visibleSeats = userSeats.unrestricted
        ? geo.constituencies
        : geo.constituencies.filter((s) => userSeats.keys.has(s.key));

      // The same narrowing has to reach seatKeysForCandidate: a statewide
      // candidate (a CM) expands to "every AC in the tenant's geography", which
      // for a scoped user must mean every AC THEY hold — otherwise their row
      // sums mentions from seats they cannot open.
      const scopedGeo = userSeats.unrestricted ? geo : { ...geo, constituencies: visibleSeats };

      // 'seats': every constituency the tenant monitors, so a seat with no
      // mentions (and no candidate) still appears. Tenants with no configured
      // geography fall back to whatever seats the data itself contains.
      // 'candidates': one row per tracked candidate, resolving each to its
      // configured seat so the row carries the canonical name and district.
      const roster = rosterMode === 'seats'
        ? (visibleSeats.length
          ? visibleSeats
          // Data-derived fallback only for an UNRESTRICTED caller. A restricted
          // user whose assignment matches no configured seat gets nothing, not
          // whatever seats happen to appear in the data.
          : (userSeats.unrestricted
            ? agg.map((r) => ({ key: normalizeConstituencyKey(r._id), name: r._id, district: '', lokSabha: '' }))
            : []))
        : candidates.map((c) => {
          const rawName = c.constituency?.selected_constituency || '';
          const key = normalizeConstituencyKey(rawName);
          const seat = geo.constituencies.find((s) => s.key === key);
          return {
            key,
            name: seat?.name || rawName,
            district: seat?.district || '',
            lokSabha: seat?.lokSabha || '',
            candidate: c,
            // An MP's or CM's mentions live under their assembly segments, not
            // under their own seat name — aggregate over all of them.
            statKeys: seatKeysForCandidate(c, scopedGeo),
          };
        });

      return roster.map((seat) => {
        const stat = sumStats(seat.statKeys || [seat.key], statsByKey);
        // In 'candidates' mode the row IS a candidate, so use it directly —
        // a candidate with no configured seat has no key to look up by.
        const cand = seat.candidate || candidatesByKey.get(seat.key);
        const identity = identityOf(cand, rulingParty);
        const total = stat.total || 0;
        const idx = sentimentIndex(stat.positive, stat.negative, total);
        const level = cand?.constituency?.constituency_level || 'ac';
        return {
          constituency: seat.name,
          key: seat.key,
          district: seat.district || null,
          // The parent Lok Sabha, derived from location_config — null, never a
          // guess, for a tenant onboarded before the PC was carried through.
          lok_sabha: seat.lokSabha || null,
          // Lets the dashboard pin leadership and open a statewide leader on
          // their own seat rather than on the state as a whole.
          position: cand?.position || null,
          constituency_level: level,
          home_constituency: cand?.constituency?.home_constituency || null,
          // How many seats this row's numbers span (1 for an MLA, 17 for an MP,
          // every AC for a CM) — the UI labels the figure with it.
          seats_covered: (seat.statKeys || [seat.key]).filter(Boolean).length,
          mla: identity.name,
          party: identity.party,
          alliance: identity.alliance,
          criminalCases: identity.criminalCases,
          grievances: total,
          positive: stat.positive || 0,
          negative: stat.negative || 0,
          neutral: stat.neutral || 0,
          high_priority: stat.high_priority || 0,
          negative_share: total > 0 ? Math.round((stat.negative / total) * 100) : 0,
          sentiment_index: idx,
          bucket: SENTIMENT_BUCKET(idx, total),
        };
      });
    });

    // Filters
    if (district) rows = rows.filter((r) => normalizeConstituencyKey(r.district) === normalizeConstituencyKey(district));
    // Roll the board up to one parliamentary seat. Drops rows with no PC rather
    // than keeping them: an unplaced seat is not evidence it belongs to the PC
    // that was asked for.
    if (lokSabha) rows = rows.filter((r) => r.lok_sabha && normalizeConstituencyKey(r.lok_sabha) === normalizeConstituencyKey(lokSabha));
    if (party) rows = rows.filter((r) => String(r.party).toUpperCase() === String(party).toUpperCase());
    if (alliance) rows = rows.filter((r) => String(r.alliance).toUpperCase() === String(alliance).toUpperCase());

    // Sorting
    const dir = order === 'asc' ? 1 : -1;
    const sorters = {
      negative: (a, b) => (a.negative - b.negative) || (a.negative_share - b.negative_share),
      volume: (a, b) => a.grievances - b.grievances,
      index: (a, b) => a.sentiment_index - b.sentiment_index,
      priority: (a, b) => a.high_priority - b.high_priority,
    };
    const sorter = sorters[sort] || sorters.negative;
    rows.sort((a, b) => sorter(a, b) * dir);

    const max = Number(limit);
    if (Number.isFinite(max) && max > 0) rows = rows.slice(0, max);

    return res.json({
      success: true,
      count: rows.length,
      window_days: Number(days) || null,
      sort,
      order: order === 'asc' ? 'asc' : 'desc',
      data: rows,
    });
  } catch (err) {
    console.error('[constituencyIntel] leaderboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build leaderboard' });
  }
};

/* ─── GET /api/constituency-intel/summary ─────────────────────────────
 * State-level rollup: party-wise sentiment, hotspot count, top issues.
 */
const getSummary = async (req, res) => {
  try {
    const { days } = req.query;
    const cacheKey = `consint:summary:v1:tenant=${req.tenantId}:scope=${scopeCacheKey(req)}:${winKey(days)}`;
    const hit = await cacheService.get(cacheKey);
    if (hit) return res.json(hit);
    const baseMatch = await buildBaseMatch(req, days);

    const [byParty, totals, recentNeg] = await Promise.all([
      // Party-wise sentiment via constituency join done in JS below.
      Grievance.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: '$detected_location.constituency',
            positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
            negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
            total: { $sum: 1 },
          },
        },
      ]),
      Grievance.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
            negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
            neutral: { $sum: { $cond: [{ $in: ['$analysis.sentiment', ['neutral', 'moderate']] }, 1, 0] } },
          },
        },
      ]),
      // Sample of recent negative grievance text for statewide issue trends.
      Grievance.find({ ...baseMatch, 'analysis.sentiment': 'negative' })
        .select('content.text analysis.category')
        .sort({ post_date: -1 })
        .limit(1500)
        .lean(),
    ]);

    // Party-wise rollup (join constituency → the tenant's own candidate).
    const candidatesByKey = await loadCandidatesByKey(req);
    const partyAgg = {};
    let hotspots = 0;
    for (const row of byParty) {
      const party = candidatesByKey.get(normalizeConstituencyKey(row._id))?.party_name || 'UNKNOWN';
      if (!partyAgg[party]) partyAgg[party] = { party, seats: 0, grievances: 0, positive: 0, negative: 0 };
      partyAgg[party].seats += 1;
      partyAgg[party].grievances += row.total;
      partyAgg[party].positive += row.positive;
      partyAgg[party].negative += row.negative;
      const idx = sentimentIndex(row.positive, row.negative, row.total);
      if (row.total >= 5 && idx <= -25) hotspots += 1;
    }
    const partyBreakdown = Object.values(partyAgg).map((p) => ({
      ...p,
      sentiment_index: sentimentIndex(p.positive, p.negative, p.grievances),
    })).sort((a, b) => b.grievances - a.grievances);

    // Statewide top issues from recent negative sample.
    const issueCounts = Object.fromEntries(ISSUE_CATEGORIES.map((c) => [c, 0]));
    for (const g of recentNeg) {
      for (const cat of classifyIssues(g?.content?.text)) issueCounts[cat] += 1;
    }
    const topIssues = Object.entries(issueCounts)
      .filter(([, n]) => n > 0)
      .map(([issue, count]) => ({ issue, count }))
      .sort((a, b) => b.count - a.count);

    const t = totals[0] || { total: 0, positive: 0, negative: 0, neutral: 0 };

    const payload = {
      success: true,
      window_days: Number(days) || null,
      totals: {
        ...t,
        sentiment_index: sentimentIndex(t.positive, t.negative, t.total),
        constituencies_with_data: byParty.length,
        hotspots,
      },
      party_breakdown: partyBreakdown,
      top_issues: topIssues,
    };
    await cacheService.set(cacheKey, payload, CACHE_TTL);
    return res.json(payload);
  } catch (err) {
    console.error('[constituencyIntel] summary error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build summary' });
  }
};

/* ─── GET /api/constituency-intel/:constituency ───────────────────────
 * Per-seat detail: MLA bio + neutral sentiment + top issues +
 * recent negative mentions (evidence).
 */
const getConstituencyDetail = async (req, res) => {
  try {
    const { constituency } = req.params;
    const { days } = req.query;
    const seat = await resolveSeat(req, constituency);
    if (await seatOutOfScope(req, seat)) {
      return res.status(404).json({ success: false, message: 'Constituency not found' });
    }
    const cacheKey = `consint:detail:v1:tenant=${req.tenantId}:${seat.key}:${winKey(days)}`;
    const hit = await cacheService.get(cacheKey);
    if (hit) return res.json(hit);
    const candidate = (await loadCandidatesByKey(req)).get(seat.key) || null;

    const baseMatch = {
      ...(await buildBaseMatch(req, days)),
      // seat.name is the canonical spelling resolved against the tenant's own
      // geography; buildSeatFilter then expands a whole seat (PC / statewide)
      // into the assembly segments grievances are actually tagged with.
      'detected_location.constituency': buildSeatFilter(req, seat.name),
    };

    const [counts, recent] = await Promise.all([
      Grievance.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
            negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
            neutral: { $sum: { $cond: [{ $in: ['$analysis.sentiment', ['neutral', 'moderate']] }, 1, 0] } },
            high_priority: { $sum: { $cond: [{ $in: ['$complaint.priority', ['high', 'critical']] }, 1, 0] } },
          },
        },
      ]),
      Grievance.find(baseMatch)
        .select('content.text analysis.sentiment posted_by.handle posted_by.display_name platform post_date tweet_id')
        .sort({ post_date: -1 })
        .limit(400)
        .lean(),
    ]);

    const c = counts[0] || { total: 0, positive: 0, negative: 0, neutral: 0, high_priority: 0 };

    // Top issues from this seat's grievance text.
    const issueCounts = Object.fromEntries(ISSUE_CATEGORIES.map((cat) => [cat, 0]));
    for (const g of recent) {
      for (const cat of classifyIssues(g?.content?.text)) issueCounts[cat] += 1;
    }
    const topIssues = Object.entries(issueCounts)
      .filter(([, n]) => n > 0)
      .map(([issue, count]) => ({ issue, count }))
      .sort((a, b) => b.count - a.count);

    const recentNegative = recent
      .filter((g) => g?.analysis?.sentiment === 'negative')
      .slice(0, 15)
      .map((g) => ({
        text: g?.content?.text || '',
        handle: g?.posted_by?.handle || null,
        display_name: g?.posted_by?.display_name || null,
        platform: g.platform,
        post_date: g.post_date,
        tweet_id: g.tweet_id,
      }));

    const payload = {
      success: true,
      window_days: Number(days) || null,
      constituency: seat.name,
      district: seat.district || null,
      mla: { constituency: seat.name, ...identityOf(candidate, rulingPartyOf(seat.geo)) },
      sentiment: {
        ...c,
        sentiment_index: sentimentIndex(c.positive, c.negative, c.total),
        bucket: SENTIMENT_BUCKET(sentimentIndex(c.positive, c.negative, c.total), c.total),
      },
      top_issues: topIssues,
      recent_negative: recentNegative,
    };
    await cacheService.set(cacheKey, payload, CACHE_TTL);
    return res.json(payload);
  } catch (err) {
    console.error('[constituencyIntel] detail error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build constituency detail' });
  }
};

/* ─── GET /api/constituency-intel/:constituency/narrative ─────────────
 * Social-media narrative intelligence for one seat: platform-wide sentiment,
 * conversation-volume trend, platform mix, trending topics/hashtags,
 * top influencers, narrative themes, and rule-based insights.
 * All figures are aggregated from the Grievance collection (ingested social
 * mentions) scoped to this constituency — real, not illustrative.
 */
const getConstituencyNarrative = async (req, res) => {
  try {
    const { constituency } = req.params;
    const { days } = req.query;
    const seat = await resolveSeat(req, constituency);
    if (await seatOutOfScope(req, seat)) {
      return res.status(404).json({ success: false, message: 'Constituency not found' });
    }
    const cacheKey = `consint:narrative:v1:tenant=${req.tenantId}:${seat.key}:${winKey(days)}`;
    const hit = await cacheService.get(cacheKey);
    if (hit) return res.json(hit);
    const candidate = (await loadCandidatesByKey(req)).get(seat.key) || null;

    const windowDays = Number(days) > 0 ? Number(days) : 30;
    const since = new Date(Date.now() - windowDays * 86400000);
    const prevSince = new Date(Date.now() - 2 * windowDays * 86400000);
    const constFilter = buildSeatFilter(req, seat.name);

    const baseMatch = withTenant(req, { is_active: true, 'detected_location.constituency': constFilter, post_date: { $gte: since } });
    const prevMatch = withTenant(req, { is_active: true, 'detected_location.constituency': constFilter, post_date: { $gte: prevSince, $lt: since } });

    // Tone counts unchanged; client-relative + per-stance counts added beside them.
    const sentimentGroup = { _id: null, ...sentimentAccumulators() };

    const [curAgg, prevAgg, volume, platforms, influencers, recent] = await Promise.all([
      Grievance.aggregate([{ $match: baseMatch }, { $group: sentimentGroup }]),
      Grievance.aggregate([{ $match: prevMatch }, { $group: sentimentGroup }]),
      Grievance.aggregate([
        { $match: baseMatch },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$post_date' } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Grievance.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$platform', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Grievance.aggregate([
        { $match: { ...baseMatch, 'posted_by.handle': { $nin: [null, ''] } } },
        {
          $group: {
            _id: '$posted_by.handle',
            display_name: { $first: '$posted_by.display_name' },
            followers: { $max: '$posted_by.follower_count' },
            verified: { $max: { $cond: ['$posted_by.is_verified', 1, 0] } },
            posts: { $sum: 1 },
            reach: { $sum: '$engagement.views' },
          },
        },
        { $sort: { followers: -1, reach: -1 } },
        { $limit: 8 },
      ]),
      Grievance.find(baseMatch)
        .select('content.text analysis.category analysis.grievance_type analysis.sentiment')
        .sort({ post_date: -1 })
        .limit(600)
        .lean(),
    ]);

    const cur = curAgg[0] || { total: 0, positive: 0, negative: 0, neutral: 0 };
    const prev = prevAgg[0] || { total: 0, positive: 0, negative: 0, neutral: 0 };
    // Same rows read client-relatively. `cur`/`prev` above stay tone-based so
    // every number already on screen keeps its meaning.
    const curClient = readBucket(curAgg[0] || {});
    const prevClient = readBucket(prevAgg[0] || {});
    const pct = (n, t) => (t > 0 ? Math.round((n / t) * 100) : 0);
    // Sentiment score 0-100 (positive weight 1, neutral 0.5).
    const scoreOf = (s) => (s.total > 0 ? Math.round(((s.positive + 0.5 * s.neutral) / s.total) * 100) : 0);
    const curScore = scoreOf(cur);
    const prevScore = scoreOf(prev);

    // Topics: merge classified categories + extracted hashtags.
    const topicCounts = {};
    const hashtagCounts = {};
    const HASHTAG_RE = /#[\wऀ-ॿఀ-౿]+/g;
    const bySentimentCat = { positive: {}, negative: {}, neutral: {} };
    for (const g of recent) {
      const cat = g?.analysis?.grievance_type || g?.analysis?.category;
      if (cat) topicCounts[cat] = (topicCounts[cat] || 0) + 1;
      const sent = g?.analysis?.sentiment === 'negative' ? 'negative'
        : g?.analysis?.sentiment === 'positive' ? 'positive' : 'neutral';
      if (cat) bySentimentCat[sent][cat] = (bySentimentCat[sent][cat] || 0) + 1;
      const text = g?.content?.text || '';
      const tags = text.match(HASHTAG_RE) || [];
      for (const t of tags) {
        const k = t.toLowerCase();
        hashtagCounts[k] = (hashtagCounts[k] || 0) + 1;
      }
    }
    const topList = (obj, n) => Object.entries(obj).map(([k, v]) => ({ name: k, count: v })).sort((a, b) => b.count - a.count).slice(0, n);
    const topTopics = topList(topicCounts, 6);
    const trendingHashtags = topList(hashtagCounts, 6);
    const topCatOf = (sent) => topList(bySentimentCat[sent], 1)[0] || null;

    const PLATFORM_LABELS = { x: 'X (Twitter)', twitter: 'X (Twitter)', facebook: 'Facebook', youtube: 'YouTube', instagram: 'Instagram', whatsapp: 'WhatsApp' };
    const platformMix = platforms.map((p) => ({
      platform: p._id || 'unknown',
      label: PLATFORM_LABELS[p._id] || (p._id || 'Unknown'),
      count: p.count,
      pct: pct(p.count, cur.total),
    }));

    // Rule-based (non-LLM) insights derived from the real aggregates.
    const insights = [];
    if (topTopics.length) insights.push(`Top conversation drivers: ${topTopics.slice(0, 3).map((t) => t.name).join(', ')}.`);
    if (cur.total > 0) {
      const delta = curScore - prevScore;
      if (delta !== 0) insights.push(`Sentiment score ${delta > 0 ? 'up' : 'down'} ${Math.abs(delta)} pts vs previous ${windowDays}d (now ${curScore}/100).`);
    }
    if (platformMix.length) insights.push(`Most conversation on ${platformMix[0].label} (${platformMix[0].pct}%).`);
    const negTop = topCatOf('negative');
    if (negTop && pct(cur.negative, cur.total) >= 25) insights.push(`Elevated negative sentiment — “${negTop.name}” is the main driver; consider a response.`);
    // Client-relative line, stated only when enough of this window was actually
    // scored for the client. Below that, the number is mostly legacy tone
    // wearing a client label, and saying it would mislead.
    if (curClient.coverage.client_relative_pct >= 60 && curClient.total > 0) {
      const adversePct = pct(curClient.client.negative, curClient.total);
      const favourPct = pct(curClient.client.positive, curClient.total);
      if (adversePct >= 25) insights.push(`${adversePct}% of this conversation reads as adverse to you (${favourPct}% favourable).`);
    }
    if (cur.total === 0) insights.push('No social mentions detected for this constituency in the selected window.');

    const payload = {
      success: true,
      constituency: seat.name,
      district: seat.district || null,
      mla: candidate ? identityOf(candidate, rulingPartyOf(seat.geo)) : null,
      window_days: windowDays,
      sentiment: {
        total: cur.total,
        positive: cur.positive, negative: cur.negative, neutral: cur.neutral,
        positive_pct: pct(cur.positive, cur.total),
        negative_pct: pct(cur.negative, cur.total),
        neutral_pct: pct(cur.neutral, cur.total),
        score: curScore,
        score_change: curScore - prevScore,
      },
      // Effect on THIS client, which is a different question from the tone
      // above. `coverage` says how much of the window was genuinely scored
      // client-relatively vs falling back to legacy tone.
      client_sentiment: {
        total: curClient.total,
        positive: curClient.client.positive,
        negative: curClient.client.negative,
        neutral: curClient.client.neutral,
        positive_pct: pct(curClient.client.positive, curClient.total),
        negative_pct: pct(curClient.client.negative, curClient.total),
        neutral_pct: pct(curClient.client.neutral, curClient.total),
        previous_negative_pct: pct(prevClient.client.negative, prevClient.total),
        stance: curClient.stance,
        coverage: curClient.coverage,
      },
      volume_trend: volume.map((v) => ({ date: v._id, count: v.count })),
      platforms: platformMix,
      top_topics: topTopics,
      trending_hashtags: trendingHashtags,
      narratives: {
        positive: topCatOf('positive'),
        negative: topCatOf('negative'),
        neutral: topCatOf('neutral'),
      },
      top_influencers: influencers.map((i) => ({
        handle: i._id,
        display_name: i.display_name || i._id,
        followers: i.followers || 0,
        verified: !!i.verified,
        posts: i.posts,
        reach: i.reach || 0,
      })),
      ai_insights: insights,
    };
    await cacheService.set(cacheKey, payload, CACHE_TTL);
    return res.json(payload);
  } catch (err) {
    console.error('[constituencyIntel] narrative error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build narrative intelligence' });
  }
};

/* ─── internal: full analytics bundle for ONE seat (tenant-scoped) ────
 * Mirrors the exact aggregations that power the detail + narrative
 * endpoints, packaged into a single object so the head-to-head compare
 * endpoint can fetch two seats in one request. Every figure is derived
 * live from THIS tenant's Grievance collection (withTenant) — nothing
 * illustrative and never cross-tenant.
 */
const analyzeSeat = async (req, rawConstituency, days) => {
  // The canonical seat name comes from the tenant's own configured geography,
  // used ONLY to match grievances (detected_location.constituency).
  const seat = await resolveSeat(req, rawConstituency);
  // Same gate as the detail endpoints — the compare view takes seat names too.
  if (await seatOutOfScope(req, seat)) return null;
  const cacheKey = `consint:seat:v1:tenant=${req.tenantId}:${seat.key}:${winKey(days)}`;
  const hit = await cacheService.get(cacheKey);
  if (hit) return hit;
  const constName = seat.name;

  // Candidate identity comes from THIS tenant's own Candidate collection, so the
  // head-to-head shows the tenant's own leaders and one tenant can never
  // surface another tenant's candidate data.
  const candidate = await Candidate.findOne(withTenant(req, {
    'constituency.selected_constituency': seatNameMatch(constName),
  })).lean();
  const identity = identityOf(candidate, rulingPartyOf(seat.geo));

  const windowDays = Number(days) > 0 ? Number(days) : 90;
  const since = new Date(Date.now() - windowDays * 86400000);
  const prevSince = new Date(Date.now() - 2 * windowDays * 86400000);
  const constFilter = seatNameMatch(constName);

  const baseMatch = withTenant(req, { is_active: true, 'detected_location.constituency': constFilter, post_date: { $gte: since } });
  const prevMatch = withTenant(req, { is_active: true, 'detected_location.constituency': constFilter, post_date: { $gte: prevSince, $lt: since } });

  const countsGroup = {
    _id: null,
    total: { $sum: 1 },
    positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
    negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
    neutral: { $sum: { $cond: [{ $in: ['$analysis.sentiment', ['neutral', 'moderate']] }, 1, 0] } },
    high_priority: { $sum: { $cond: [{ $in: ['$complaint.priority', ['high', 'critical']] }, 1, 0] } },
    reach: { $sum: '$engagement.views' },
  };

  const [curAgg, prevAgg, volume, platforms, influencers, recent] = await Promise.all([
    Grievance.aggregate([{ $match: baseMatch }, { $group: countsGroup }]),
    Grievance.aggregate([{ $match: prevMatch }, { $group: countsGroup }]),
    Grievance.aggregate([
      { $match: baseMatch },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$post_date' } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Grievance.aggregate([
      { $match: baseMatch },
      { $group: { _id: '$platform', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Grievance.aggregate([
      { $match: { ...baseMatch, 'posted_by.handle': { $nin: [null, ''] } } },
      {
        $group: {
          _id: '$posted_by.handle',
          display_name: { $first: '$posted_by.display_name' },
          followers: { $max: '$posted_by.follower_count' },
          verified: { $max: { $cond: ['$posted_by.is_verified', 1, 0] } },
          posts: { $sum: 1 },
          reach: { $sum: '$engagement.views' },
        },
      },
      { $sort: { followers: -1, reach: -1 } },
      { $limit: 6 },
    ]),
    Grievance.find(baseMatch)
      .select('content.text analysis.category analysis.grievance_type analysis.sentiment')
      .sort({ post_date: -1 })
      .limit(600)
      .lean(),
  ]);

  const cur = curAgg[0] || { total: 0, positive: 0, negative: 0, neutral: 0, high_priority: 0, reach: 0 };
  const prev = prevAgg[0] || { total: 0, positive: 0, negative: 0, neutral: 0 };
  const pct = (n, t) => (t > 0 ? Math.round((n / t) * 100) : 0);
  const idx = sentimentIndex(cur.positive, cur.negative, cur.total);
  // Social sentiment score 0-100 (positive weight 1, neutral 0.5).
  const scoreOf = (s) => (s.total > 0 ? Math.round(((s.positive + 0.5 * s.neutral) / s.total) * 100) : 0);
  const curScore = scoreOf(cur);
  const prevScore = scoreOf(prev);

  // Top civic issues from this seat's grievance text.
  const issueCounts = Object.fromEntries(ISSUE_CATEGORIES.map((c) => [c, 0]));
  const topicCounts = {};
  const hashtagCounts = {};
  const HASHTAG_RE = /#[\wऀ-ॿఀ-౿]+/g;
  for (const g of recent) {
    for (const cat of classifyIssues(g?.content?.text)) issueCounts[cat] += 1;
    const cat = g?.analysis?.grievance_type || g?.analysis?.category;
    if (cat) topicCounts[cat] = (topicCounts[cat] || 0) + 1;
    const tags = (g?.content?.text || '').match(HASHTAG_RE) || [];
    for (const t of tags) {
      const k = t.toLowerCase();
      hashtagCounts[k] = (hashtagCounts[k] || 0) + 1;
    }
  }
  const topList = (obj, n) => Object.entries(obj)
    .map(([k, v]) => ({ name: k, count: v }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);
  const topIssues = Object.entries(issueCounts)
    .filter(([, n]) => n > 0)
    .map(([issue, count]) => ({ issue, count }))
    .sort((a, b) => b.count - a.count);

  const PLATFORM_LABELS = { x: 'X (Twitter)', twitter: 'X (Twitter)', facebook: 'Facebook', youtube: 'YouTube', instagram: 'Instagram', whatsapp: 'WhatsApp', rss: 'Web Articles' };
  const platformMix = platforms.map((p) => ({
    platform: p._id || 'unknown',
    label: PLATFORM_LABELS[p._id] || (p._id || 'Unknown'),
    count: p.count,
    pct: pct(p.count, cur.total),
  }));

  const bundle = {
    constituency: constName,
    key: normalizeConstituencyKey(constName),
    mla: identity,
    window_days: windowDays,
    sentiment: {
      total: cur.total,
      positive: cur.positive,
      negative: cur.negative,
      neutral: cur.neutral,
      high_priority: cur.high_priority,
      reach: cur.reach || 0,
      positive_pct: pct(cur.positive, cur.total),
      negative_pct: pct(cur.negative, cur.total),
      neutral_pct: pct(cur.neutral, cur.total),
      sentiment_index: idx,
      bucket: SENTIMENT_BUCKET(idx, cur.total),
      score: curScore,
      score_change: curScore - prevScore,
    },
    top_issues: topIssues,
    top_topics: topList(topicCounts, 6),
    trending_hashtags: topList(hashtagCounts, 6),
    volume_trend: volume.map((v) => ({ date: v._id, count: v.count })),
    platforms: platformMix,
    top_influencers: influencers.map((i) => ({
      handle: i._id,
      display_name: i.display_name || i._id,
      followers: i.followers || 0,
      verified: !!i.verified,
      posts: i.posts,
      reach: i.reach || 0,
    })),
    // political-state has no ECI voter-profile service; the compare UI renders
    // the 2024 vote-share / win-margin tiles as "—" when this is null.
    voter: null,
  };
  await cacheService.set(cacheKey, bundle, CACHE_TTL);
  return bundle;
};

/* ─── GET /api/constituency-intel/compare ─────────────────────────────
 * Head-to-head comparison of two constituencies/candidates.
 * Query: ?a=Mangalagiri&b=Kuppam&days=90
 * Returns each seat's full analytics bundle plus a computed, per-metric
 * "who's ahead" head-to-head and an overall verdict. All aggregates are
 * tenant-scoped via analyzeSeat → withTenant.
 */
const getComparison = async (req, res) => {
  try {
    const { a, b, days } = req.query;
    if (!a || !b) {
      return res.status(400).json({ success: false, message: 'Both ?a and ?b constituencies are required' });
    }
    const decodedA = decodeURIComponent(a);
    const decodedB = decodeURIComponent(b);
    if (normalizeConstituencyKey(decodedA) === normalizeConstituencyKey(decodedB)) {
      return res.status(400).json({ success: false, message: 'Pick two different constituencies to compare' });
    }

    const [seatA, seatB] = await Promise.all([
      analyzeSeat(req, decodedA, days),
      analyzeSeat(req, decodedB, days),
    ]);
    // analyzeSeat returns null for a seat this user was not assigned.
    if (!seatA || !seatB) {
      return res.status(404).json({ success: false, message: 'Constituency not found' });
    }

    // Per-metric head-to-head. dir = 'higher' means a bigger value wins.
    const metricDefs = [
      { key: 'sentiment_index', label: 'Sentiment Index', dir: 'higher', a: seatA.sentiment.sentiment_index, b: seatB.sentiment.sentiment_index, unit: '' },
      { key: 'positive_pct', label: 'Positive Share', dir: 'higher', a: seatA.sentiment.positive_pct, b: seatB.sentiment.positive_pct, unit: '%' },
      { key: 'negative_pct', label: 'Negative Share', dir: 'lower', a: seatA.sentiment.negative_pct, b: seatB.sentiment.negative_pct, unit: '%' },
      { key: 'score', label: 'Social Sentiment Score', dir: 'higher', a: seatA.sentiment.score, b: seatB.sentiment.score, unit: '/100' },
      { key: 'total', label: 'Conversation Volume', dir: 'higher', a: seatA.sentiment.total, b: seatB.sentiment.total, unit: '' },
      { key: 'reach', label: 'Total Reach', dir: 'higher', a: seatA.sentiment.reach, b: seatB.sentiment.reach, unit: '' },
      { key: 'high_priority', label: 'High-Priority Grievances', dir: 'lower', a: seatA.sentiment.high_priority, b: seatB.sentiment.high_priority, unit: '' },
      { key: 'criminalCases', label: 'Clean Record (fewer cases)', dir: 'lower', a: seatA.mla.criminalCases, b: seatB.mla.criminalCases, unit: '' },
    ];

    let aWins = 0;
    let bWins = 0;
    const head_to_head = metricDefs.map((m) => {
      const av = Number.isFinite(Number(m.a)) ? Number(m.a) : null;
      const bv = Number.isFinite(Number(m.b)) ? Number(m.b) : null;
      let winner = 'tie';
      if (av != null && bv != null && av !== bv) {
        const aBetter = m.dir === 'higher' ? av > bv : av < bv;
        winner = aBetter ? 'a' : 'b';
      } else if (av != null && bv == null) {
        winner = 'a';
      } else if (bv != null && av == null) {
        winner = 'b';
      }
      // Only sentiment/reputation metrics count toward the overall verdict;
      // raw volume is buzz, not necessarily "better", so it's shown but neutral.
      const countsToward = m.key !== 'total' && m.key !== 'reach';
      if (countsToward && winner === 'a') aWins += 1;
      if (countsToward && winner === 'b') bWins += 1;
      return { ...m, a: av, b: bv, winner, counts_toward_verdict: countsToward };
    });

    const overall = aWins === bWins ? 'tie' : (aWins > bWins ? 'a' : 'b');

    return res.json({
      success: true,
      window_days: seatA.window_days,
      a: seatA,
      b: seatB,
      head_to_head,
      verdict: { overall, a_wins: aWins, b_wins: bWins },
    });
  } catch (err) {
    console.error('[constituencyIntel] compare error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build comparison' });
  }
};

/** The match a seat's own page uses, for the list its figures link to. */
const seatMatch = async (req, constituency) => buildSeatFilter(req, (await resolveSeat(req, constituency)).name);

module.exports = {
  seatMatch,
  getLeaderboard,
  getSummary,
  getConstituencyDetail,
  getConstituencyNarrative,
  getComparison,
  // Exposed for tests only — buildSeatFilter decides whether a requested name
  // is matched exactly or expanded into the assembly segments of a PC, and
  // getting that wrong returns an empty board rather than an error.
  __private: { buildSeatFilter, normSeat },
};
