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
const BoothRollImport = require('../models/BoothRollImport');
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

/* The live roll for each of `seats`, keyed by constituency_key. commitImport
 * keeps one committed session per seat; newest wins if an older one was ever
 * left behind. */
const committedRollsFor = async (req, seats) => {
  const rolls = seats.length
    ? await BoothRollImport.find(
        withTenant(req, {
          status: 'committed',
          constituency_key: { $in: seats.map((s) => s.constituency_key) },
        })
      )
        .select('id constituency_key expected_parts committed_at')
        .sort({ committed_at: -1 })
        .lean()
    : [];

  const byKey = new Map();
  for (const r of rolls) if (!byKey.has(r.constituency_key)) byKey.set(r.constituency_key, r);
  return byKey;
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
const deriveProfileFromRoll = async (req, decoded) => {
  const { scope, isSingleSeat, forbidden, seats } = await resolveRequestedSeats(req, decoded);
  if (forbidden || !seats.length) return null;

  const rollByKey = await committedRollsFor(req, seats);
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

  return {
    constituency: name,
    key: normalizeConstituencyKey(name),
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

    const derived = await deriveProfileFromRoll(req, decoded);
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

    const rollByKey = await committedRollsFor(req, candidates);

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

module.exports = { listVoterProfiles, getVoterProfile, getBoothLevelData };
