const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/intelligenceReportController');
const { protect } = require('../middleware/authMiddleware');
const { loadUserPermissions, requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect, loadUserPermissions);

// GET /api/intelligence-reports/alerts/pdf
router.get('/alerts/pdf', requireAnyPageAccess(['/intelligence-dashboard', '/alerts']), ctrl.alertsPdf);

// GET /api/intelligence-reports/grievances/pdf
router.get('/grievances/pdf', requireAnyPageAccess(['/intelligence-dashboard', '/grievances']), ctrl.grievancesPdf);

module.exports = router;