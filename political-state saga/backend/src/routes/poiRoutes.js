const express = require('express');
const router = express.Router();
const {
    getAllPOIs,
    getPOIById,
    createPOI,
    updatePOI,
    deletePOI,
    getLatestReport,
    getPoiBySourceId
} = require('../controllers/poiController');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect, requireAnyPageAccess(['/person-of-interest']));

// POIs are keyed by ObjectId; any other id cannot exist, so answer 404 instead of a cast error.
router.param('id', (req, res, next, id) => (
    require('mongoose').Types.ObjectId.isValid(id) ? next() : res.status(404).json({ message: 'Person of interest not found' })
));

router.get('/', getAllPOIs);
router.get('/by-source/:sourceId', getPoiBySourceId);
router.get('/:id/report/latest', getLatestReport);
router.get('/:id', getPOIById);
router.post('/', createPOI);
router.put('/:id', updatePOI);
router.delete('/:id', deletePOI);

module.exports = router;
