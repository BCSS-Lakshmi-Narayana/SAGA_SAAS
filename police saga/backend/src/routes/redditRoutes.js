const express = require('express');
const router  = express.Router();
const c = require('../controllers/redditController');
const { protect } = require('../middleware/authMiddleware');

// Reddit (Unified Saga API /reddit/*) — read-only Reddit intelligence.
// Mounted at /api/reddit.
//
// Two transports, deliberately kept visible to the caller rather than merged:
// the OAuth routes need Reddit app credentials upstream, the /rss/* routes do
// not. GET /ready reports which of the two is currently usable.

// ── Stored content (this tenant's MongoDB) ───────────────────────────────────
// The read path. Never calls Reddit.
router.get('/stored/content',                  protect, c.listStoredContent);
router.get('/stored/content/:kind/:contentId', protect, c.getStoredContent);
router.get('/stored/stats',                    protect, c.getStoredStats);

// ── Ingestion ────────────────────────────────────────────────────────────────
// Fetches from Reddit and stores the result above.
router.post('/ingest/search/posts',      protect, c.ingestSearchPosts);
router.post('/ingest/search/subreddits', protect, c.ingestSearchSubreddits);
router.post('/ingest/subreddit/posts',   protect, c.ingestSubredditPosts);
router.post('/ingest/user',              protect, c.ingestUserActivity);
router.post('/ingest/post',              protect, c.ingestPostThread);
router.post('/ingest/rss/monitor',       protect, c.ingestRssMonitor);
router.post('/ingest/rss/event',         protect, c.ingestRssMonitor);

// ── Direct upstream proxy ────────────────────────────────────────────────────

// Service status
router.get('/health', protect, c.getHealth);
router.get('/ready',  protect, c.getReadiness);
router.get('/status', protect, c.getStatus);

// Search (OAuth) — '/search/posts' and '/search/subreddits' before '/search'
// would be equivalent here since all three are literal paths, but the specific
// ones are listed first to match the ordering convention used across this repo.
router.get('/search/posts',      protect, c.searchPosts);
router.get('/search/subreddits', protect, c.searchSubreddits);
router.get('/search',            protect, c.search);

// RSS monitoring (no Reddit credentials required)
router.get ('/rss/search',  protect, c.rssSearch);
router.post('/rss/monitor', protect, c.rssMonitor);
router.post('/rss/event',   protect, c.rssEvent);

// Content lookup (OAuth)
router.post('/post/comments', protect, c.getPostComments);
router.post('/post',          protect, c.getPost);
router.post('/comment',       protect, c.getComment);
router.post('/resolve',       protect, c.resolveUrl);

// Subreddits (OAuth)
router.post('/subreddit/access', protect, c.checkSubredditAccess);
router.post('/subreddit/posts',  protect, c.getSubredditPosts);
router.post('/subreddit',        protect, c.getSubreddit);

// Users (OAuth)
router.post('/user/posts',    protect, c.getUserPosts);
router.post('/user/comments', protect, c.getUserComments);
router.post('/user',          protect, c.getUser);

module.exports = router;
