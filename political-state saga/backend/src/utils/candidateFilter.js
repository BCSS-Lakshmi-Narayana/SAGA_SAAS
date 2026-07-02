const { withTenant } = require('./tenantFilter');

/**
 * Layer an optional candidate scope on top of the tenant scope. The candidate id is
 * read from `req.query.candidate_id` (or an explicit arg). Always tenant‑scoped first
 * via withTenant(); candidate_id is an ADDITIONAL filter beneath tenant_id — it can
 * never widen access across tenants.
 *
 * Usage: Content.find(withCandidate(req, { platform: 'x' }))
 */
const withCandidate = (req, filter = {}, candidateId = undefined) => {
  const base = withTenant(req, filter);
  const cid = candidateId !== undefined ? candidateId : req.query?.candidate_id;
  if (cid) base.candidate_id = cid;
  return base;
};

module.exports = { withCandidate };
