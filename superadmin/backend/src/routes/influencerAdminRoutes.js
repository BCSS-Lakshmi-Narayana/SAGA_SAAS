const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const router = express.Router();
const influencerAdminController = require('../controllers/influencerAdminController');
const viralRequestController = require('../controllers/viralRequestController');
const campaignSuggestionController = require('../controllers/campaignSuggestionController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Campaign content (image/video) uploads → local disk under public/uploads/influencers.
const uploadDir = path.join(__dirname, '../../public/uploads/influencers');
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
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB (videos)
  fileFilter: (req, file, cb) => {
    const ok = /^(image|video)\//.test(file.mimetype) && !/svg/i.test(file.mimetype);
    cb(ok ? null : new Error('Only image and video files are allowed'), ok);
  },
});

// Standalone media upload for the "create viral request for a tenant" modal. Unlike
// /campaigns/:id/assets there's no campaign yet, so this just stores the file(s) and
// returns absolute URLs in the SAME { uploads:[{url,kind,name}] } shape the tenant
// saga's /uploads/s3 returns — so the shared media-list UI works identically. Audio
// is allowed here (viral creatives can be audio) and the limit matches the tenant.
const mediaUpload = multer({
  storage,
  limits: { fileSize: (Number(process.env.UPLOAD_MAX_MB) || 200) * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /^(image|video|audio)\//.test(file.mimetype) && !/svg/i.test(file.mimetype);
    cb(ok ? null : new Error('Only image, video, or audio files are allowed'), ok);
  },
});

// Social-handle proof screenshots → the same folder the portal uploads to, so an
// admin-entered proof and a creator-entered one are served from one place.
const proofDir = path.join(__dirname, '../../public/uploads/influencer-proofs');
fs.mkdirSync(proofDir, { recursive: true });

const proofUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, proofDir),
    filename: (req, file, cb) => {
      const safe = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const ok = (/^image\//.test(file.mimetype) && !/svg/i.test(file.mimetype));
    cb(ok ? null : new Error('Only image files are allowed'), ok);
  },
});

// A rejected file (wrong type / too large) is the caller's mistake — answer 400
// with the reason instead of letting it fall through as a 500.
const withUploadErrors = (middleware) => (req, res, next) =>
  middleware(req, res, (err) => (err ? res.status(400).json({ message: err.message }) : next()));

// Super-admin auth. canManage ORs the influencer permission with the existing tenant
// permissions so current super admins keep access without re-issuing their token.
router.use(protect);
const canManage = authorize('manage_influencers', 'manage_political_tenants', 'manage_state_tenants', 'manage_police_tenants');
router.use(canManage);

// Reference data for the influencer forms (Location autocomplete).
router.get('/locations', influencerAdminController.listLocations);

// Super-admin notification feed (header bell).
router.get('/notifications', influencerAdminController.listAdminNotifications);
router.put('/notifications/read-all', influencerAdminController.markAllAdminNotificationsRead);
router.put('/notifications/:id/read', influencerAdminController.markAdminNotificationRead);

// Influencer roster + onboarding approval + full CRUD
router.get('/influencers', influencerAdminController.listInfluencers);
router.post('/influencers/proof-upload', withUploadErrors(proofUpload.single('file')), influencerAdminController.uploadProofScreenshot);
router.post('/influencers', influencerAdminController.createInfluencer);
router.put('/influencers/:id', influencerAdminController.updateInfluencer);
router.delete('/influencers/:id', influencerAdminController.deleteInfluencer);
router.put('/influencers/:id/approve', influencerAdminController.approveInfluencer);
router.put('/influencers/:id/reject', influencerAdminController.rejectInfluencer);

// Campaign history: what this creator has been awarded and how it went.
router.get('/influencers/:id/campaigns', influencerAdminController.listInfluencerCampaigns);

// Verification documents the influencer uploaded from their portal.
router.get('/influencers/:id/documents', influencerAdminController.listInfluencerDocuments);
router.put('/influencers/:id/documents/:docId', influencerAdminController.reviewInfluencerDocument);

// Campaigns (auctions)
router.get('/campaigns', influencerAdminController.listCampaigns);
router.post('/campaigns/close-expired', influencerAdminController.closeExpiredCampaigns);
router.post('/campaigns', influencerAdminController.createCampaign);
router.get('/campaigns/:id', influencerAdminController.getCampaign);
router.put('/campaigns/:id', influencerAdminController.updateCampaign);
router.delete('/campaigns/:id', influencerAdminController.deleteCampaign);
router.post('/campaigns/:id/assets', upload.array('files', 10), influencerAdminController.uploadCampaignAssets);
router.delete('/campaigns/:id/assets', influencerAdminController.removeCampaignAsset);
router.put('/campaigns/:id/publish', influencerAdminController.publishCampaign);

// Bids + awarding
router.get('/campaigns/:id/bids', influencerAdminController.listBids);
router.post('/bids/:bidId/award', influencerAdminController.awardBid);

// Assignments
router.get('/assignments', influencerAdminController.listAssignments);
router.put('/assignments/:id', influencerAdminController.updateAssignment);

// Posts + analytics
router.get('/posts', influencerAdminController.listPosts);
router.get('/analytics', influencerAdminController.analytics);

// Viral Campaign requests (raised by tenants in their Saga app → reviewed here).
router.get('/viral-requests', viralRequestController.getViralRequests);
// Auto-approval: editable criteria config + the sweep that approves passing requests.
router.get('/viral-requests/auto-approval/config', viralRequestController.getAutoApprovalConfig);
router.put('/viral-requests/auto-approval/config', viralRequestController.updateAutoApprovalConfig);
router.post('/viral-requests/auto-approval/run', viralRequestController.runAutoApproval);
// Media upload for the create-request modal (returns absolute { uploads:[{url,kind,name}] }).
router.post('/viral-requests/upload', withUploadErrors(mediaUpload.array('files', 10)), viralRequestController.uploadRequestMedia);
router.post('/viral-requests/:type/:tenantId/create', viralRequestController.createViralRequest);
router.put('/viral-requests/:type/:id', viralRequestController.updateViralRequest);
router.post('/viral-requests/:type/:id/approve', viralRequestController.approveViralRequest);
router.post('/viral-requests/:type/:id/reject', viralRequestController.rejectViralRequest);

// AI Campaign Suggestions (generated from tenant grievances/alerts → one-click auction).
router.get('/suggestions', campaignSuggestionController.getSuggestions);
router.post('/suggestions/:type/:tenantId/generate', campaignSuggestionController.generateSuggestions);
router.post('/suggestions/:type/:id/approve', campaignSuggestionController.approveSuggestion);
router.put('/suggestions/:type/:id/dismiss', campaignSuggestionController.dismissSuggestion);

// Chat / Messages (direct with Influencers)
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

router.get('/chat/unread', chatController.getUnreadCounts);
router.post('/chat/upload', chatUpload.single('file'), chatController.uploadAttachment);
router.get('/chat/:influencerId', chatController.listAdminMessages);
router.post('/chat/:influencerId', chatController.sendAdminMessage);

module.exports = router;