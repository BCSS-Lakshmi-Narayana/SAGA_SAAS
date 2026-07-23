const express = require('express');
const router  = express.Router();
const {
  getArticles, getStats,
  clearAll, deleteArticle,
  getKeywords, addKeyword, toggleKeyword, deleteKeyword,
  getLanguages, addLanguage, deleteLanguage,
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

router.get   ('/stats',         protect, getStats);
router.delete('/clear-all',     protect, clearAll);

router.get   ('/',              protect, getArticles);
router.delete('/:id',           protect, deleteArticle);

module.exports = router;
