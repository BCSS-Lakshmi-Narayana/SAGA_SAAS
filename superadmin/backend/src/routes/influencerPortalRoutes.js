const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const router = express.Router();
const { influencerAuthController } = require('../controllers/influencerAuthController');
const influencerPortalController = require('../controllers/influencerPortalController');
const { protectInfluencer, requireApproved } = require('../middleware/influencerAuthMiddleware');

// Public — registration & login for the self-service influencer portal.
const { rateLimit } = require('../middleware/rateLimit');
const emailKey = (req) => String((req.body && req.body.email) || '').toLowerCase();
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, keyFn: emailKey });
const mailLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
router.post('/auth/register', mailLimit, influencerAuthController.register);
router.post('/auth/login', authLimit, influencerAuthController.login);
router.post('/auth/verify-otp', authLimit, influencerAuthController.verifyOtp);
router.post('/auth/forgot-password', mailLimit, influencerAuthController.forgotPassword);
router.post('/auth/reset-password/:token', authLimit, influencerAuthController.resetPassword);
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
    const ok = (/^image\//.test(file.mimetype) && !/svg/i.test(file.mimetype));
    cb(ok ? null : new Error('Only image files are allowed'), ok);
  },
});

// Verification documents (KYC) are kept apart from the proof screenshots above:
// a different folder, and PDFs are accepted as well as images because a bank
// letter or a utility bill almost always arrives as one.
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
  limits: { fileSize: 10 * 1024 * 1024 }, // matches the 10 MB the portal advertises
  fileFilter: (req, file, cb) => {
    const ok = (/^image\//.test(file.mimetype) && !/svg/i.test(file.mimetype)) || file.mimetype === 'application/pdf';
    cb(ok ? null : new Error('Only PDF, PNG or JPG files are accepted.'), ok);
  },
});

// Multer rejects (too large, wrong type) reach Express as plain errors, which the
// default handler renders as an HTML 500. The upload modal reads `message` off the
// JSON body, so without this the creator is told only "Failed to upload document"
// and never learns which rule they broke.
const uploadDocFile = (req, res, next) =>
  docUpload.single('file')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'File must be 10 MB or smaller.'
      : err.message || 'Could not read the uploaded file.';
    return res.status(400).json({ message });
  });

// Everything below requires a valid influencer token.
router.use(protectInfluencer);

router.get('/me', influencerAuthController.getMe);
router.put('/profile', influencerAuthController.updateProfile);
router.get('/locations', influencerPortalController.listLocations);
router.post('/profile/upload-screenshot', upload.single('file'), influencerPortalController.uploadAndOcrScreenshot);
router.put('/profile/password', influencerAuthController.changePassword);

// Verification documents. The controller has always implemented these three; the
// routes were never registered, so every upload from the portal 404'd.
router.get('/profile/documents', influencerPortalController.listDocuments);
router.post('/profile/documents', uploadDocFile, influencerPortalController.uploadDocument);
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
router.post('/assignments/:id/posts/extract-metrics', requireApproved, upload.single('file'), influencerPortalController.extractPostMetrics);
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
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB limit
  // Script-capable files (HTML, SVG, XML, JS, executables) are refused.
  fileFilter: (req, file, cb) => {
    const bad = /\.(html?|xhtml|svg|xml|js|mjs|exe|bat|cmd|sh|php)$/i.test(file.originalname || '')
      || /(text\/html|image\/svg|xml|javascript)/i.test(file.mimetype || '');
    return bad ? cb(new Error('File type not allowed')) : cb(null, true);
  }
});

router.get('/chat', chatController.listPortalMessages);
router.post('/chat', chatController.sendPortalMessage);
router.post('/chat/upload', chatUpload.single('file'), chatController.uploadAttachment);

module.exports = router;
