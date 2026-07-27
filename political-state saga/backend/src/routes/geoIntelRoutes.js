const express = require('express');
const router = express.Router();
const {
  getScope,
  getDistricts,
  getDistrictDetail,
  getCities,
  getTopics,
  getSummary,
  getPlayback,
} = require('../controllers/geoIntelController');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');
const { loadGeoScope } = require('../middleware/scopeMiddleware');

// Geographic Intelligence — District → City drill-down. Tenant isolation is
// enforced in the controller via withTenant(); requireAnyPageAccess is kept
// for parity with other page-gated modules even though it's currently a
// pass-through in this codebase (page visibility is enforced client-side).
router.use(protect, requireAnyPageAccess(['/geographic-intelligence']), loadGeoScope);

router.get('/scope', getScope);
router.get('/summary', getSummary);
router.get('/playback', getPlayback);
router.get('/districts', getDistricts);
router.get('/districts/:districtKey', getDistrictDetail);
router.get('/districts/:districtKey/cities', getCities);
router.get('/districts/:districtKey/topics', getTopics);

module.exports = router;
