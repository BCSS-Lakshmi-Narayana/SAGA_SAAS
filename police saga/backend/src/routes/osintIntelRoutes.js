const express = require('express');
const router  = express.Router();
const c = require('../controllers/osintIntelController');
const { protect } = require('../middleware/authMiddleware');

// OSINT Intelligence (Unified Saga API /osint/*) — identifier lookups and
// investigations. Mounted at /api/osint-intel.
//
// Separate from /api/osint-tools, which is the pre-existing Flask OSINT app and
// is untouched by this router.

// ── Stored findings (this tenant's MongoDB) ──────────────────────────────────
// The read path. Never calls the upstream.
router.get('/stored/findings',                    protect, c.listStoredFindings);
router.get('/stored/findings/:investigationId',   protect, c.getStoredFinding);
router.get('/stored/stats',                       protect, c.getStoredStats);

// ── Ingestion ────────────────────────────────────────────────────────────────
// Runs a lookup upstream, then stores the investigation it produced.
router.post('/ingest/lookup/:type',                     protect, c.ingestLookup);
router.post('/ingest/investigations',                   protect, c.ingestAllInvestigations);
router.post('/ingest/investigations/:investigationId',  protect, c.ingestInvestigation);

// ── Direct upstream proxy ────────────────────────────────────────────────────

// Service status — '/sources/health' is registered with the other status routes
// but is a distinct upstream endpoint (per-adapter health, not process health).
router.get('/health',         protect, c.getHealth);
router.get('/ready',          protect, c.getReadiness);
router.get('/sources/health', protect, c.getSourceHealth);
router.get('/metrics',        protect, c.getMetrics);

// Identifier lookups — each starts an investigation and returns its first results
router.post('/lookup/email',    protect, c.lookupEmail);
router.post('/lookup/phone',    protect, c.lookupPhone);
router.post('/lookup/username', protect, c.lookupUsername);
router.post('/lookup/domain',   protect, c.lookupDomain);
router.post('/lookup/person',   protect, c.lookupPerson);

// Search
router.get ('/search', protect, c.searchGet);
router.post('/search', protect, c.searchPost);

// Utilities
router.post('/utils/pwned-password', protect, c.checkPwnedPassword);

// Investigations
router.get ('/investigations',                             protect, c.listInvestigations);
router.post('/investigations',                             protect, c.createInvestigation);
router.get ('/investigations/:investigationId',            protect, c.getInvestigation);
router.get ('/investigations/:investigationId/status',     protect, c.getInvestigationStatus);
router.get ('/investigations/:investigationId/graph',      protect, c.getInvestigationGraph);
router.get ('/investigations/:investigationId/timeline',   protect, c.getInvestigationTimeline);
router.get ('/investigations/:investigationId/report',     protect, c.getInvestigationReport);
router.put ('/investigations/:investigationId/notes',      protect, c.updateInvestigationNotes);
router.post('/investigations/:investigationId/cancel',     protect, c.cancelInvestigation);

module.exports = router;
