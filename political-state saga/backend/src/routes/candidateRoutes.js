const express = require('express');
const router = express.Router();
const candidateController = require('../controllers/candidateController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect);

// Reads power both the Candidates page and the party Dashboard.
const canRead = requireAnyPageAccess(['/candidates', '/dashboard']);
const canManage = authorize('superadmin', 'admin', 'tenant_admin', 'analyst', 'level-1');

router.get('/', canRead, candidateController.list);
router.get('/dashboard', canRead, candidateController.dashboard); // before '/:id'
router.get('/:id', canRead, candidateController.get);
router.get('/:id/summary', canRead, candidateController.summary);
router.get('/:id/grievances', canRead, candidateController.grievances);
router.post('/', canManage, candidateController.create);
router.post('/photo-upload', canManage, candidateController.uploadPhoto);
router.put('/:id', canManage, candidateController.update);
router.put('/:id/constituency', canManage, candidateController.setConstituency);
router.delete('/:id', canManage, candidateController.delete);

module.exports = router;
