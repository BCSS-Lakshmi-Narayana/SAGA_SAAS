const express = require('express');
const router = express.Router();
const { login, logout, getMe, forgotPassword, verifyResetToken, resetPassword } = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { rateLimit } = require('../middleware/rateLimit');

const emailKey = (req) => String((req.body && req.body.email) || '').trim().toLowerCase();
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, keyFn: emailKey,
  message: 'Too many login attempts. Please wait 15 minutes and try again.' });
const resetMailLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
const resetLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

// No public sign-up: users are created by the tenant admin or the Super Admin.
router.post('/login', loginLimit, login);
router.post('/logout', protect, logout);
router.get('/me', protect, getMe);

router.post('/forgot-password', resetMailLimit, forgotPassword);
router.get('/reset-password/:token/verify', resetLimit, verifyResetToken);
router.post('/reset-password/:token', resetLimit, resetPassword);

module.exports = router;
