const express = require('express');
const router = express.Router();
const { influencerAuthController } = require('../controllers/influencerAuthController');
const influencerPortalController = require('../controllers/influencerPortalController');
const { protectInfluencer, requireApproved } = require('../middleware/influencerAuthMiddleware');

// Public — registration & login for the self-service influencer portal.
router.post('/auth/register', influencerAuthController.register);
router.post('/auth/login', influencerAuthController.login);

// Everything below requires a valid influencer token.
router.use(protectInfluencer);

router.get('/me', influencerAuthController.getMe);
router.put('/profile', influencerAuthController.updateProfile);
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
router.get('/chat', chatController.listPortalMessages);
router.post('/chat', chatController.sendPortalMessage);

module.exports = router;
