const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const router = express.Router();
const { influencerAuthController } = require('../controllers/influencerAuthController');
const influencerPortalController = require('../controllers/influencerPortalController');
const { protectInfluencer, requireApproved } = require('../middleware/influencerAuthMiddleware');

// Public — registration & login for the self-service influencer portal.
router.post('/auth/register', influencerAuthController.register);
router.post('/auth/login', influencerAuthController.login);
router.post('/auth/verify-otp', influencerAuthController.verifyOtp);
router.post('/auth/forgot-password', influencerAuthController.forgotPassword);
router.post('/auth/reset-password/:token', influencerAuthController.resetPassword);
router.get('/auth/reset-password/:token/verify', influencerAuthController.verifyResetToken);

// Configure upload directory for influencer screenshots
const uploadDir = path.join(__dirname, '../../public/uploads/influencer-proofs');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safe = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB limit
  fileFilter: (req, file, cb) => {
    const ok = /^image\//.test(file.mimetype);
    cb(ok ? null : new Error('Only image files are allowed'), ok);
  },
});

// Everything below requires a valid influencer token.
router.use(protectInfluencer);

router.get('/me', influencerAuthController.getMe);
router.put('/profile', influencerAuthController.updateProfile);
router.post('/profile/upload-screenshot', upload.single('file'), influencerPortalController.uploadAndOcrScreenshot);
router.put('/profile/password', influencerAuthController.changePassword);

// Notifications feed (available to any logged-in influencer, incl. pending/rejected).
router.get('/notifications', influencerPortalController.listNotifications);
router.put('/notifications/read-all', influencerPortalController.markAllNotificationsRead);
router.put('/notifications/:id/read', influencerPortalController.markNotificationRead);

// Auctions + bidding (approved influencers only).
router.get('/campaigns', requireApproved, influencerPortalController.listOpenCampaigns);
router.post('/campaigns/:id/bid', requireApproved, influencerPortalController.placeBid);
router.post('/campaigns/:id/accept', requireApproved, influencerPortalController.acceptOffer);
router.delete('/bids/:id', requireApproved, influencerPortalController.withdrawBid);
router.get('/bids', requireApproved, influencerPortalController.myBids);

// Assignments + post metrics.
router.get('/assignments', requireApproved, influencerPortalController.myAssignments);
router.post('/assignments/:id/posts', requireApproved, influencerPortalController.submitPost);
router.get('/posts', requireApproved, influencerPortalController.listMyPosts);

// Chat / Messages (direct with Super Admin)
const chatController = require('../controllers/chatController');

const chatStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const chatDir = path.join(__dirname, '../../public/uploads/chat');
    fs.mkdirSync(chatDir, { recursive: true });
    cb(null, chatDir);
  },
  filename: (req, file, cb) => {
    const safe = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
  }
});
const chatUpload = multer({
  storage: chatStorage,
  limits: { fileSize: 20 * 1024 * 1024 } // 20 MB limit
});

router.get('/chat', chatController.listPortalMessages);
router.post('/chat', chatController.sendPortalMessage);
router.post('/chat/upload', chatUpload.single('file'), chatController.uploadAttachment);

module.exports = router;
