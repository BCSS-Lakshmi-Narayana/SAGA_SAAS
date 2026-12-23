const express = require('express');
const {
    getPolicies,
    getPolicy,
    createPolicy,
    updatePolicy,
    deletePolicy
} = require('../controllers/policyController');

const { protect, authorize } = require('../middleware/authMiddleware');

const router = express.Router();
// Policy mappings drive alert routing for the whole tenant: admins edit them.
const canEdit = authorize('superadmin', 'super_admin', 'admin', 'tenant_admin');

router.use(protect);

router
    .route('/')
    .get(getPolicies)
    .post(canEdit, createPolicy);

router
    .route('/:id')
    .get(getPolicy)
    .put(canEdit, updatePolicy)
    .delete(canEdit, deletePolicy);

module.exports = router;
