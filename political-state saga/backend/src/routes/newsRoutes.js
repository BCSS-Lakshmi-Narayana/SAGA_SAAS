const express = require('express');
const router  = express.Router();
const {
  getArticles, getStats,
  clearAll, deleteArticle,
  getKeywords, addKeyword, toggleKeyword, deleteKeyword,
  getLanguages, addLanguage, deleteLanguage,
  analyzePending, getFacets,
  getConstituencyDistrictNews,
} = require('../controllers/newsController');
const { protect } = require('../middleware/authMiddleware');

// keyword + language routes must come before /:id
router.get   ('/keywords',      protect, getKeywords);
router.post  ('/keywords',      protect, addKeyword);
router.patch ('/keywords/:id',  protect, toggleKeyword);
router.delete('/keywords/:id',  protect, deleteKeyword);

// RSS keyword languages — fully DB-managed, add/delete at runtime.
router.get   ('/languages',       protect, getLanguages);
router.post  ('/languages',       protect, addLanguage);
router.delete('/languages/:code', protect, deleteLanguage);

// Sentiment + location enrichment (tenant-scoped) — before the '/:id' route.
router.post  ('/analyze',       protect, analyzePending);
// Filter options derived from this tenant's own articles (no static lists).
router.get   ('/facets',        protect, getFacets);

// District coverage for one seat — which outlets are writing about it and what
// they are saying. Scoped per seat; see the handler for how it fails closed.
router.get   ('/constituency/:constituency', protect, getConstituencyDistrictNews);

router.get   ('/stats',         protect, getStats);
router.delete('/clear-all',     protect, clearAll);

router.get   ('/',              protect, getArticles);
router.delete('/:id',           protect, deleteArticle);

module.exports = router;
