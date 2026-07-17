// Officers (role !== 'admin') may only tag records with districts already
// assigned to their own profile (req.user.districts). Admins may use any
// district — this mirrors the read side (useScopedLocation on the frontend).
// District selection is mandatory for everyone.
const validateScopedDistricts = (req, districts) => {
  const submitted = Array.isArray(districts) ? districts.filter(Boolean) : [];
  if (!submitted.length) {
    return { ok: false, districts: submitted, invalid: [], empty: true };
  }

  if (req.user?.role === 'admin') return { ok: true, districts: submitted };

  const allowed = req.user?.districts || [];
  const invalid = submitted.filter((d) => !allowed.includes(d));
  if (invalid.length) {
    return { ok: false, districts: submitted, invalid };
  }
  return { ok: true, districts: submitted };
};

// For list/GET endpoints: admins see everything in the tenant; officers only
// see records tagged with one of their own assigned districts.
const scopedDistrictQuery = (req) => {
  if (req.user?.role === 'admin') return {};
  const districts = req.user?.districts || [];
  if (!districts.length) return {};
  return { districts: { $in: districts } };
};

const districtErrorMessage = (districtCheck) => {
  if (districtCheck.empty) return 'Please select at least one district';
  return `District(s) not assigned to you: ${districtCheck.invalid.join(', ')}`;
};

// For report models that don't carry `districts` themselves but link to a parent
// record that does (e.g. GrievanceWorkflowReport/CriticismReport/SuggestionReport
// -> Grievance via grievance_id). Resolves the set of parent ids visible to this
// request (officer scope + an optional explicit ?district= filter) so callers can
// add `{ grievance_id: { $in: ids } }` to their query. Returns null when no
// scoping is needed (admin with no explicit district filter selected).
const scopedGrievanceIdsForDistrict = async (req, GrievanceModel, requestedDistrict, withTenant) => {
  const isAdmin = req?.user?.role === 'admin';
  const officerDistricts = isAdmin ? [] : (req?.user?.districts || []);
  const explicitDistrict = requestedDistrict && requestedDistrict !== 'all' ? requestedDistrict : null;

  if (!officerDistricts.length && !explicitDistrict) return null;

  let match;
  if (isAdmin) {
    match = { districts: explicitDistrict };
  } else if (explicitDistrict) {
    // Officer requesting one of their own districts — an officer can never widen
    // their view by passing a district outside officerDistricts.
    match = { districts: officerDistricts.includes(explicitDistrict) ? explicitDistrict : '__none__' };
  } else {
    match = { districts: { $in: officerDistricts } };
  }

  return GrievanceModel.find(withTenant(req, match)).distinct('id');
};

// Like scopedDistrictQuery, but also honors an explicit ?district= filter (used
// by dashboards/reports that let admins/officers narrow to one district). Returns
// null when no scoping applies at all (admin, no explicit filter selected) —
// callers should only merge the result into their query when it's non-null.
const scopedDistrictMatch = (req, requestedDistrict) => {
  const isAdmin = req?.user?.role === 'admin';
  const officerDistricts = isAdmin ? [] : (req?.user?.districts || []);
  const explicitDistrict = requestedDistrict && requestedDistrict !== 'all' ? requestedDistrict : null;

  if (!officerDistricts.length && !explicitDistrict) return null;

  if (isAdmin) return { districts: explicitDistrict };
  if (explicitDistrict) {
    // An officer can never widen their view by passing a district outside their own set.
    return { districts: officerDistricts.includes(explicitDistrict) ? explicitDistrict : '__none__' };
  }
  return { districts: { $in: officerDistricts } };
};

module.exports = { validateScopedDistricts, scopedDistrictQuery, districtErrorMessage, scopedGrievanceIdsForDistrict, scopedDistrictMatch };
