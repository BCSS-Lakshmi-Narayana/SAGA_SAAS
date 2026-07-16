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

module.exports = { validateScopedDistricts, scopedDistrictQuery, districtErrorMessage };
