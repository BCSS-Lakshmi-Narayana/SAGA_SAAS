const express = require('express');
const router = express.Router();
const {
  listVoterProfiles,
  getVoterProfile,
  getBoothLevelData,
  compareBoothYears,
} = require('../controllers/voterProfileController');
const { protect } = require('../middleware/authMiddleware');

// Tenant-scoped voter/booth reference data (rolls live in booths/booth_voters,
// retained per year). The '/booths' routes MUST be declared before the
// '/:constituency' param route or Express treats "booths" as a constituency,
// and '/booths/compare' before '/booths' for the same reason.
router.get('/', protect, listVoterProfiles);
router.get('/:constituency/booths/compare', protect, compareBoothYears);
router.get('/:constituency/booths', protect, getBoothLevelData);
router.get('/:constituency', protect, getVoterProfile);

module.exports = router;
