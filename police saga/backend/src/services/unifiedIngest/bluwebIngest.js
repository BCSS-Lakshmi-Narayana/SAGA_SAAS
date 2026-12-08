const { clientFor, tenantHeaders, SLOW_TIMEOUT_MS } = require('../unifiedApiService');
const BluwebDocument = require('../../models/BluwebDocument');
const { upsertMany, mergeSummaries } = require('./ingestRunner');

// Pulls crawled web content out of Bluweb and into this tenant's database.
//
// Bluweb's API is the transport, not the store: we call it to fetch, write what
// comes back here, and every user-facing read afterwards runs against
// BluwebDocument. Nothing in the read path touches Bluweb's Postgres.
const api = () => clientFor('scrape');

const KEY = ['document_id'];

// A crawl of 100 pages means 100 version fetches to get the actual text, so
// ingestion is bounded and the caller is told when it hit the ceiling.
const DEFAULT_MAX_DOCUMENTS = 50;
const HARD_MAX_DOCUMENTS = 500;
const CONTENT_CONCURRENCY = 6;

/** Run `worker` over `items` with a bounded number in flight. */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      try {
        results[index] = await worker(items[index], index);
      } catch (err) {
        // One document failing to yield its text must not lose the other 49.
        results[index] = { __error: err.message };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/**
 * Bluweb exposes a document's extracted text only on a version record, so the
 * list response alone would store metadata with nothing to search. One lookup
 * per document fills it in.
 */
async function fetchContent(req, doc) {
  if (!doc.document_id || !doc.current_version) return {};
  const { data } = await api().get(
    `/api/v1/documents/${encodeURIComponent(doc.document_id)}`
    + `/versions/${encodeURIComponent(doc.current_version)}`,
    tenantHeaders(req),
  );
  return { content: data?.content, content_hash: data?.content_hash };
}

/**
 * Entity and story names are fetched once per ingestion and denormalised onto
 * each document, rather than one lookup per reference — a 50-document batch
 * commonly references the same handful of entities.
 */
async function buildLookups(req) {
  const [entities, stories] = await Promise.all([
    api().get('/api/v1/entities', tenantHeaders(req)).then((r) => r.data).catch(() => []),
    api().get('/api/v1/stories', tenantHeaders(req)).then((r) => r.data).catch(() => []),
  ]);

  const entityById = new Map();
  (Array.isArray(entities) ? entities : []).forEach((e) => {
    entityById.set(e.entity_id, { entity_id: e.entity_id, name: e.canonical_name, entity_type: e.entity_type });
  });

  const storyById = new Map();
  (Array.isArray(stories) ? stories : []).forEach((s) => {
    storyById.set(s.story_id, { story_id: s.story_id, title: s.canonical_title });
  });

  return { entityById, storyById };
}

function normalize(doc, { entityById, storyById }, content, fetchedBy) {
  const story = doc.story_id ? storyById.get(doc.story_id) : null;

  return {
    document_id: doc.document_id,
    url: doc.url,
    canonical_url: doc.canonical_url,
    domain: doc.domain,
    title: doc.title,
    author: doc.author,
    published_at: doc.published_at ? new Date(doc.published_at) : undefined,
    language: doc.language,
    content_type: doc.content_type,
    page_type: doc.page_type,

    content: content?.content,
    content_hash: content?.content_hash,
    current_version: doc.current_version,

    extraction_method: doc.extraction_method,
    extraction_confidence: doc.extraction_confidence,

    latest_change_type: doc.latest_change_type,
    latest_change_severity: doc.latest_change_severity,
    latest_change_at: doc.latest_change_at ? new Date(doc.latest_change_at) : undefined,

    crawl_id: doc.crawl_id,
    source_id: doc.source_id,

    entities: (doc.entity_ids || [])
      .map((id) => entityById.get(id))
      .filter(Boolean),

    story: story
      ? { ...story, match_confidence: doc.story_match_confidence }
      : undefined,

    collected_at: doc.collected_at ? new Date(doc.collected_at) : undefined,
    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

/**
 * Fetch documents matching a filter and store them.
 *
 * This is the one place that reads Bluweb's document endpoints, and it does so
 * only to copy the content across — never to answer a user's request directly.
 */
async function ingestDocuments(req, filters = {}) {
  const { crawl_id, source_id, domain, page_type } = filters;
  const limit = Math.min(
    Number(filters.max_documents) || DEFAULT_MAX_DOCUMENTS,
    HARD_MAX_DOCUMENTS,
  );

  const params = {};
  if (crawl_id) params.crawl_id = crawl_id;
  if (source_id) params.source_id = source_id;
  if (domain) params.domain = domain;
  if (page_type) params.page_type = page_type;

  const { data } = await api().get('/api/v1/documents', {
    params, ...tenantHeaders(req),
  });

  const all = Array.isArray(data) ? data : [];
  const batch = all.slice(0, limit);
  if (!batch.length) {
    return { fetched: 0, inserted: 0, updated: 0, skipped: 0 };
  }

  const lookups = await buildLookups(req);
  const contents = await mapWithConcurrency(
    batch, CONTENT_CONCURRENCY, (doc) => fetchContent(req, doc),
  );

  const fetchedBy = req.user?.email || req.user?.id;
  const records = batch.map((doc, i) => normalize(
    doc, lookups, contents[i]?.__error ? null : contents[i], fetchedBy,
  ));

  const summary = await upsertMany(BluwebDocument, req.tenantId, records, KEY);

  if (all.length > batch.length) {
    summary.notes = `Bluweb returned ${all.length} documents; stored the first ${batch.length}. `
      + 'Raise max_documents or narrow the filter to take the rest.';
  }
  return summary;
}

/**
 * Start a crawl, wait for it to finish, then store what it collected.
 *
 * Bluweb runs the crawl asynchronously, so this polls its status endpoint
 * rather than blocking upstream. If the crawl is still running when the budget
 * runs out, whatever it has produced so far is stored and the caller is told it
 * was partial — better than returning nothing for a crawl that is genuinely
 * still working.
 */
async function ingestCrawl(req, options = {}) {
  const { url, max_pages, max_depth, same_domain_only } = options;
  const waitSeconds = Math.min(Number(options.wait_seconds) || 120, 600);

  const body = { url };
  if (max_pages !== undefined) body.max_pages = max_pages;
  if (max_depth !== undefined) body.max_depth = max_depth;
  if (same_domain_only !== undefined) body.same_domain_only = same_domain_only;

  const { data: crawl } = await api().post('/api/v1/crawls', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  const crawlId = crawl?.crawl_id;
  if (!crawlId) throw new Error('Bluweb did not return a crawl_id');

  const deadline = Date.now() + waitSeconds * 1000;
  let status = crawl.status;

  while (Date.now() < deadline && !['completed', 'failed', 'cancelled'].includes(status)) {
    await new Promise((r) => setTimeout(r, 3000));
    const { data } = await api().get(
      `/api/v1/crawls/${encodeURIComponent(crawlId)}`, tenantHeaders(req),
    );
    status = data?.status;
  }

  const summary = await ingestDocuments(req, {
    crawl_id: crawlId,
    max_documents: options.max_documents,
  });

  summary.crawl_id = crawlId;
  summary.crawl_status = status;
  if (!['completed', 'failed', 'cancelled'].includes(status)) {
    summary.notes = `Crawl ${crawlId} was still ${status} after ${waitSeconds}s. `
      + 'Stored what it had produced so far — re-run the document ingest for this '
      + 'crawl_id once it finishes to pick up the rest.';
  }
  return summary;
}

/**
 * Crawl a URL and search it in one upstream call, storing the hits.
 *
 * Bluweb's instant search returns its results inline, so unlike ingestCrawl
 * there is nothing to poll — but the hits carry only search-result fields, so
 * the documents behind them are then pulled properly by crawl_id.
 */
async function ingestInstantSearch(req, options = {}) {
  const { url, query, max_pages, wait_seconds } = options;

  const body = { url };
  if (query !== undefined) body.query = query;
  if (max_pages !== undefined) body.max_pages = max_pages;
  if (wait_seconds !== undefined) body.wait_seconds = wait_seconds;

  const { data } = await api().post('/api/v1/search/instant', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });

  const summary = data?.crawl_id
    ? await ingestDocuments(req, { crawl_id: data.crawl_id, max_documents: options.max_documents })
    : { fetched: 0, inserted: 0, updated: 0, skipped: 0 };

  summary.crawl_id = data?.crawl_id;
  summary.crawl_status = data?.crawl_status;
  summary.search_hits = data?.total;
  if (data?.note) summary.notes = data.note;
  return summary;
}

/** Store every document belonging to a monitored source. */
async function ingestSource(req, sourceId, options = {}) {
  const summary = await ingestDocuments(req, {
    source_id: sourceId,
    max_documents: options.max_documents,
  });
  summary.source_id = sourceId;
  return summary;
}

module.exports = {
  ingestDocuments,
  ingestCrawl,
  ingestInstantSearch,
  ingestSource,
  mergeSummaries,
};
