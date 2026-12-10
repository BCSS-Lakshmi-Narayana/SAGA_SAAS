const express = require('express');
const router = express.Router();
const {
  getSettings,
  updateSettings,
  classifyLocationPreview,
  testOllamaConnectivity
} = require('../controllers/settingsController');
const { addAccount, getAccounts, deleteAccount, resetBrowser } = require('../controllers/accountController');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect, requireAnyPageAccess(['/settings']));

router.route('/')
  .get(getSettings)
  .put(updateSettings);

router.route('/accounts')
  .post(addAccount)
  .get(getAccounts);

router.route('/accounts/:id')
  .delete(deleteAccount);

router.route('/accounts/reset')
  .post(resetBrowser);

// Configuration diagnostics (T3.1). Read-only probes; they inherit this
// router's `protect` + /settings page guard.
router.post('/classify-location', classifyLocationPreview);
router.post('/test-ollama', testOllamaConnectivity);

module.exports = router;
