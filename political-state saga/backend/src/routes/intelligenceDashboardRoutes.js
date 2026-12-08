const express = require('express');
const router = express.Router();
const {
  getAlertsIntelligence,
  getGrievancesIntelligence,
  getGrievanceReportsFeed,
  getProfilesIntelligence
} = require('../controllers/intelligenceDashboardController');
const {
  getPoliticalImpact,
  getPoliticalImpactStatus
} = require('../controllers/politicalImpactController');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect, requireAnyPageAccess(['/analytics', '/unified-reports', '/intelligence-dashboard']));

router.get('/alerts', getAlertsIntelligence);
router.get('/grievances', getGrievancesIntelligence);
router.get('/grievances/reports', getGrievanceReportsFeed);
router.get('/profiles', getProfilesIntelligence);

// Impact scoring + the generated action line (Area A). Advice is opt-in per
// request with ?advice=1 and off entirely unless ADVICE_ENABLED is set.
router.get('/political-impact', getPoliticalImpact);
router.get('/political-impact/status', getPoliticalImpactStatus);

module.exports = router;
