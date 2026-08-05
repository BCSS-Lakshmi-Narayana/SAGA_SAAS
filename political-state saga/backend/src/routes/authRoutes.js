const express = require('express');
const router = express.Router();
const {
  register,
  login,
  verifyOtp,
  forgotPassword,
  resetPassword,
  verifyResetToken,
  getMe
} = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');

router.post('/register', register);
router.post('/login', login);
router.post('/verify-otp', verifyOtp);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/:token', resetPassword);
router.get('/reset-password/:token/verify', verifyResetToken);
router.get('/me', protect, getMe);

module.exports = router;
