const express = require('express');
const router = express.Router();
const telegramController = require('../controllers/telegramController');

// The Telegram session is one account shared by the server: signing it in or
// out, joining/leaving and deleting groups are admin actions.
const { protect, authorize } = require('../middleware/authMiddleware');
const adminOnly = authorize('superadmin', 'super_admin', 'admin', 'tenant_admin');
router.use(protect);

router.get('/status', telegramController.getStatus);
router.post('/auth/send-code', adminOnly, telegramController.sendCode);
router.post('/auth/verify', adminOnly, telegramController.verifyCode);
router.post('/auth/logout', adminOnly, telegramController.logout);
router.get('/search', telegramController.search);
router.get('/search-global', telegramController.searchGlobal);
router.post('/join', adminOnly, telegramController.join);
router.get('/groups', telegramController.getGroups);
router.post('/scrape/:groupId', telegramController.scrape);
router.get('/messages/:groupId', telegramController.getMessages);
router.get('/discover', telegramController.discover);
router.post('/sync', telegramController.sync);
router.post('/check-pending', telegramController.checkPending);
router.post('/scrape-all', telegramController.scrapeAll);
router.post('/leave/:groupId', adminOnly, telegramController.leaveGroup);
router.post('/mark-read/:groupId', telegramController.markRead);
router.post('/rejoin/:groupId', adminOnly, telegramController.rejoinGroup);
router.delete('/group/:groupId', adminOnly, telegramController.deleteGroup);
router.get('/media/:groupId/:messageId', telegramController.getMedia);

module.exports = router;
