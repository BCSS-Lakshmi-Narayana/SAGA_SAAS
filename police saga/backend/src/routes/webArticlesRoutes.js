const express = require('express');
const router  = express.Router();
const {
  getHealth, getArticles, getSources, getArticleById, triggerScrape,
  getKeywords, addKeyword, removeKeyword, addKeywordLanguage, removeKeywordLanguage,
} = require('../controllers/webArticlesController');
const { protect } = require('../middleware/authMiddleware');

// static/action routes before /:id
router.get ('/health',  protect, getHealth);
router.get ('/sources', protect, getSources);
router.post('/scrape',  protect, triggerScrape);

// Keyword configuration. Mounted ahead of GET /:id like every other static
// path here, or '/keywords' would be read as an article id. The nested
// '/keywords/languages/:language' comes before '/keywords/:id' for the same
// reason within this group.
router.get   ('/keywords',                     protect, getKeywords);
router.post  ('/keywords',                     protect, addKeyword);
router.post  ('/keywords/languages',           protect, addKeywordLanguage);
router.delete('/keywords/languages/:language', protect, removeKeywordLanguage);
router.delete('/keywords/:id',                 protect, removeKeyword);

router.get ('/',        protect, getArticles);
router.get ('/:id',     protect, getArticleById);

module.exports = router;
