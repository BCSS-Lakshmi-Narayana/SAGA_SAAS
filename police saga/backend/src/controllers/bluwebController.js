const {
  clientFor, tenantHeaders, requireTenant, requireWriteAccess,
  canWrite, forwardError, pickParams, pickBody, SLOW_TIMEOUT_MS,
} = require('../services/unifiedApiService');
const BluwebDocument = require('../models/BluwebDocument');
const bluwebIngest = require('../services/unifiedIngest/bluwebIngest');
const { runIngestion, lastRun } = require('../services/unifiedIngest/ingestRunner');
const { paging, dateRange, contains, findPage } = require('../services/unifiedIngest/storeQuery');

// Bluweb — the web-crawling service of the Unified Saga API, mounted upstream at
// /scrape. Crawls sites, versions every fetched document, diffs changes between
// versions, extracts entities and clusters documents into stories.
//
// Every operation below mirrors one real upstream endpoint: same method, same
// path, same parameters. Nothing is merged into a generic passthrough, because
// the parameters and the roles allowed to call them genuinely differ per route.
const bluwebApi = clientFor('scrape');

const TAG = 'Bluweb';

/** Wraps a handler in the tenant guard and the shared upstream error mapping. */
const read = (name, handler) => async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

/** Same, but the caller must additionally hold a write role. */
const write = (name, handler) => async (req, res) => {
  if (!requireWriteAccess(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

const id = (value) => encodeURIComponent(value);

// ── Health / service status ───────────────────────────────────────────────────

// GET /api/bluweb/health  ->  GET /scrape/health
exports.getHealth = async (req, res) => {
  try {
    if (!requireTenant(req, res)) return;
    const { data } = await bluwebApi.get('/health', tenantHeaders(req));
    res.json({ ...data, can_manage: canWrite(req.user) });
  } catch (err) {
    console.error(`[${TAG}] getHealth error:`, err.message);
    res.status(503).json({ status: 'error', message: 'Bluweb service is not reachable' });
  }
};

// GET /api/bluweb/health/live  ->  GET /scrape/health/live
exports.getLiveness = read('check liveness', async (req, res) => {
  const { data } = await bluwebApi.get('/health/live', tenantHeaders(req));
  res.json(data);
});

// GET /api/bluweb/health/ready  ->  GET /scrape/health/ready
exports.getReadiness = read('check readiness', async (req, res) => {
  const { data } = await bluwebApi.get('/health/ready', tenantHeaders(req));
  res.json(data);
});

// GET /api/bluweb/metrics  ->  GET /scrape/metrics   (Prometheus text, admin-only)
exports.getMetrics = write('fetch metrics', async (req, res) => {
  const upstream = await bluwebApi.get('/metrics', {
    ...tenantHeaders(req),
    responseType: 'text',
  });
  res.type('text/plain').send(upstream.data);
});

// ── Crawls ────────────────────────────────────────────────────────────────────

// GET /api/bluweb/crawls  ->  GET /scrape/api/v1/crawls
exports.listCrawls = read('list crawls', async (req, res) => {
  const { data } = await bluwebApi.get('/api/v1/crawls', tenantHeaders(req));
  res.json(data);
});

// POST /api/bluweb/crawls  ->  POST /scrape/api/v1/crawls
// Body: { url*, max_pages, max_depth, same_domain_only } -> 202 Accepted
exports.createCrawl = write('start crawl', async (req, res) => {
  const body = pickBody(req.body, ['url', 'max_pages', 'max_depth', 'same_domain_only']);
  if (!body.url) return res.status(400).json({ message: 'url is required' });

  const { data } = await bluwebApi.post('/api/v1/crawls', body, tenantHeaders(req));
  res.status(202).json(data);
});

// GET /api/bluweb/crawls/:crawlId  ->  GET /scrape/api/v1/crawls/{crawl_id}
exports.getCrawl = read('fetch crawl', async (req, res) => {
  const { data } = await bluwebApi.get(`/api/v1/crawls/${id(req.params.crawlId)}`, tenantHeaders(req));
  res.json(data);
});

// POST /api/bluweb/crawls/:crawlId/cancel  ->  POST /scrape/api/v1/crawls/{crawl_id}/cancel
exports.cancelCrawl = write('cancel crawl', async (req, res) => {
  const { data } = await bluwebApi.post(
    `/api/v1/crawls/${id(req.params.crawlId)}/cancel`, null, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/crawls/:crawlId/pages  ->  GET /scrape/api/v1/crawls/{crawl_id}/pages
exports.listCrawlPages = read('list crawl pages', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/crawls/${id(req.params.crawlId)}/pages`, tenantHeaders(req),
  );
  res.json(data);
});

// ── Documents ─────────────────────────────────────────────────────────────────

// GET /api/bluweb/documents  ->  GET /scrape/api/v1/documents
// Query: crawl_id, source_id, domain, page_type
exports.listDocuments = read('list documents', async (req, res) => {
  const { data } = await bluwebApi.get('/api/v1/documents', {
    params: pickParams(req.query, ['crawl_id', 'source_id', 'domain', 'page_type']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/bluweb/documents/:documentId  ->  GET /scrape/api/v1/documents/{document_id}
exports.getDocument = read('fetch document', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/documents/${id(req.params.documentId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/documents/:documentId/versions  ->  .../versions
exports.listDocumentVersions = read('list document versions', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/documents/${id(req.params.documentId)}/versions`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/documents/:documentId/versions/:versionNumber
exports.getDocumentVersion = read('fetch document version', async (req, res) => {
  const { documentId, versionNumber } = req.params;
  const { data } = await bluwebApi.get(
    `/api/v1/documents/${id(documentId)}/versions/${id(versionNumber)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/documents/:documentId/changes  ->  .../changes
// Query: severity, change_type, from, to
exports.listDocumentChanges = read('list document changes', async (req, res) => {
  const { data } = await bluwebApi.get(`/api/v1/documents/${id(req.params.documentId)}/changes`, {
    params: pickParams(req.query, ['severity', 'change_type', 'from', 'to']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/bluweb/documents/:documentId/diff  ->  .../diff
// Query: from_version*, to_version*  (both required upstream)
exports.diffDocument = read('diff document', async (req, res) => {
  const { from_version, to_version } = req.query;
  if (from_version === undefined || to_version === undefined) {
    return res.status(400).json({ message: 'from_version and to_version are required' });
  }
  const { data } = await bluwebApi.get(`/api/v1/documents/${id(req.params.documentId)}/diff`, {
    params: { from_version, to_version },
    ...tenantHeaders(req),
  });
  res.json(data);
});

// ── Sources (monitored sites on a recurring crawl schedule) ───────────────────

// GET /api/bluweb/sources  ->  GET /scrape/api/v1/sources
exports.listSources = read('list sources', async (req, res) => {
  const { data } = await bluwebApi.get('/api/v1/sources', tenantHeaders(req));
  res.json(data);
});

// POST /api/bluweb/sources  ->  POST /scrape/api/v1/sources
// Body: { name*, url*, preflight_id*, source_type, interval_seconds,
//         max_interval_seconds, crawl_policy } -> 201
// preflight_id is mandatory upstream: a source may only be created from a
// pre-flight report that already proved the site is crawlable.
exports.createSource = write('create source', async (req, res) => {
  const body = pickBody(req.body, [
    'name', 'url', 'preflight_id', 'source_type',
    'interval_seconds', 'max_interval_seconds', 'crawl_policy',
  ]);
  const missing = ['name', 'url', 'preflight_id'].filter((k) => !body[k]);
  if (missing.length) {
    return res.status(400).json({ message: `Missing required field(s): ${missing.join(', ')}` });
  }
  const { data } = await bluwebApi.post('/api/v1/sources', body, tenantHeaders(req));
  res.status(201).json(data);
});

// GET /api/bluweb/sources/:sourceId  ->  GET /scrape/api/v1/sources/{source_id}
exports.getSource = read('fetch source', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/sources/${id(req.params.sourceId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// PATCH /api/bluweb/sources/:sourceId  ->  PATCH /scrape/api/v1/sources/{source_id}
// Body: { name, source_type, crawl_policy }
exports.updateSource = write('update source', async (req, res) => {
  const body = pickBody(req.body, ['name', 'source_type', 'crawl_policy']);
  const { data } = await bluwebApi.patch(
    `/api/v1/sources/${id(req.params.sourceId)}`, body, tenantHeaders(req),
  );
  res.json(data);
});

// DELETE /api/bluweb/sources/:sourceId  ->  204 No Content
exports.deleteSource = write('delete source', async (req, res) => {
  await bluwebApi.delete(`/api/v1/sources/${id(req.params.sourceId)}`, tenantHeaders(req));
  res.status(204).send();
});

// GET /api/bluweb/sources/:sourceId/events  ->  .../events
exports.listSourceEvents = read('list source events', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/sources/${id(req.params.sourceId)}/events`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/sources/:sourceId/statistics  ->  .../statistics
exports.getSourceStatistics = read('fetch source statistics', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/sources/${id(req.params.sourceId)}/statistics`, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/bluweb/sources/:sourceId/start  ->  .../start
exports.startSource = write('start source', async (req, res) => {
  const { data } = await bluwebApi.post(
    `/api/v1/sources/${id(req.params.sourceId)}/start`, null, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/bluweb/sources/:sourceId/pause  ->  .../pause
exports.pauseSource = write('pause source', async (req, res) => {
  const { data } = await bluwebApi.post(
    `/api/v1/sources/${id(req.params.sourceId)}/pause`, null, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/bluweb/sources/:sourceId/resume  ->  .../resume
exports.resumeSource = write('resume source', async (req, res) => {
  const { data } = await bluwebApi.post(
    `/api/v1/sources/${id(req.params.sourceId)}/resume`, null, tenantHeaders(req),
  );
  res.json(data);
});

// ── Pre-flight (capability assessment before committing to a source) ──────────

// POST /api/bluweb/preflight  ->  POST /scrape/api/v1/preflight   { url* } -> 201
// Fetches and probes the target live, so it uses the long timeout.
exports.runPreflight = write('run pre-flight', async (req, res) => {
  const url = req.body?.url;
  if (!url) return res.status(400).json({ message: 'url is required' });

  const { data } = await bluwebApi.post('/api/v1/preflight', { url }, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.status(201).json(data);
});

// GET /api/bluweb/preflight/:preflightId  ->  GET /scrape/api/v1/preflight/{preflight_id}
exports.getPreflight = read('fetch pre-flight report', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/preflight/${id(req.params.preflightId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// ── Search ────────────────────────────────────────────────────────────────────

// POST /api/bluweb/search  ->  POST /scrape/api/v1/search
// Body: { query, domain, source_id, language, date_from, date_to, limit, offset }
// Searches already-collected documents — a database read, not a live crawl.
exports.search = read('run search', async (req, res) => {
  const body = pickBody(req.body, [
    'query', 'domain', 'source_id', 'language', 'date_from', 'date_to', 'limit', 'offset',
  ]);
  const { data } = await bluwebApi.post('/api/v1/search', body, tenantHeaders(req));
  res.json(data);
});

// POST /api/bluweb/search/instant  ->  POST /scrape/api/v1/search/instant
// Body: { url*, query, max_pages, wait_seconds }
// Crawls the URL on the spot and searches what it collected — genuinely slow.
exports.instantSearch = write('run instant search', async (req, res) => {
  const body = pickBody(req.body, ['url', 'query', 'max_pages', 'wait_seconds']);
  if (!body.url) return res.status(400).json({ message: 'url is required' });

  const { data } = await bluwebApi.post('/api/v1/search/instant', body, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// ── Entities (people/orgs/places extracted from collected documents) ──────────

// GET /api/bluweb/entities  ->  GET /scrape/api/v1/entities    Query: entity_type
exports.listEntities = read('list entities', async (req, res) => {
  const { data } = await bluwebApi.get('/api/v1/entities', {
    params: pickParams(req.query, ['entity_type']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/bluweb/entities/:entityId  ->  GET /scrape/api/v1/entities/{entity_id}
exports.getEntity = read('fetch entity', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/entities/${id(req.params.entityId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/entities/:entityId/documents  ->  .../documents
exports.getEntityDocuments = read('fetch entity documents', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/entities/${id(req.params.entityId)}/documents`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/entities/:entityId/stories  ->  .../stories
exports.getEntityStories = read('fetch entity stories', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/entities/${id(req.params.entityId)}/stories`, tenantHeaders(req),
  );
  res.json(data);
});

// ── Stories (documents clustered into one developing narrative) ───────────────

// GET /api/bluweb/stories  ->  GET /scrape/api/v1/stories    Query: status, from, to
exports.listStories = read('list stories', async (req, res) => {
  const { data } = await bluwebApi.get('/api/v1/stories', {
    params: pickParams(req.query, ['status', 'from', 'to']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/bluweb/stories/:storyId  ->  GET /scrape/api/v1/stories/{story_id}
exports.getStory = read('fetch story', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/stories/${id(req.params.storyId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/stories/:storyId/documents  ->  .../documents
exports.getStoryDocuments = read('fetch story documents', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/stories/${id(req.params.storyId)}/documents`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/stories/:storyId/entities  ->  .../entities
exports.getStoryEntities = read('fetch story entities', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/stories/${id(req.params.storyId)}/entities`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/stories/:storyId/sources  ->  .../sources
exports.getStorySources = read('fetch story sources', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/stories/${id(req.params.storyId)}/sources`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/stories/:storyId/timeline  ->  .../timeline
exports.getStoryTimeline = read('fetch story timeline', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/stories/${id(req.params.storyId)}/timeline`, tenantHeaders(req),
  );
  res.json(data);
});

// ── Domain intelligence ───────────────────────────────────────────────────────

// GET /api/bluweb/domains/:domain/profile  ->  GET /scrape/api/v1/domains/{domain}/profile
exports.getDomainProfile = read('fetch domain profile', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/domains/${id(req.params.domain)}/profile`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/bluweb/domains/:domain/capabilities  ->  .../capabilities
exports.getDomainCapabilities = read('fetch domain capabilities', async (req, res) => {
  const { data } = await bluwebApi.get(
    `/api/v1/domains/${id(req.params.domain)}/capabilities`, tenantHeaders(req),
  );
  res.json(data);
});

// ══ Ingestion ════════════════════════════════════════════════════════════════
// Bluweb is used to FETCH; what it returns is written to this tenant's own
// collection. Everything under /stored below is then served from there, so no
// user-facing read ever depends on Bluweb's Postgres.

// POST /api/bluweb/ingest/crawl   { url*, max_pages, max_depth, same_domain_only,
//                                   wait_seconds, max_documents }
// Starts a crawl, waits for it, then stores the documents it produced.
exports.ingestCrawl = write('ingest crawl', async (req, res) => {
  const options = pickBody(req.body, [
    'url', 'max_pages', 'max_depth', 'same_domain_only', 'wait_seconds', 'max_documents',
  ]);
  if (!options.url) return res.status(400).json({ message: 'url is required' });

  const result = await runIngestion({
    req, service: 'bluweb', operation: 'crawl', params: options,
    fetch: () => bluwebIngest.ingestCrawl(req, options),
  });
  res.status(202).json(result);
});

// POST /api/bluweb/ingest/documents   { crawl_id, source_id, domain, page_type, max_documents }
// Pulls documents already crawled upstream into this tenant's collection.
exports.ingestDocuments = write('ingest documents', async (req, res) => {
  const filters = pickBody(req.body, [
    'crawl_id', 'source_id', 'domain', 'page_type', 'max_documents',
  ]);

  const result = await runIngestion({
    req, service: 'bluweb', operation: 'documents', params: filters,
    fetch: () => bluwebIngest.ingestDocuments(req, filters),
  });
  res.json(result);
});

// POST /api/bluweb/ingest/instant   { url*, query, max_pages, wait_seconds, max_documents }
exports.ingestInstant = write('ingest instant search', async (req, res) => {
  const options = pickBody(req.body, [
    'url', 'query', 'max_pages', 'wait_seconds', 'max_documents',
  ]);
  if (!options.url) return res.status(400).json({ message: 'url is required' });

  const result = await runIngestion({
    req, service: 'bluweb', operation: 'instant_search', params: options,
    fetch: () => bluwebIngest.ingestInstantSearch(req, options),
  });
  res.json(result);
});

// POST /api/bluweb/ingest/sources/:sourceId   { max_documents }
exports.ingestSource = write('ingest source documents', async (req, res) => {
  const { sourceId } = req.params;
  const options = pickBody(req.body, ['max_documents']);

  const result = await runIngestion({
    req, service: 'bluweb', operation: 'source', params: { source_id: sourceId, ...options },
    fetch: () => bluwebIngest.ingestSource(req, sourceId, options),
  });
  res.json(result);
});

// ══ Stored content (this tenant's MongoDB) ═══════════════════════════════════

// GET /api/bluweb/stored/documents
// Query: q, domain, source_id, crawl_id, page_type, language, entity, entity_type,
//        story_id, date_from, date_to, limit, offset|page
exports.listStoredDocuments = read('list stored documents', async (req, res) => {
  const filter = { tenant_id: req.tenantId };

  const { q, domain, source_id, crawl_id, page_type, language,
          entity, entity_type, story_id, date_from, date_to } = req.query;

  if (domain) filter.domain = domain;
  if (source_id) filter.source_id = source_id;
  if (crawl_id) filter.crawl_id = crawl_id;
  if (page_type) filter.page_type = page_type;
  if (language) filter.language = language;
  if (entity) filter['entities.name'] = contains(entity);
  if (entity_type) filter['entities.entity_type'] = entity_type;
  if (story_id) filter['story.story_id'] = story_id;

  const published = dateRange(date_from, date_to);
  if (published) filter.published_at = published;

  if (q) filter.$or = [{ title: contains(q) }, { content: contains(q) }];

  // The body of every document would make a list response enormous; the full
  // text is available from the single-document endpoint below.
  const page = await findPage(BluwebDocument, filter, paging(req.query), {
    sort: { published_at: -1, fetched_at: -1 },
    projection: { content: 0 },
  });

  res.json({ ...page, can_manage: canWrite(req.user) });
});

// GET /api/bluweb/stored/documents/:documentId   (full record, including content)
exports.getStoredDocument = read('fetch stored document', async (req, res) => {
  const doc = await BluwebDocument.findOne({
    tenant_id: req.tenantId,
    document_id: req.params.documentId,
  }).lean();

  if (!doc) return res.status(404).json({ message: 'Document not found in stored content' });
  res.json(doc);
});

// GET /api/bluweb/stored/entities
// Entities are denormalised onto documents, so the distinct list is an
// aggregation over them rather than a collection of its own.
exports.listStoredEntities = read('list stored entities', async (req, res) => {
  const match = { tenant_id: req.tenantId };
  if (req.query.entity_type) match['entities.entity_type'] = req.query.entity_type;

  const limit = Math.min(Number(req.query.limit) || 100, 500);

  const entities = await BluwebDocument.aggregate([
    { $match: match },
    { $unwind: '$entities' },
    ...(req.query.entity_type ? [{ $match: { 'entities.entity_type': req.query.entity_type } }] : []),
    { $group: {
      _id: { entity_id: '$entities.entity_id', name: '$entities.name', entity_type: '$entities.entity_type' },
      document_count: { $sum: 1 },
      last_seen: { $max: '$published_at' },
    } },
    { $sort: { document_count: -1 } },
    { $limit: limit },
    { $project: {
      _id: 0,
      entity_id: '$_id.entity_id',
      name: '$_id.name',
      entity_type: '$_id.entity_type',
      document_count: 1,
      last_seen: 1,
    } },
  ]);

  res.json({ items: entities, total: entities.length });
});

// GET /api/bluweb/stored/stories   (same approach as entities above)
exports.listStoredStories = read('list stored stories', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);

  const stories = await BluwebDocument.aggregate([
    { $match: { tenant_id: req.tenantId, 'story.story_id': { $ne: null } } },
    { $group: {
      _id: { story_id: '$story.story_id', title: '$story.title' },
      document_count: { $sum: 1 },
      first_seen: { $min: '$published_at' },
      last_activity: { $max: '$published_at' },
      domains: { $addToSet: '$domain' },
    } },
    { $sort: { last_activity: -1 } },
    { $limit: limit },
    { $project: {
      _id: 0,
      story_id: '$_id.story_id',
      title: '$_id.title',
      document_count: 1,
      first_seen: 1,
      last_activity: 1,
      domains: 1,
    } },
  ]);

  res.json({ items: stories, total: stories.length });
});

// GET /api/bluweb/stored/stats   — what this tenant holds, and when it last pulled.
exports.getStoredStats = read('fetch stored stats', async (req, res) => {
  const [total, byDomain, run] = await Promise.all([
    BluwebDocument.countDocuments({ tenant_id: req.tenantId }),
    BluwebDocument.aggregate([
      { $match: { tenant_id: req.tenantId } },
      { $group: { _id: '$domain', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 },
      { $project: { _id: 0, domain: '$_id', count: 1 } },
    ]),
    lastRun(req.tenantId, 'bluweb'),
  ]);

  res.json({ total_documents: total, by_domain: byDomain, last_ingestion: run, can_manage: canWrite(req.user) });
});
