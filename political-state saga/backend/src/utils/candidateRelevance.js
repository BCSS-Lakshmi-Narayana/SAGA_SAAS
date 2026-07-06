const { withTenant } = require('./tenantFilter');

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normHandle = (h) => String(h || '').replace(/^@/, '').trim().toLowerCase();

/**
 * Build the LOCATION-first relevance clauses that link a candidate to the PARTY-WIDE
 * pool of grievances. A grievance is relevant to a candidate when it falls in their
 * constituency/area (detected_location) OR mentions one of their handles OR matches
 * their name/aliases/keywords. Candidates are NOT tagged onto data — they filter the
 * shared pool by location + handle + keyword (the proven single-tenant model).
 *
 * Returns an array of Mongo `$or` sub-clauses, or `null` when the candidate exposes
 * no signal at all (caller should then match nothing rather than the whole pool).
 * These clauses reference grievance fields (detected_location.*, posted_by.handle,
 * content.text) so they are only meaningful against the Grievance collection.
 */
const candidateRelevanceOr = (candidate) => {
  const or = [];
  const c = candidate.constituency || {};
  const segs = Array.isArray(c.assembly_segments) ? c.assembly_segments : [];

  // 1) Location — AC names (+ aliases) for MLA/MP; districts for CM/state-wide.
  const acNames = [
    c.selected_constituency,
    ...segs.map((s) => s.name),
    ...segs.flatMap((s) => s.aliases || [])
  ].map((x) => String(x || '').trim()).filter(Boolean);
  if (c.constituency_level !== 'state' && acNames.length) {
    or.push({ 'detected_location.constituency': { $in: acNames } });
  }
  const districts = (c.districts || []).map((d) => String(d || '').trim()).filter(Boolean);
  if (districts.length) or.push({ 'detected_location.district': { $in: districts } });

  // 2) Handles — posted_by.handle / tagged_account.
  const handles = (candidate.monitoring?.social_handles || [])
    .map((h) => normHandle(h.handle)).filter(Boolean);
  if (handles.length) {
    or.push({ 'posted_by.handle': { $in: handles } });
    or.push({ tagged_account_normalized: { $in: handles } });
  }

  // 3) Name / aliases / keywords — text regex.
  const terms = [candidate.name, ...(candidate.aliases || []), ...(candidate.monitoring?.default_keywords || [])]
    .map((t) => String(t || '').trim()).filter((t) => t.length >= 3);
  if (terms.length) {
    const rx = new RegExp(terms.map(escapeRegex).join('|'), 'i');
    or.push({ 'content.text': rx }, { 'content.full_text': rx });
  }

  return or.length ? or : null;
};

/**
 * Tenant-scoped candidate relevance filter (used by the candidate summary/grievances
 * endpoints). No-signal candidates match nothing — never the whole tenant pool.
 */
const buildCandidateMatch = (req, candidate, extra = {}) => {
  const or = candidateRelevanceOr(candidate);
  if (!or) return withTenant(req, { _id: null, ...extra });
  return withTenant(req, { $or: or, ...extra });
};

module.exports = { candidateRelevanceOr, buildCandidateMatch, escapeRegex, normHandle };
