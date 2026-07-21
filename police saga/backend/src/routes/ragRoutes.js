const express = require('express');
const router = express.Router();
const ragController = require('../controllers/ragController');
const { protect, authorize } = require('../middleware/authMiddleware');

// All RAG routes require authentication
router.use(protect);

// Harmless metadata — available to any authenticated user.
router.get('/health', ragController.health);
router.get('/collections', ragController.collections);

// The RAG/AI corpus (Python vector store) is partitioned per tenant only, NOT
// per district — an officer's AI query would run over the whole state's data.
// Until the vector store carries per-chunk district metadata, restrict the
// data-querying endpoints to admin (State Admin) to prevent cross-district leaks.
// TODO(district-rag): add district metadata to vector chunks + pass req.user.districts
// through so officers can safely use the AI assistant scoped to their district.
router.use(authorize('admin'));

router.post('/query', ragController.query);
router.post('/query/async', ragController.queryAsync);
router.post('/top-alerts/by-category', ragController.topAlertsByCategory);
router.get('/top-alerts/cached', ragController.topAlertsCached);
router.get('/jobs', ragController.listJobs);
router.get('/jobs/:id', ragController.getJob);
router.delete('/jobs/:id', ragController.deleteJob);
router.post('/ingest', ragController.ingest);
router.get('/stats', ragController.stats);

module.exports = router;
