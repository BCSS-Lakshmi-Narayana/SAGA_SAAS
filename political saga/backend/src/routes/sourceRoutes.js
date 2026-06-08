const express = require('express');
const router = express.Router();
const sourceController = require('../controllers/sourceController');
const { 
  getSources, 
  createSource, 
  updateSource, 
  deleteSource, 
  manualCheck, 
  toggleSourceStatus, 
  scanNow, 
  scanAllSources, 
  createSourcesBulk, 
  getInstagramProfile 
} = sourceController;

const { protect } = require('../middleware/authMiddleware');
const { authorize, requirePermission } = require('../middleware/rbacMiddleware');

// All authenticated users can view sources
router.use(protect);

router.route('/')
  .get(getSources)
  .post(requirePermission('manage:sources'), createSource);

router.post('/bulk', requirePermission('manage:sources'), createSourcesBulk);
router.post('/scan-all', requirePermission('manage:sources'), scanAllSources);

router.route('/:id')
  .put(updateSource)
  .delete(deleteSource);

router.post('/:id/check', manualCheck);
router.post('/:id/scan', scanNow);
router.put('/:id/toggle', toggleSourceStatus);
router.get('/:id/instagram-profile', getInstagramProfile);

module.exports = router;
