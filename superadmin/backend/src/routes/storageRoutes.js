const express = require('express');
const router = express.Router();
const storageController = require('../controllers/storageController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Platform-wide storage configuration. Mounted at /api/storage ahead of the
// '/api' catch-all in index.js so this router's own gate applies.
router.use(protect);

// These settings hold the credentials to the bucket every module's files live
// in, so they carry the same clearance as backups themselves. authorize is an
// OR: manage_super_admins keeps tokens issued before manage_backups existed
// working until they expire.
router.use(authorize('manage_backups', 'manage_super_admins'));

router.get('/', storageController.getStorageSettings);
router.put('/', storageController.updateStorageSettings);
router.post('/test', storageController.testStorageSettings);

module.exports = router;
