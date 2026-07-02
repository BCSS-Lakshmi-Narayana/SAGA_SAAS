const express = require('express');
const router = express.Router();
const candidateController = require('../controllers/candidateController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

router.use(protect, requireAnyPageAccess(['/candidates']));

const canManage = authorize('superadmin', 'admin', 'tenant_admin', 'analyst', 'level-1');

router.get('/', candidateController.list);
router.get('/:id', candidateController.get);
router.post('/', canManage, candidateController.create);
router.put('/:id', canManage, candidateController.update);
router.put('/:id/constituency', canManage, candidateController.setConstituency);
router.delete('/:id', canManage, candidateController.delete);

module.exports = router;
