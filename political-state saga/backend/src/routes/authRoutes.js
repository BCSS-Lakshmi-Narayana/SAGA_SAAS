const express = require('express');
const router = express.Router();
const { login, logout, getMe, forgotPassword, verifyResetToken, resetPassword } = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');

// No public sign-up: users are created by the tenant admin or the Super Admin.
router.post('/login', login);
router.post('/logout', protect, logout);
router.get('/me', protect, getMe);

router.post('/forgot-password', forgotPassword);
router.get('/reset-password/:token/verify', verifyResetToken);
router.post('/reset-password/:token', resetPassword);

module.exports = router;
