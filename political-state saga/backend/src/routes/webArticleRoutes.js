/**
 * /api/web-articles — on-demand web search for the Mentions → Web Articles
 * "Live" view.
 *
 * Separate from /api/news on purpose: /api/news reads this tenant's STORED
 * articles and every handler there is tenant-scoped. Nothing under this router
 * touches the database at all, so keeping them apart means a reviewer never has
 * to ask which of the two a given handler is.
 */
const express = require('express');
const router  = express.Router();
const { searchWebArticles } = require('../controllers/webArticleController');
const { protect } = require('../middleware/authMiddleware');

router.get('/search', protect, searchWebArticles);

module.exports = router;
