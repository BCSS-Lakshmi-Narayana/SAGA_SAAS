const express = require('express');
const router  = express.Router();
const c = require('../controllers/telegramController');
const { protect } = require('../middleware/authMiddleware');

// Telegram (Unified Saga API /telegram/*) — sources, collected messages and
// live MTProto search. Mounted at /api/telegram.
//
// Literal segments are registered ahead of their parameterised siblings
// ('/channels/search' before '/channels/:channelId/...', '/messages' before
// '/messages/:messageId'), the same ordering rule webArticlesRoutes.js follows.

// ── Stored messages (this tenant's MongoDB) ──────────────────────────────────
// The read path. Never calls the upstream, so what an analyst sees is this
// tenant's own ingested content rather than the shared upstream database.
router.get('/stored/messages',                       protect, c.listStoredMessages);
router.get('/stored/messages/:channelId/:messageId', protect, c.getStoredMessage);
router.get('/stored/channels',                       protect, c.listStoredChannels);
router.get('/stored/stats',                          protect, c.getStoredStats);

// ── Ingestion ────────────────────────────────────────────────────────────────
// Fetches through the upstream and stores the result above.
router.post('/ingest/messages',                    protect, c.ingestAllMessages);
router.post('/ingest/sources/:sourceId',           protect, c.ingestSourceMessages);
router.post('/ingest/search/global',               protect, c.ingestGlobalSearch);
router.post('/ingest/search/sources',              protect, c.ingestSourcesSearch);
router.post('/ingest/channels/:channelId/search',  protect, c.ingestChannelSearch);
router.post('/ingest/channel/messages',            protect, c.ingestChannelMessages);

// ── Direct upstream proxy ────────────────────────────────────────────────────

// Service status
router.get('/health', protect, c.getHealth);
router.get('/ready',  protect, c.getReadiness);
router.get('/status', protect, c.getStatus);

// Account authentication — platform administrator only, setup-time only
router.post('/auth/send-code',       protect, c.authSendCode);
router.post('/auth/verify-code',     protect, c.authVerifyCode);
router.post('/auth/verify-password', protect, c.authVerifyPassword);

// Stored messages (database reads)
router.get('/messages',             protect, c.listMessages);
router.get('/messages/:messageId',  protect, c.getMessage);

// Notifications
router.get ('/notifications',                      protect, c.listNotifications);
router.post('/notifications/:notificationId/read', protect, c.markNotificationRead);

// Live search
router.get ('/search/global',        protect, c.searchGlobal);
router.post('/search/sources',       protect, c.searchSources);
router.post('/search/results/save',  protect, c.saveSearchResult);

// Discovery
router.post('/discovery/extract-links', protect, c.extractLinks);
router.post('/invites/join',            protect, c.joinInvite);

// Channels — '/channels/search' is a literal and must precede the :channelId forms
router.get ('/channels/search',                              protect, c.discoverChannels);
router.post('/channels/:telegramId/register',                protect, c.registerChannel);
router.get ('/channels/:channelId/search',                   protect, c.searchChannel);
router.get ('/channels/:channelId/photo',                    protect, c.getChannelPhoto);
router.get ('/channels/:channelId/messages/:messageId/media', protect, c.getMessageMedia);

// Bots
router.post('/bots/:sourceId/start', protect, c.startBot);

// Sources
router.get   ('/sources',           protect, c.listSources);
router.post  ('/sources',           protect, c.createSource);
router.get   ('/sources/:sourceId', protect, c.getSource);
router.patch ('/sources/:sourceId', protect, c.updateSource);
router.delete('/sources/:sourceId', protect, c.deleteSource);

// Source access
router.get ('/sources/:sourceId/access-status',  protect, c.getAccessStatus);
router.post('/sources/:sourceId/check-access',   protect, c.checkAccess);
router.post('/sources/:sourceId/request-access', protect, c.requestAccess);

// Source monitoring
router.get ('/sources/:sourceId/monitoring-status', protect, c.getMonitoringStatus);
router.post('/sources/:sourceId/monitoring/start',  protect, c.startMonitoring);
router.post('/sources/:sourceId/monitoring/stop',   protect, c.stopMonitoring);

// Source messages and live search
router.get('/sources/:sourceId/messages', protect, c.listSourceMessages);
router.get('/sources/:sourceId/search',   protect, c.searchSource);

// Source backfill
router.post('/sources/:sourceId/backfill',        protect, c.startBackfill);
router.get ('/sources/:sourceId/backfill',        protect, c.listBackfillJobs);
router.get ('/sources/:sourceId/backfill/:jobId', protect, c.getBackfillJob);

// Provider API — live lookups that never read or write local storage
router.post('/provider/channel',          protect, c.providerResolveChannel);
router.post('/provider/channel/access',   protect, c.providerChannelAccess);
router.post('/provider/channel/messages', protect, c.providerChannelMessages);
router.post('/provider/message',          protect, c.providerMessage);
router.post('/provider/message/replies',  protect, c.providerMessageReplies);
router.post('/provider/resolve',          protect, c.providerResolveUrl);
router.post('/provider/invite/join',      protect, c.providerJoinInvite);
router.get ('/provider/search/channels',  protect, c.providerSearchChannels);
router.get ('/provider/search/messages',  protect, c.providerSearchMessages);

module.exports = router;
