const express = require('express');
const router = express.Router();
const {
  listVoterProfiles,
  getVoterProfile,
  getBoothLevelData,
  compareBoothYears,
  getBoothVoters,
  getBoothSentiment,
} = require('../controllers/voterProfileController');
const { protect } = require('../middleware/authMiddleware');
const { loadSeatScope } = require('../middleware/scopeMiddleware');

// Tenant-scoped voter/booth reference data (rolls live in booths/booth_voters,
// retained per year). The '/booths' routes MUST be declared before the
// '/:constituency' param route or Express treats "booths" as a constituency,
// and '/booths/compare' before '/booths' for the same reason.
/**
 * loadSeatScope on EVERY route here, not just the new ones.
 *
 * This controller's `isInScope()` guard reads `req.scope`, which nothing in the
 * codebase ever set — so all four of its seat checks passed unconditionally and
 * a constituency-scoped login could read any seat's booth data. Attaching the
 * scope is what makes those guards do their job; see scopeMiddleware.
 */
router.use(protect, loadSeatScope);

router.get('/', listVoterProfiles);
// Most specific first. '/booths/compare' must precede '/booths', and both the
// ':part' routes are 4 segments deep so they cannot be captured by either.
router.get('/:constituency/booths/:part/voters', getBoothVoters);
router.get('/:constituency/booths/:part/sentiment', getBoothSentiment);
router.get('/:constituency/booths/compare', compareBoothYears);
router.get('/:constituency/booths', getBoothLevelData);
router.get('/:constituency', getVoterProfile);

module.exports = router;
