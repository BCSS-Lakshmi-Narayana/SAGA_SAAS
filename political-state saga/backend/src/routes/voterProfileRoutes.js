const express = require('express');
const router = express.Router();
const {
  listVoterProfiles,
  getVoterProfile,
  getBoothLevelData,
} = require('../controllers/voterProfileController');
const { protect } = require('../middleware/authMiddleware');

// Tenant-scoped voter/booth reference data (data lives on each tenant's own
// Candidate documents). The '/booths' route MUST be declared before the
// '/:constituency' param route or Express treats "booths" as a constituency.
router.get('/', protect, listVoterProfiles);
router.get('/:constituency/booths', protect, getBoothLevelData);
router.get('/:constituency', protect, getVoterProfile);

module.exports = router;
