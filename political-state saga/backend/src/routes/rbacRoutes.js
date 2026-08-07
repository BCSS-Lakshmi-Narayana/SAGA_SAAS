const express = require('express');
const router = express.Router();
const {
    getAllPages,
    getAllUsers,
    getUserPermissions,
    updateUserPermissions,
    getMyPermissions,
    createUser,
    updateUser,
    updateUserStatus,
    deleteUser,
    bulkDeleteUsers,
    getLoginHistory,
    getScopeOptions
} = require('../controllers/rbacController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { loadUserPermissions, requireAnyPageAccess } = require('../middleware/rbacMiddleware');

// All routes require authentication
router.use(protect);

// Current user's own permissions (any authenticated user)
router.get('/my-permissions', getMyPermissions);

// Tenant Admin routes - can manage their own tenant's users and permissions
router.get('/pages', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), getAllPages);
router.get('/users', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), getAllUsers);
router.post('/users', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), createUser);
router.post('/users/bulk-delete', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), bulkDeleteUsers);
router.get('/login-history', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), getLoginHistory);
router.get('/scope-options', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), getScopeOptions);
router.put('/users/:userId', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), updateUser);
router.patch('/users/:userId/status', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), updateUserStatus);
router.delete('/users/:userId', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), deleteUser);
router.get('/permissions/:userId', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), getUserPermissions);
router.put('/permissions/:userId', authorize('admin'), loadUserPermissions, requireAnyPageAccess(['/access-management']), updateUserPermissions);

module.exports = router;
