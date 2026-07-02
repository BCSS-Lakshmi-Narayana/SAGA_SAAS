const express = require('express');
const router  = express.Router();
const {
  getArticles, getStats,
  clearAll, deleteArticle,
  getKeywords, addKeyword, toggleKeyword, deleteKeyword,
} = require('../controllers/newsController');
const { protect } = require('../middleware/authMiddleware');

// keyword routes must come before /:id
router.get   ('/keywords',      protect, getKeywords);
router.post  ('/keywords',      protect, addKeyword);
router.patch ('/keywords/:id',  protect, toggleKeyword);
router.delete('/keywords/:id',  protect, deleteKeyword);

router.get   ('/stats',         protect, getStats);
router.delete('/clear-all',     protect, clearAll);

router.get   ('/',              protect, getArticles);
router.delete('/:id',           protect, deleteArticle);

module.exports = router;
