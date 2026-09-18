const express = require('express');
const router  = express.Router();
const c = require('../controllers/bluwebController');
const { protect } = require('../middleware/authMiddleware');

// Bluweb (Unified Saga API /scrape/*) — web crawling and document intelligence.
// Mounted at /api/bluweb. Every route is authenticated here; the upstream is
// only ever reached by this backend, never by the browser.
//
// Static segments are registered before their parameterised siblings so that
// e.g. '/search/instant' is not swallowed by another pattern, matching the
// ordering convention in webArticlesRoutes.js.

// ── Stored content (this tenant's MongoDB) ───────────────────────────────────
// The read path. Serves what this tenant has ingested; never calls Bluweb.
router.get('/stored/documents',             protect, c.listStoredDocuments);
router.get('/stored/documents/:documentId', protect, c.getStoredDocument);
router.get('/stored/entities',              protect, c.listStoredEntities);
router.get('/stored/stories',               protect, c.listStoredStories);
router.get('/stored/stats',                 protect, c.getStoredStats);

// ── Ingestion ────────────────────────────────────────────────────────────────
// The write path. Calls Bluweb to fetch, then stores the result above.
router.post('/ingest/crawl',              protect, c.ingestCrawl);
router.post('/ingest/documents',          protect, c.ingestDocuments);
router.post('/ingest/instant',            protect, c.ingestInstant);
router.post('/ingest/sources/:sourceId',  protect, c.ingestSource);

// ── Direct upstream proxy ────────────────────────────────────────────────────
// Live operations and control-plane calls that have no stored equivalent.

// Service status
router.get('/health',        protect, c.getHealth);
router.get('/health/live',   protect, c.getLiveness);
router.get('/health/ready',  protect, c.getReadiness);
router.get('/metrics',       protect, c.getMetrics);

// Crawls
router.get ('/crawls',                  protect, c.listCrawls);
router.post('/crawls',                  protect, c.createCrawl);
router.get ('/crawls/:crawlId',         protect, c.getCrawl);
router.post('/crawls/:crawlId/cancel',  protect, c.cancelCrawl);
router.get ('/crawls/:crawlId/pages',   protect, c.listCrawlPages);

// Documents, their versions and diffs
router.get('/documents',                                    protect, c.listDocuments);
router.get('/documents/:documentId',                        protect, c.getDocument);
router.get('/documents/:documentId/versions',               protect, c.listDocumentVersions);
router.get('/documents/:documentId/versions/:versionNumber', protect, c.getDocumentVersion);
router.get('/documents/:documentId/changes',                protect, c.listDocumentChanges);
router.get('/documents/:documentId/diff',                   protect, c.diffDocument);

// Pre-flight capability assessment (required before a source can be created)
router.post('/preflight',              protect, c.runPreflight);
router.get ('/preflight/:preflightId', protect, c.getPreflight);

// Search over collected documents
router.post('/search',         protect, c.search);
router.post('/search/instant', protect, c.instantSearch);

// Monitored sources
router.get   ('/sources',                      protect, c.listSources);
router.post  ('/sources',                      protect, c.createSource);
router.get   ('/sources/:sourceId',            protect, c.getSource);
router.patch ('/sources/:sourceId',            protect, c.updateSource);
router.delete('/sources/:sourceId',            protect, c.deleteSource);
router.get   ('/sources/:sourceId/events',     protect, c.listSourceEvents);
router.get   ('/sources/:sourceId/statistics', protect, c.getSourceStatistics);
router.post  ('/sources/:sourceId/start',      protect, c.startSource);
router.post  ('/sources/:sourceId/pause',      protect, c.pauseSource);
router.post  ('/sources/:sourceId/resume',     protect, c.resumeSource);

// Entities extracted from collected documents
router.get('/entities',                      protect, c.listEntities);
router.get('/entities/:entityId',            protect, c.getEntity);
router.get('/entities/:entityId/documents',  protect, c.getEntityDocuments);
router.get('/entities/:entityId/stories',    protect, c.getEntityStories);

// Stories — documents clustered into one developing narrative
router.get('/stories',                    protect, c.listStories);
router.get('/stories/:storyId',           protect, c.getStory);
router.get('/stories/:storyId/documents', protect, c.getStoryDocuments);
router.get('/stories/:storyId/entities',  protect, c.getStoryEntities);
router.get('/stories/:storyId/sources',   protect, c.getStorySources);
router.get('/stories/:storyId/timeline',  protect, c.getStoryTimeline);

// Domain-level crawl intelligence
router.get('/domains/:domain/profile',      protect, c.getDomainProfile);
router.get('/domains/:domain/capabilities', protect, c.getDomainCapabilities);

module.exports = router;
