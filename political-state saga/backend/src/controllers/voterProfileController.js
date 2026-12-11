/**
 * voterProfileController
 * ─────────────────────────────────────────────────────────────────────
 * Per-constituency voter/booth reference data for a tenant.
 *
 * Unlike the AP.Blura.Saga single-tenant version (which reads static JSON files
 * bundled with the app), this is fully DYNAMIC and TENANT-ISOLATED, and every
 * query is scoped with withTenant(req). One tenant can never read another
 * tenant's (or AP's) voter/booth data.
 *
 * Booth data comes from the Super Admin roll import (Booth collection, keyed by
 * the committed BoothRollImport) — NOT from Candidate.booth_data, because a seat
 * can hold a roll with no candidate record at all. Candidate.booth_data is still
 * read as a fallback so tenants populated before the importer keep working.
 *
 * The payload keeps the exact shape AP serves, so it renders in the same
 * VoterProfilePanel / BoothLevelModal components without any reshaping.
 */

const Candidate = require('../models/Candidate');
const Booth = require('../models/Booth');
const Voter = require('../models/Voter');
const BoothRollImport = require('../models/BoothRollImport');
const Grievance = require('../models/Grievance');
const { resolveTenantSeats } = require('./boothImportController');
const { withTenant } = require('../utils/tenantFilter');

const normalizeConstituencyKey = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// RBAC: scoped users (e.g. a single MLA) can only read their own seat. Defensive
// — if no scope is attached, tenant isolation via withTenant still applies.
const isInScope = (constituency, scope) => {
  if (!scope || scope.canSeeAll) return true;
  return (scope.constituencyKeys || new Set()).has(normalizeConstituencyKey(constituency));
};

// Find THIS tenant's candidate for a constituency — exact (case-insensitive)
// match on the resolved AC name first, then a normalized-key fallback that
// tolerates punctuation/spacing differences between the URL and stored name.
const findTenantCandidate = async (req, decoded) => {
  const exact = await Candidate.findOne(withTenant(req, {
    'constituency.selected_constituency': new RegExp(`^${escapeRegex(decoded)}$`, 'i'),
  })).lean();
  if (exact) return exact;

  const key = normalizeConstituencyKey(decoded);
  const all = await Candidate.find(withTenant(req, {
    'constituency.selected_constituency': { $nin: [null, ''] },
  })).select('name party_name constituency voter_profile booth_data').lean();
  return all.find((c) => normalizeConstituencyKey(c.constituency?.selected_constituency) === key) || null;
};

/**
 * Which of the tenant's seats does a URL name refer to?
 *
 * `:constituency` is one of the tenant's assembly constituencies, OR an AREA
 * name — a state-party tenant opens /mla/HIMACHAL PRADESH, an MP-seat tenant
 * opens /mla/HAMIRPUR. Anything that isn't a seat is treated as "the whole
 * tenant area" and fans out across every AC inside it.
 *
 * RBAC only rejects when a SPECIFIC seat was named; an area request is instead
 * narrowed to the seats the caller may see.
 */
const resolveRequestedSeats = async (req, decoded) => {
  const wantedKey = normalizeConstituencyKey(decoded);
  const scope = await resolveTenantSeats(req.tenantId);
  const matches = (s) =>
    s.constituency_key === wantedKey || normalizeConstituencyKey(s.constituency) === wantedKey;

  const asked = scope.seats.filter(matches);
  const isSingleSeat = asked.length > 0;
  return {
    scope,
    isSingleSeat,
    forbidden: isSingleSeat && !isInScope(decoded, req.scope),
    seats: (isSingleSeat ? asked : scope.seats).filter((s) => isInScope(s.constituency, req.scope)),
  };
};

/**
 * Committed rolls for `seats`, grouped by constituency_key, newest year first.
 *
 * Rolls are retained per YEAR, so a seat can hold several (2024 and 2025 side by
 * side). `year` picks one; without it the newest is used. Rolls imported before
 * roll_year existed carry null and sort last.
 */
const committedRollsFor = async (req, seats, year) => {
  const rolls = seats.length
    ? await BoothRollImport.find(
        withTenant(req, {
          status: 'committed',
          constituency_key: { $in: seats.map((s) => s.constituency_key) },
        })
      )
        .select('id constituency_key roll_year roll_label expected_parts committed_at')
        .sort({ roll_year: -1, committed_at: -1 })
        .lean()
    : [];

  const wanted = Number(year);
  const useYear = Number.isInteger(wanted) ? wanted : null;

  const all = new Map();   // key -> every retained roll, newest first
  const byKey = new Map(); // key -> the one selected
  for (const r of rolls) {
    if (!all.has(r.constituency_key)) all.set(r.constituency_key, []);
    all.get(r.constituency_key).push(r);

    const matches = useYear === null || r.roll_year === useYear;
    if (matches && !byKey.has(r.constituency_key)) byKey.set(r.constituency_key, r);
  }
  return { byKey, all };
};

/* Distinct years across a set of seats, newest first. Drives the year picker. */
const yearsFrom = (all) => {
  const seen = new Set();
  for (const list of all.values()) for (const r of list) seen.add(r.roll_year ?? null);
  return [...seen].sort((a, b) => (b ?? 0) - (a ?? 0));
};

/**
 * Elector totals derived from the uploaded roll, for tenants that have no
 * hand-curated Candidate.voter_profile. The booth summary rows already carry
 * the ECI gender split, so a seat that has a roll never has to show blanks.
 *
 * On an AREA request this sums every seat inside the area that HAS a roll —
 * `seats_counted` / `seats_total` tell the UI how much of the area that covers
 * so the figure is never read as the complete state.
 */
const deriveProfileFromRoll = async (req, decoded, year) => {
  const { scope, isSingleSeat, forbidden, seats } = await resolveRequestedSeats(req, decoded);
  if (forbidden || !seats.length) return null;

  const { byKey: rollByKey, all } = await committedRollsFor(req, seats, year);
  if (!rollByKey.size) return null;

  const [agg] = await Booth.aggregate([
    { $match: withTenant(req, { import_id: { $in: [...rollByKey.values()].map((r) => r.id) } }) },
    {
      $group: {
        _id: null,
        electors_total: { $sum: '$electors_total' },
        electors_male: { $sum: '$electors_male' },
        electors_female: { $sum: '$electors_female' },
        electors_third_gender: { $sum: '$electors_third_gender' },
        electors_unclassified: { $sum: '$electors_unclassified' },
        booths: { $sum: 1 },
      },
    },
  ]);
  if (!agg || !agg.electors_total) return null;

  const counted = seats.filter((s) => rollByKey.has(s.constituency_key));
  const name = isSingleSeat ? counted[0].constituency : (scope.scope || decoded);
  const selectedRolls = counted.map((s) => rollByKey.get(s.constituency_key));
  const rollYears = [...new Set(selectedRolls.map((r) => r.roll_year ?? null))];

  return {
    constituency: name,
    key: normalizeConstituencyKey(name),
    // Which electoral roll these figures are. null on rolls imported before the
    // year was captured — surfaced as "year not recorded" rather than guessed.
    roll_year: rollYears.length === 1 ? rollYears[0] : null,
    roll_label: selectedRolls.length === 1 ? (selectedRolls[0].roll_label || '') : '',
    available_years: yearsFrom(all),
    electors_total: agg.electors_total,
    electors_male: agg.electors_male,
    electors_female: agg.electors_female,
    // Third gender and unresolved-gender records stay SEPARATE buckets: the ECI
    // export leaves gender blank on some rows, and folding those into the
    // third-gender figure would inflate it.
    electors_other: agg.electors_third_gender,
    electors_unclassified: agg.electors_unclassified,
    // Not derivable from an electoral roll — it carries no caste/religion/
    // occupation/income fields. Left empty so the UI keeps saying "pending"
    // rather than implying we have data we don't.
    religion_pct: {},
    caste_pct: {},
    occupational_split: {},
    socio_economic: null,
    source: 'booth_roll',
    booths: agg.booths,
    seats_counted: counted.length,
    seats_total: seats.length,
    area: isSingleSeat ? null : (scope.scope || decoded),
  };
};

/* GET /api/voter-profiles/:constituency — full profile for one seat (tenant). */
const getVoterProfile = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    if (!isInScope(decoded, req.scope)) {
      return res.status(403).json({ success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' });
    }
    const cand = await findTenantCandidate(req, decoded);
    if (cand && cand.voter_profile) {
      // A hand-curated profile wins — it carries caste/religion/socio-economic
      // fields the roll cannot supply. Guarantee the constituency/key fields the
      // UI keys on, without overwriting anything the tenant already stored.
      return res.json({
        success: true,
        data: {
          ...cand.voter_profile,
          constituency: cand.voter_profile.constituency || cand.constituency?.selected_constituency || decoded,
          key: cand.voter_profile.key || normalizeConstituencyKey(cand.constituency?.selected_constituency || decoded),
        },
      });
    }

    const derived = await deriveProfileFromRoll(req, decoded, req.query.year);
    if (derived) return res.json({ success: true, data: derived });

    return res.status(404).json({ success: false, message: `No voter profile found for "${decoded}"` });
  } catch (err) {
    console.error('[voterProfile] detail error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load voter profile' });
  }
};

/* Fallback for tenants whose booth data predates the Super Admin importer and
 * still lives inline on the Candidate document. */
const legacyBoothData = async (req, decoded) => {
  const cand = await findTenantCandidate(req, decoded);
  const booths = Array.isArray(cand?.booth_data?.booths) ? cand.booth_data.booths : [];
  if (!booths.length) return null;
  const name = cand.constituency?.selected_constituency || decoded;
  return {
    constituency: name,
    key: normalizeConstituencyKey(name),
    seats: [],
    selected_seat: name,
    booths,
    coverage: {
      collected: booths.length,
      total_booths: cand.booth_data.total_booths || booths.length,
      pct: 100,
    },
  };
};

/* GET /api/voter-profiles/:constituency/booths[?ac=<seat>]
 *
 * A roll is always stored per ASSEMBLY constituency (ECI part numbers are
 * AC-scoped), but this route is also hit with an AREA name — a state-party
 * tenant opens /mla/HIMACHAL PRADESH, an MP-seat tenant opens /mla/HAMIRPUR.
 * So `:constituency` is matched against the tenant's own seats first; anything
 * that isn't one of them is treated as "the whole tenant area" and fans out
 * across every AC inside it that holds a roll.
 *
 * Only ONE seat's booths ride in the response (a state tenant could have 68
 * rolls ≈ 20k rows). `seats[]` lists the rest so the UI can offer a picker and
 * come back with ?ac=. 404 when nothing in scope has a roll yet.             */
const getBoothLevelData = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');

    const { scope, isSingleSeat, forbidden, seats: candidates } =
      await resolveRequestedSeats(req, decoded);
    if (forbidden) {
      return res.status(403).json({ success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' });
    }

    const { byKey: rollByKey, all } = await committedRollsFor(req, candidates, req.query.year);

    if (!rollByKey.size) {
      const legacy = await legacyBoothData(req, decoded);
      if (legacy) return res.json({ success: true, scope: 'ac', ...legacy });
      return res.status(404).json({ success: false, message: `No booth-level data collected for "${decoded}" yet` });
    }

    // Per-seat totals for the picker, in one aggregation rather than one query
    // per seat.
    const importIds = [...rollByKey.values()].map((r) => r.id);
    const agg = await Booth.aggregate([
      // withTenant so a missing req.tenantId fails closed here too, exactly as
      // it does on the find() below.
      { $match: withTenant(req, { import_id: { $in: importIds } }) },
      { $group: { _id: '$import_id', booths: { $sum: 1 }, electors: { $sum: '$electors_total' } } },
    ]);
    const statsByImport = new Map(agg.map((r) => [r._id, r]));

    const seats = candidates
      .filter((s) => rollByKey.has(s.constituency_key))
      .map((s) => {
        const roll = rollByKey.get(s.constituency_key);
        const st = statsByImport.get(roll.id) || {};
        return {
          constituency: s.constituency,
          constituency_key: s.constituency_key,
          district: s.district,
          ac_no: s.ac_no,
          booths: st.booths || 0,
          total_booths: (roll.expected_parts || []).length || st.booths || 0,
          electors: st.electors || 0,
          imported_at: roll.committed_at,
          roll_year: roll.roll_year ?? null,
          // Every year retained for this seat, so the UI can offer a year switch
          // per seat rather than only across the area.
          years: (all.get(s.constituency_key) || []).map((r) => r.roll_year ?? null),
        };
      });

    const askedAc = normalizeConstituencyKey(req.query.ac || '');
    const selected =
      seats.find((s) => s.constituency_key === askedAc || normalizeConstituencyKey(s.constituency) === askedAc)
      || seats[0];

    const roll = rollByKey.get(selected.constituency_key);
    const booths = await Booth.find(withTenant(req, { import_id: roll.id }))
      .select('-_id part locality polling_station electors_male electors_female electors_total electors_third_gender electors_unclassified voter_count')
      .sort({ part: 1 })
      .lean();

    return res.json({
      success: true,
      // 'area' means `seats` holds more than the one being shown, so the UI
      // should render a seat picker.
      scope: isSingleSeat ? 'ac' : 'area',
      area: isSingleSeat ? selected.constituency : (scope.scope || decoded),
      constituency: selected.constituency,
      key: selected.constituency_key,
      seats,
      selected_seat: selected.constituency,
      // Which roll is on screen, and what else is retained for this area.
      roll_year: roll.roll_year ?? null,
      roll_label: roll.roll_label || '',
      available_years: yearsFrom(all),
      booths,
      coverage: {
        collected: booths.length,
        total_booths: selected.total_booths,
        pct: selected.total_booths > 0 ? Math.round((booths.length / selected.total_booths) * 100) : 0,
      },
    });
  } catch (err) {
    console.error('[voterProfile] booth-level error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load booth-level data' });
  }
};

/* GET /api/voter-profiles/:constituency/booths/compare?from=2024&to=2025[&ac=]
 *
 * Year-over-year diff of one seat's roll. Two levels, because they cost very
 * different amounts:
 *   • booth deltas + demographics — read from the ~250 Booth summary rows, cheap.
 *   • voter churn (added / removed) — needs both years' voter_id sets, ~440k
 *     rows, so it is only projected on voter_id and only for ONE seat.
 * Blank voter_ids are excluded from churn: the ECI export leaves thousands
 * empty, and they would otherwise all collide into a single false "match".   */
const compareBoothYears = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      return res.status(400).json({ success: false, message: 'from and to must be years, e.g. ?from=2024&to=2025' });
    }
    if (from === to) {
      return res.status(400).json({ success: false, message: 'from and to must be different years' });
    }

    const { forbidden, seats } = await resolveRequestedSeats(req, decoded);
    if (forbidden) {
      return res.status(403).json({ success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' });
    }

    // A comparison is per seat — pick it the same way the booth view does.
    const askedAc = normalizeConstituencyKey(req.query.ac || '');
    const { byKey: fromRolls } = await committedRollsFor(req, seats, from);
    const { byKey: toRolls } = await committedRollsFor(req, seats, to);

    const seat =
      seats.find((s) => (s.constituency_key === askedAc || normalizeConstituencyKey(s.constituency) === askedAc)
        && fromRolls.has(s.constituency_key) && toRolls.has(s.constituency_key))
      || seats.find((s) => fromRolls.has(s.constituency_key) && toRolls.has(s.constituency_key));

    if (!seat) {
      return res.status(404).json({
        success: false,
        message: `No seat in this area holds a roll for both ${from} and ${to}.`,
      });
    }

    const a = fromRolls.get(seat.constituency_key);
    const b = toRolls.get(seat.constituency_key);

    const [boothsA, boothsB] = await Promise.all([
      Booth.find(withTenant(req, { import_id: a.id }))
        .select('-_id part locality electors_male electors_female electors_total electors_third_gender electors_unclassified')
        .lean(),
      Booth.find(withTenant(req, { import_id: b.id }))
        .select('-_id part locality electors_male electors_female electors_total electors_third_gender electors_unclassified')
        .lean(),
    ]);

    const sum = (rows) => rows.reduce((acc, r) => ({
      booths: acc.booths + 1,
      electors_total: acc.electors_total + (r.electors_total || 0),
      electors_male: acc.electors_male + (r.electors_male || 0),
      electors_female: acc.electors_female + (r.electors_female || 0),
      electors_third_gender: acc.electors_third_gender + (r.electors_third_gender || 0),
      electors_unclassified: acc.electors_unclassified + (r.electors_unclassified || 0),
    }), { booths: 0, electors_total: 0, electors_male: 0, electors_female: 0, electors_third_gender: 0, electors_unclassified: 0 });

    const totalsA = sum(boothsA);
    const totalsB = sum(boothsB);

    // Per-part delta. Parts present in only one year are real changes (booths
    // get added, merged or renumbered between revisions), so they are reported
    // rather than dropped.
    const mapA = new Map(boothsA.map((r) => [r.part, r]));
    const mapB = new Map(boothsB.map((r) => [r.part, r]));
    const parts = [...new Set([...mapA.keys(), ...mapB.keys()])].sort((x, y) => x - y);
    const boothDeltas = parts.map((part) => {
      const x = mapA.get(part);
      const y = mapB.get(part);
      return {
        part,
        locality: y?.locality || x?.locality || '',
        status: !x ? 'added' : !y ? 'removed' : 'present',
        from_total: x?.electors_total ?? null,
        to_total: y?.electors_total ?? null,
        delta: (y?.electors_total ?? 0) - (x?.electors_total ?? 0),
      };
    });

    // Voter churn — only voter_id is projected, and only for this one seat.
    const [idsA, idsB] = await Promise.all([
      Voter.find(withTenant(req, { import_id: a.id, voter_id: { $nin: ['', null] } })).select('-_id voter_id').lean(),
      Voter.find(withTenant(req, { import_id: b.id, voter_id: { $nin: ['', null] } })).select('-_id voter_id').lean(),
    ]);
    const setA = new Set(idsA.map((v) => v.voter_id));
    const setB = new Set(idsB.map((v) => v.voter_id));
    let added = 0; let removed = 0;
    for (const id of setB) if (!setA.has(id)) added += 1;
    for (const id of setA) if (!setB.has(id)) removed += 1;

    return res.json({
      success: true,
      constituency: seat.constituency,
      key: seat.constituency_key,
      from: { roll_year: a.roll_year ?? null, roll_label: a.roll_label || '', totals: totalsA },
      to: { roll_year: b.roll_year ?? null, roll_label: b.roll_label || '', totals: totalsB },
      change: {
        electors_total: totalsB.electors_total - totalsA.electors_total,
        electors_male: totalsB.electors_male - totalsA.electors_male,
        electors_female: totalsB.electors_female - totalsA.electors_female,
        booths: totalsB.booths - totalsA.booths,
        pct: totalsA.electors_total
          ? Number((((totalsB.electors_total - totalsA.electors_total) / totalsA.electors_total) * 100).toFixed(2))
          : null,
      },
      voter_churn: {
        added,
        removed,
        net: added - removed,
        // Distinct, non-blank ids actually compared. Lower than the roll's row
        // count because the ECI export leaves thousands of voter_ids blank and
        // repeats others — neither can be matched across years, so churn is a
        // floor, not an exact figure.
        compared_from: setA.size,
        compared_to: setB.size,
        rows_from: idsA.length,
        rows_to: idsB.length,
      },
      booth_deltas: boothDeltas,
    });
  } catch (err) {
    console.error('[voterProfile] compare error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to compare booth rolls' });
  }
};

/* GET /api/voter-profiles — this tenant's candidates that have a profile. */
const listVoterProfiles = async (req, res) => {
  try {
    const cands = await Candidate.find(withTenant(req, { voter_profile: { $ne: null } }))
      .select('name party_name constituency voter_profile booth_data')
      .lean();
    const data = cands
      .filter((c) => isInScope(c.constituency?.selected_constituency, req.scope))
      .map((c) => ({
        constituency: c.constituency?.selected_constituency || null,
        key: normalizeConstituencyKey(c.constituency?.selected_constituency || ''),
        mla_name: c.name,
        party: c.party_name,
        electors_total: c.voter_profile?.electors_total ?? null,
        has_booths: Array.isArray(c.booth_data?.booths) && c.booth_data.booths.length > 0,
      }));
    return res.json({ success: true, count: data.length, data });
  } catch (err) {
    console.error('[voterProfile] list error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to list voter profiles' });
  }
};

/**
 * Resolve a BOOTH-level request to exactly ONE seat.
 *
 * `:constituency` may name an AREA (a whole state, a PC) rather than a seat —
 * `getBoothLevelData` handles that by falling back to `seats[0]` and telling the
 * UI to render a seat picker. A booth request cannot do the same: part 42 exists
 * in every seat, so silently picking the first one would answer with a DIFFERENT
 * seat's booth and look entirely plausible. An area request must therefore name
 * the seat in `?ac=`.
 *
 * Returns { error: {status, body} } or { seat, roll, all }.
 */
const resolveBoothRequest = async (req, decoded) => {
  const { isSingleSeat, forbidden, seats } = await resolveRequestedSeats(req, decoded);
  if (forbidden) {
    return { error: { status: 403, body: { success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' } } };
  }

  const askedAc = normalizeConstituencyKey(req.query.ac || '');
  let seat;
  if (isSingleSeat) {
    [seat] = seats;
  } else if (askedAc) {
    seat = seats.find((x) => x.constituency_key === askedAc || normalizeConstituencyKey(x.constituency) === askedAc);
    if (!seat) {
      return { error: { status: 404, body: { success: false, message: `"${req.query.ac}" is not a constituency you can see in "${decoded}"` } } };
    }
  } else {
    return {
      error: {
        status: 400,
        body: {
          success: false,
          code: 'AC_REQUIRED',
          message: `"${decoded}" covers more than one constituency — name one in ?ac= to read a booth`,
          constituencies: seats.map((x) => x.constituency),
        },
      },
    };
  }
  if (!seat) return { error: { status: 404, body: { success: false, message: `No constituency "${decoded}" for this tenant` } } };

  // The SAME roll selection getBoothLevelData uses, so a booth's roster and the
  // metrics shown beside it always come from one roll rather than two years.
  const { byKey, all } = await committedRollsFor(req, [seat], req.query.year);
  const roll = byKey.get(seat.constituency_key);
  if (!roll) {
    return { error: { status: 404, body: { success: false, message: `No committed roll for "${seat.constituency}"${req.query.year ? ` in ${req.query.year}` : ''}` } } };
  }
  return { seat, roll, all };
};

// Stored gender values behind each filter bucket. 'other' also catches
// 'Unknown' so the buckets partition the roll exactly — a voter whose gender the
// ECI export left blank must appear under some filter, not vanish from all four.
const GENDER_FILTER = {
  male: ['Male'],
  female: ['Female'],
  third: ['Third'],
  other: ['Other', 'Unknown'],
};

/* GET /api/voter-profiles/:constituency/booths/:part/voters
 *       ?page&pageSize&search&gender[&ac&year]
 *
 * The electors of one booth, paginated and searchable.
 *
 * The roll has been imported and stored since the booth importer shipped — ~250k
 * rows per seat in `booth_voters` — and nothing served it. `getBoothLevelData`
 * returns the BOOTH rows (part, locality, polling station, elector counts), which
 * is booth metrics, not the roster.
 *
 * Search runs on the `name_lc` / `relation_lc` / `house_no_lc` twins the importer
 * writes, NOT on `$toLower` of the live fields: the latter cannot use an index and
 * would scan the booth on every keystroke.
 */
const getBoothVoters = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    const part = Number(req.params.part);
    if (!Number.isFinite(part)) {
      return res.status(400).json({ success: false, message: 'part must be a number' });
    }

    const resolved = await resolveBoothRequest(req, decoded);
    if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
    const { seat, roll } = resolved;

    const booth = await Booth.findOne(withTenant(req, { import_id: roll.id, part }))
      .select('-_id part locality polling_station electors_male electors_female electors_third_gender electors_unclassified electors_total metrics voter_count')
      .lean();
    if (!booth) {
      return res.status(404).json({ success: false, message: `No booth ${part} in the ${roll.roll_year ?? 'current'} roll for "${seat.constituency}"` });
    }

    // Capped at 200: a booth is ~900 electors and an uncapped pageSize would let
    // one request pull a whole seat's roll through this handler.
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));
    const search = String(req.query.search || '').trim().toLowerCase();
    const genderFilter = String(req.query.gender || '').trim().toLowerCase();

    const filter = withTenant(req, { constituency_key: seat.constituency_key, import_id: roll.id, part });
    if (search) {
      const rx = new RegExp(escapeRegex(search));
      filter.$or = [
        { name_lc: rx },
        { relation_lc: rx },
        { house_no_lc: rx },
        // voter_id is stored upper-case, so it needs its own case-insensitive term.
        { voter_id: new RegExp(escapeRegex(search), 'i') },
      ];
    }
    if (genderFilter && genderFilter !== 'all' && GENDER_FILTER[genderFilter]) {
      filter.gender = { $in: GENDER_FILTER[genderFilter] };
    }

    const [total, voters] = await Promise.all([
      Voter.countDocuments(filter),
      Voter.find(filter)
        .select('-_id sl voter_id name relation house_no age gender')
        .sort({ sl: 1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
    ]);

    const { metrics, voter_count: unfiltered, ...summary } = booth;
    return res.json({
      success: true,
      constituency: seat.constituency,
      key: seat.constituency_key,
      roll_year: roll.roll_year ?? null,
      part,
      summary,
      // Precomputed at import, never recomputed on a read.
      metrics: metrics || null,
      counts: metrics?.counts || null,
      // Both totals, because they answer different questions: how many electors
      // this booth has, and how many the current filter matched. One number
      // labelled 'total' under an active search reads as the booth shrinking.
      total_unfiltered: unfiltered || 0,
      total,
      page,
      pageSize,
      pages: Math.max(1, Math.ceil(total / pageSize)),
      voters,
    });
  } catch (err) {
    console.error('[voterProfile] booth-voters error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load booth voter list' });
  }
};

/**
 * Sentiment + top topics for one grievance $match.
 *
 * The vocabulary and the neutral/moderate union are copied EXACTLY from
 * constituencyIntelligenceController's seat aggregation. A booth sits inside a
 * seat, so if these two counted sentiment differently the booth figures would
 * contradict the seat figures displayed directly above them.
 */
const aggregateBoothSentiment = async (match) => {
  const [sent, topics] = await Promise.all([
    Grievance.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          positive: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'positive'] }, 1, 0] } },
          negative: { $sum: { $cond: [{ $eq: ['$analysis.sentiment', 'negative'] }, 1, 0] } },
          // 'neutral' is canonical; rows written before D1b may carry 'moderate'.
          neutral: { $sum: { $cond: [{ $in: ['$analysis.sentiment', ['neutral', 'moderate']] }, 1, 0] } },
        },
      },
    ]),
    Grievance.aggregate([
      { $match: { ...match, 'analysis.campaign_topic': { $nin: [null, ''] } } },
      { $group: { _id: '$analysis.campaign_topic', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 5 },
    ]),
  ]);
  const row = sent[0] || { total: 0, positive: 0, negative: 0, neutral: 0 };
  return {
    total: row.total || 0,
    positive: row.positive || 0,
    negative: row.negative || 0,
    neutral: row.neutral || 0,
    topics: topics.map((t) => ({ topic: t._id, count: t.count })),
  };
};

/* GET /api/voter-profiles/:constituency/booths/:part/sentiment?days[&ac&year]
 *
 * What people near one booth are saying.
 *
 * There is no booth id on a grievance and there never will be — posts are placed
 * to a CONSTITUENCY (and, where a village matched, a city). So this matches the
 * booth's LOCALITY name against `detected_location.city` and falls back to the
 * whole seat when that finds nothing.
 *
 * `scope` in the response says which of the two actually ran, and it is the most
 * important field here: a seat-wide figure presented as a booth figure is a
 * confident wrong answer, and the two are indistinguishable without it. `none`
 * means the booth has no locality to match on — not that sentiment is neutral.
 */
const getBoothSentiment = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    const part = Number(req.params.part);
    if (!Number.isFinite(part)) {
      return res.status(400).json({ success: false, message: 'part must be a number' });
    }

    const resolved = await resolveBoothRequest(req, decoded);
    if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
    const { seat, roll } = resolved;

    // Summary row only — the voter roll is not touched for a sentiment read.
    const booth = await Booth.findOne(withTenant(req, { import_id: roll.id, part }))
      .select('-_id part locality polling_station electors_total')
      .lean();
    if (!booth) {
      return res.status(404).json({ success: false, message: `No booth ${part} in the ${roll.roll_year ?? 'current'} roll for "${seat.constituency}"` });
    }

    const base = withTenant(req, {
      is_active: true,
      'detected_location.constituency': new RegExp(`^${escapeRegex(seat.constituency)}$`, 'i'),
    });
    const days = Number(req.query.days);
    if (days > 0) base.post_date = { $gte: new Date(Date.now() - days * 86400000) };

    // Tokens of 4+ characters, bracketed qualifiers ('(U)', '(Rural)') dropped.
    // Shorter tokens match half a district: 'KR' or 'New' would pull in posts
    // from everywhere and present them as this booth's.
    const tokens = String(booth.locality || '')
      .replace(/\([^)]*\)/g, ' ')
      .split(/[^A-Za-z0-9]+/)
      .filter((t) => t.length >= 4);

    let scope = 'none';
    let agg = null;
    let matchedOn = '';

    if (tokens.length) {
      const rx = new RegExp(`(^|[^a-z0-9])(${tokens.map(escapeRegex).join('|')})([^a-z0-9]|$)`, 'i');
      const local = await aggregateBoothSentiment({ ...base, 'detected_location.city': { $regex: rx } });
      if (local.total > 0) {
        agg = local;
        scope = 'locality';
        matchedOn = booth.locality;
      }
    }

    if (!agg) {
      // No post mentions this locality. The seat's own figure is still useful,
      // but it is NOT this booth's — hence scope: 'constituency'.
      agg = await aggregateBoothSentiment(base);
      scope = 'constituency';
      matchedOn = seat.constituency;
    }

    return res.json({
      success: true,
      constituency: seat.constituency,
      key: seat.constituency_key,
      roll_year: roll.roll_year ?? null,
      part,
      locality: booth.locality || '',
      polling_station: booth.polling_station || '',
      electors_total: booth.electors_total || 0,
      // Which question was actually answered. Read this before the numbers.
      scope,
      matched_on: matchedOn,
      days: days > 0 ? days : null,
      ...agg,
    });
  } catch (err) {
    console.error('[voterProfile] booth-sentiment error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load booth sentiment' });
  }
};

module.exports = {
  listVoterProfiles,
  getVoterProfile,
  getBoothLevelData,
  compareBoothYears,
  getBoothVoters,
  getBoothSentiment,
};
