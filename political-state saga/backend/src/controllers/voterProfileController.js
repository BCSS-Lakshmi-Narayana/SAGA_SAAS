/**
 * voterProfileController
 * ─────────────────────────────────────────────────────────────────────
 * Per-constituency voter/booth reference data for a tenant.
 *
 * Unlike the AP.Blura.Saga single-tenant version (which reads static JSON files
 * bundled with the app), this is fully DYNAMIC and TENANT-ISOLATED: the data
 * lives on each tenant's own Candidate documents (Candidate.voter_profile /
 * Candidate.booth_data) and every query is scoped with withTenant(req). One
 * tenant can never read another tenant's (or AP's) voter/booth data.
 *
 * The stored JSON keeps the exact shape AP serves, so it renders in the same
 * VoterProfilePanel / BoothLevelModal components without any reshaping.
 */

const Candidate = require('../models/Candidate');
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

/* GET /api/voter-profiles/:constituency — full profile for one seat (tenant). */
const getVoterProfile = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    if (!isInScope(decoded, req.scope)) {
      return res.status(403).json({ success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' });
    }
    const cand = await findTenantCandidate(req, decoded);
    if (!cand || !cand.voter_profile) {
      return res.status(404).json({ success: false, message: `No voter profile found for "${decoded}"` });
    }
    // Guarantee the constituency/key fields the UI keys on, without overwriting
    // anything the tenant already stored.
    const profile = {
      ...cand.voter_profile,
      constituency: cand.voter_profile.constituency || cand.constituency?.selected_constituency || decoded,
      key: cand.voter_profile.key || normalizeConstituencyKey(cand.constituency?.selected_constituency || decoded),
    };
    return res.json({ success: true, data: profile });
  } catch (err) {
    console.error('[voterProfile] detail error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load voter profile' });
  }
};

/* GET /api/voter-profiles/:constituency/booths — booth-level demographics.
 * 404 when this tenant has not stored booth data for the seat yet. */
const getBoothLevelData = async (req, res) => {
  try {
    const decoded = decodeURIComponent(req.params.constituency || '');
    if (!isInScope(decoded, req.scope)) {
      return res.status(403).json({ success: false, code: 'CONSTITUENCY_FORBIDDEN', message: 'You are not authorized to view this constituency' });
    }
    const cand = await findTenantCandidate(req, decoded);
    const booths = (cand && cand.booth_data && Array.isArray(cand.booth_data.booths)) ? cand.booth_data.booths : [];
    if (!cand || booths.length === 0) {
      return res.status(404).json({ success: false, message: `No booth-level data collected for "${decoded}" yet` });
    }
    const total = cand.booth_data.total_booths || booths.length;
    return res.json({
      success: true,
      constituency: cand.constituency?.selected_constituency || decoded,
      key: normalizeConstituencyKey(cand.constituency?.selected_constituency || decoded),
      booths,
      coverage: {
        collected: booths.length,
        total_booths: total,
        pct: total > 0 ? Math.round((booths.length / total) * 100) : 0,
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
