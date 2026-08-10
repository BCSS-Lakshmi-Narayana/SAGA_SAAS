const express = require('express');
const router = express.Router();
const backupController = require('../controllers/backupController');
const scheduleController = require('../controllers/backupScheduleController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Mounted at /api/backups BEFORE the '/api' catch-all in index.js, so this
// router's own gate applies rather than superAdminRoutes' blanket one.
router.use(protect);

// An archive is a full copy of a database, so every route here — including the
// read-only listing, which names the databases — needs the same clearance.
// authorize is an OR: manage_super_admins keeps tokens issued before
// manage_backups existed working until they expire.
const canBackup = authorize('manage_backups', 'manage_super_admins');
router.use(canBackup);

router.get('/databases', backupController.getDatabases);

// Declared before the '/:backupId' routes below — Express matches in order, so
// '/schedules' would otherwise be read as a backup id.
router.get('/schedules/options', scheduleController.getScheduleOptions);
router.get('/schedules', scheduleController.getSchedules);
router.post('/schedules', scheduleController.createSchedule);
router.put('/schedules/:scheduleId', scheduleController.updateSchedule);
router.delete('/schedules/:scheduleId', scheduleController.deleteSchedule);
router.post('/schedules/:scheduleId/run', scheduleController.runScheduleNow);

router.get('/', backupController.getBackups);
router.post('/', backupController.createBackup);
router.get('/:backupId/download', backupController.downloadBackup);
router.delete('/:backupId', backupController.deleteBackup);

module.exports = router;
