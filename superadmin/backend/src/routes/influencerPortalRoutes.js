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

// Verification / KYC documents (government ID, PAN, bank proof…) — images or PDF.
const docsDir = path.join(__dirname, '../../public/uploads/influencer-docs');
fs.mkdirSync(docsDir, { recursive: true });

const docUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, docsDir),
    filename: (req, file, cb) => {
      const safe = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB limit
  fileFilter: (req, file, cb) => {
    const ok = /^image\//.test(file.mimetype) || file.mimetype === 'application/pdf';
    cb(ok ? null : new Error('Only image or PDF files are allowed'), ok);
  },
});

// A rejected file (wrong type / too large) is the caller's mistake — answer 400
// with the reason instead of letting it fall through as a 500.
const withUploadErrors = (middleware) => (req, res, next) =>
  middleware(req, res, (err) => (err ? res.status(400).json({ message: err.message }) : next()));

// Everything below requires a valid influencer token.
router.use(protectInfluencer);

router.get('/me', influencerAuthController.getMe);
router.get('/locations', influencerPortalController.listLocations);
router.put('/profile', influencerAuthController.updateProfile);
router.post('/profile/upload-screenshot', upload.single('file'), influencerPortalController.uploadAndOcrScreenshot);
router.put('/profile/password', influencerAuthController.changePassword);

// Verification documents (upload / delete own KYC credentials).
router.get('/profile/documents', influencerPortalController.listDocuments);
router.post('/profile/documents', withUploadErrors(docUpload.single('file')), influencerPortalController.uploadDocument);
router.delete('/profile/documents/:docId', influencerPortalController.deleteDocument);

// Notifications feed (available to any logged-in influencer, incl. pending/rejected).
router.get('/notifications', influencerPortalController.listNotifications);
router.put('/notifications/read-all', influencerPortalController.markAllNotificationsRead);
router.put('/notifications/:id/read', influencerPortalController.markNotificationRead);

// Auctions + bidding (approved influencers only).
router.get('/campaigns', requireApproved, influencerPortalController.listOpenCampaigns);
router.post('/campaigns/:id/bid', requireApproved, influencerPortalController.placeBid);
router.post('/campaigns/:id/accept', requireApproved, influencerPortalController.acceptOffer);
router.put('/bids/:id', requireApproved, influencerPortalController.updateBid);
router.delete('/bids/:id', requireApproved, influencerPortalController.withdrawBid);
router.get('/bids', requireApproved, influencerPortalController.myBids);

// Assignments + post metrics.
router.get('/assignments', requireApproved, influencerPortalController.myAssignments);
// Upload a post screenshot → PaddleOCR auto-extracts likes/comments/views/reach to
// pre-fill the log-post form. Falls back to manual entry if the OCR service is down.
router.post('/assignments/:id/posts/extract-metrics', requireApproved, withUploadErrors(upload.single('file')), influencerPortalController.extractPostMetrics);
router.post('/assignments/:id/posts', requireApproved, influencerPortalController.submitPost);
router.put('/assignments/:id/complete', requireApproved, influencerPortalController.completeAssignment);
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
