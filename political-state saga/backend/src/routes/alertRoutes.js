const express = require('express');
const router = express.Router();
const {
    getAlerts,
    getAlertById,
    updateAlert,
    updateAlertAnalysisOverride,
    deleteAlert,
    getAlertStats,
    getAlertSummary,
    getDashboardStats,
    getUnreadCount,
    markAllAsRead,
    investigateLink,
    translateAlertContent,
    getSimilarEscalatedAlerts,
    getTopicClassificationCounts
} = require('../controllers/alertController');
const { protect, authorize } = require('../middleware/authMiddleware');
// Same rule as the UI's canManageRestrictedGrievanceUi: tenant admins only.
const tenantAdminOnly = authorize('superadmin', 'super_admin', 'admin', 'tenant_admin');
const { requireAnyPageAccess, requireFeatureAccess } = require('../middleware/rbacMiddleware');

const normalizeAlertStatus = (value) => {
    if (!value || typeof value !== 'string') return null;
    const normalized = value.toLowerCase();
    if (normalized === 'falsepositive' || normalized === 'false-positive') return 'false_positive';
    if (normalized === 'resolved') return 'acknowledged';
    return normalized;
};

const ALERT_FEATURE_VALUES = new Set(['active', 'false_positive', 'acknowledged', 'escalated', 'reports']);

const resolveAlertStatusFromQuery = (req) => {
    const requestedStatus = normalizeAlertStatus(req.query.status || req.query.status_filter || req.query.tab);
    if (requestedStatus && requestedStatus !== 'all') return requestedStatus;

    const assignedFeatures = req.rbac?.permissions?.['/alerts']?.features || [];
    return assignedFeatures.find((feature) => ALERT_FEATURE_VALUES.has(feature) && feature !== 'reports')
        || assignedFeatures.find((feature) => ALERT_FEATURE_VALUES.has(feature))
        || 'active';
};

const resolveAlertStatusFromBody = (req) => (
    normalizeAlertStatus(req.body.status || req.body.next_status)
);

// The Overview reads these totals, so the Dashboard page opens them too. Still scoped by alertScopeFilter.
router.get('/dashboard-stats', protect, requireAnyPageAccess(['/alerts', '/dashboard']), getDashboardStats);

router.use(protect, requireAnyPageAccess(['/alerts']));

router.get('/', requireFeatureAccess('/alerts', resolveAlertStatusFromQuery), getAlerts);
router.get('/stats', getAlertStats);
router.get('/summary', getAlertSummary);
router.get('/topic-counts', getTopicClassificationCounts);
router.get('/unread', requireFeatureAccess('/alerts', () => 'active'), getUnreadCount);
router.post('/investigate', requireFeatureAccess('/alerts', () => 'active'), (req, res, next) => {
    console.log('[AlertRoutes] POST /investigate reached');
    investigateLink(req, res, next);
});
router.post('/public-investigate', (req, res) => {
    console.log('[AlertRoutes] POST /public-investigate reached');
    investigateLink(req, res);
});
router.post('/translate', protect, translateAlertContent);
router.get('/debug', (req, res) => res.json({ version: '1.0.2', timestamp: new Date() }));
router.post('/similar', protect, getSimilarEscalatedAlerts);
router.get('/:id', getAlertById);
router.put('/read', requireFeatureAccess('/alerts', () => 'active'), markAllAsRead);
router.put('/:id', requireFeatureAccess('/alerts', resolveAlertStatusFromBody, { allowWhenMissing: true }), updateAlert);
router.put('/:id/analysis-override', protect, tenantAdminOnly, updateAlertAnalysisOverride);
router.delete('/:id', protect, tenantAdminOnly, deleteAlert);

module.exports = router;
