const express = require('express');
const router = express.Router();
const {
  getLeaderboard,
  getSummary,
  getConstituencyDetail,
  getConstituencyNarrative,
  getComparison,
} = require('../controllers/constituencyIntelligenceController');
const {
  getLeaderPopularity,
  getLeaderPopularityPosts,
} = require('../controllers/leaderPopularityController');
const { protect } = require('../middleware/authMiddleware');
const { requirePageFeature } = require('../middleware/featureAccessMiddleware');
const { loadSeatScope } = require('../middleware/scopeMiddleware');

/**
 * Leader popularity is reached through a Settings tab, so it is gated on that tab's
 * own grant — defense in depth, so a caller who skips the UI is refused too. Admins
 * always pass (resolveUserPermissions grants them every page), so this can never lock
 * a tenant admin out of their own screen.
 */
const requireLeaderPopularity = requirePageFeature('/settings', 'leader_popularity_tab_access');

// Constituency War Room — party-strategist intelligence across AP seats.
router.get('/leaderboard', protect, getLeaderboard);
router.get('/summary', protect, getSummary);
// Head-to-head compare — must be declared BEFORE the '/:constituency' param
// route or Express would treat "compare" as a constituency name.
router.get('/compare', protect, getComparison);
// Leader popularity — per seat, who is discussed and whether it helps them.
// Both MUST stay above '/:constituency' or Express captures "leader-popularity"
// as a constituency name and these handlers are never reached. The /posts
// drill-down is declared first for the same reason, within this pair.
// loadSeatScope: both handlers narrow on `req.scope`, which nothing used to
// set — so `if (req.scope && !req.scope.canSeeAll)` was never entered and a
// seat-scoped user saw every constituency. It also fed the cache key, which
// degraded to '' for every caller. See scopeMiddleware.
router.get('/leader-popularity/posts', protect, loadSeatScope, requireLeaderPopularity, getLeaderPopularityPosts);
router.get('/leader-popularity', protect, loadSeatScope, requireLeaderPopularity, getLeaderPopularity);
router.get('/:constituency/narrative', protect, getConstituencyNarrative);
router.get('/:constituency', protect, getConstituencyDetail);

module.exports = router;
