import React, { useState, useEffect } from 'react';
import {
  Globe, Radar, FileText, Search, Rss, Users, BookOpen, Server, ShieldCheck,
  Database, DownloadCloud,
} from 'lucide-react';
import {
  ToolHeader, TabBar, OperationGroup, useServiceHealth, useStoredStats, StoredNotice,
} from './unified/UnifiedToolKit';

// Web Crawler — the Bluweb service of the Unified Saga API (upstream /scrape/*),
// proxied by this application's backend at /api/bluweb.
//
// Every operation below is declared against one real upstream endpoint. The
// `upstream` string is the actual FastAPI route it reaches, and each field
// carries the parameter's real name and location, so what the UI sends matches
// the service's own contract exactly.

const ACCENT = 'sky';

// ── Stored content (this tenant's MongoDB) ────────────────────────────────────
// The read path. These never call Bluweb — they serve what this tenant has
// already ingested, isolated by tenant_id.
const STORED_OPS = [
  {
    id: 'stored-documents',
    method: 'GET',
    path: '/bluweb/stored/documents',
    upstream: 'MongoDB · bluweb_documents',
    label: 'Search stored documents',
    description:
      'Everything this tenant has ingested. The page body is omitted from the list — '
      + 'open a single document below to read it.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'keyword in title or body' },
      { name: 'domain', in: 'query', type: 'text', placeholder: 'example.com' },
      { name: 'entity', in: 'query', type: 'text', placeholder: 'person or organisation' },
      { name: 'entity_type', in: 'query', type: 'text', placeholder: 'PERSON' },
      { name: 'story_id', in: 'query', type: 'text' },
      { name: 'source_id', in: 'query', type: 'text' },
      { name: 'crawl_id', in: 'query', type: 'text' },
      { name: 'page_type', in: 'query', type: 'text' },
      { name: 'language', in: 'query', type: 'text', placeholder: 'en' },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'page', in: 'query', type: 'number', default: 1 },
    ],
  },
  {
    id: 'stored-document',
    method: 'GET',
    path: '/bluweb/stored/documents/:documentId',
    upstream: 'MongoDB · bluweb_documents',
    label: 'Read one stored document',
    description: 'The full record, including the extracted page text.',
    fields: [{ name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' }],
  },
  {
    id: 'stored-entities',
    method: 'GET',
    path: '/bluweb/stored/entities',
    upstream: 'MongoDB · aggregated from bluweb_documents',
    label: 'Entities across stored documents',
    description: 'People, organisations and places, ranked by how many stored documents mention them.',
    fields: [
      { name: 'entity_type', in: 'query', type: 'text', placeholder: 'PERSON' },
      { name: 'limit', in: 'query', type: 'number', default: 100 },
    ],
  },
  {
    id: 'stored-stories',
    method: 'GET',
    path: '/bluweb/stored/stories',
    upstream: 'MongoDB · aggregated from bluweb_documents',
    label: 'Stories across stored documents',
    fields: [{ name: 'limit', in: 'query', type: 'number', default: 100 }],
  },
  {
    id: 'stored-stats',
    method: 'GET',
    path: '/bluweb/stored/stats',
    upstream: 'MongoDB · bluweb_documents',
    label: 'What this tenant holds',
    description: 'Document totals by domain, and when content was last pulled in.',
    fields: [],
  },
];

// ── Ingestion ─────────────────────────────────────────────────────────────────
// The write path. Calls Bluweb to fetch, stores the result above.
const INGEST_OPS = [
  {
    id: 'ingest-crawl',
    method: 'POST',
    path: '/bluweb/ingest/crawl',
    upstream: 'Bluweb crawl → MongoDB',
    label: 'Crawl a site and store it',
    description:
      'Starts a crawl, waits for it to finish, then stores the documents it produced. '
      + 'If the crawl outlasts wait_seconds, whatever it has produced is stored and you can '
      + 'run the document ingest again for the same crawl_id afterwards.',
    writes: true,
    fields: [
      { name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' },
      { name: 'max_pages', in: 'body', type: 'number', placeholder: '25' },
      { name: 'max_depth', in: 'body', type: 'number', placeholder: '2' },
      { name: 'same_domain_only', in: 'body', type: 'boolean' },
      { name: 'wait_seconds', in: 'body', type: 'number', default: 120 },
      { name: 'max_documents', in: 'body', type: 'number', default: 50 },
    ],
  },
  {
    id: 'ingest-documents',
    method: 'POST',
    path: '/bluweb/ingest/documents',
    upstream: 'Bluweb documents → MongoDB',
    label: 'Store already-crawled documents',
    description:
      'Pulls documents Bluweb has already collected into this tenant’s store. '
      + 'Narrow it with a crawl, source or domain — an unfiltered run takes whatever is newest.',
    writes: true,
    fields: [
      { name: 'crawl_id', in: 'body', type: 'text' },
      { name: 'source_id', in: 'body', type: 'text' },
      { name: 'domain', in: 'body', type: 'text', placeholder: 'example.com' },
      { name: 'page_type', in: 'body', type: 'text' },
      { name: 'max_documents', in: 'body', type: 'number', default: 50 },
    ],
  },
  {
    id: 'ingest-instant',
    method: 'POST',
    path: '/bluweb/ingest/instant',
    upstream: 'Bluweb instant crawl → MongoDB',
    label: 'Crawl, search and store in one go',
    writes: true,
    fields: [
      { name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' },
      { name: 'query', in: 'body', type: 'text' },
      { name: 'max_pages', in: 'body', type: 'number', placeholder: '10' },
      { name: 'wait_seconds', in: 'body', type: 'number', placeholder: '30' },
      { name: 'max_documents', in: 'body', type: 'number', default: 50 },
    ],
  },
  {
    id: 'ingest-source',
    method: 'POST',
    path: '/bluweb/ingest/sources/:sourceId',
    upstream: 'Bluweb source documents → MongoDB',
    label: 'Store a monitored source’s documents',
    writes: true,
    fields: [
      { name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' },
      { name: 'max_documents', in: 'body', type: 'number', default: 50 },
    ],
  },
];

// ── Crawls ────────────────────────────────────────────────────────────────────
const CRAWL_OPS = [
  {
    id: 'list-crawls',
    method: 'GET',
    path: '/bluweb/crawls',
    upstream: 'GET /scrape/api/v1/crawls',
    label: 'List crawls',
    description: 'Every crawl this service has run, newest first.',
    fields: [],
  },
  {
    id: 'create-crawl',
    method: 'POST',
    path: '/bluweb/crawls',
    upstream: 'POST /scrape/api/v1/crawls',
    label: 'Start a crawl',
    description: 'Queues a crawl of the seed URL. Returns 202 with a crawl_id to poll.',
    writes: true,
    fields: [
      { name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' },
      { name: 'max_pages', in: 'body', type: 'number', placeholder: '100' },
      { name: 'max_depth', in: 'body', type: 'number', placeholder: '3' },
      { name: 'same_domain_only', in: 'body', type: 'boolean' },
    ],
  },
  {
    id: 'get-crawl',
    method: 'GET',
    path: '/bluweb/crawls/:crawlId',
    upstream: 'GET /scrape/api/v1/crawls/{crawl_id}',
    label: 'Get crawl status',
    description: 'Current status and statistics for one crawl.',
    fields: [{ name: 'crawlId', in: 'path', type: 'text', required: true, label: 'crawl_id' }],
  },
  {
    id: 'crawl-pages',
    method: 'GET',
    path: '/bluweb/crawls/:crawlId/pages',
    upstream: 'GET /scrape/api/v1/crawls/{crawl_id}/pages',
    label: 'List pages fetched by a crawl',
    fields: [{ name: 'crawlId', in: 'path', type: 'text', required: true, label: 'crawl_id' }],
  },
  {
    id: 'cancel-crawl',
    method: 'POST',
    path: '/bluweb/crawls/:crawlId/cancel',
    upstream: 'POST /scrape/api/v1/crawls/{crawl_id}/cancel',
    label: 'Cancel a running crawl',
    writes: true,
    fields: [{ name: 'crawlId', in: 'path', type: 'text', required: true, label: 'crawl_id' }],
  },
];

// ── Documents ─────────────────────────────────────────────────────────────────
const DOCUMENT_OPS = [
  {
    id: 'list-documents',
    method: 'GET',
    path: '/bluweb/documents',
    upstream: 'GET /scrape/api/v1/documents',
    label: 'List documents',
    description: 'Collected documents, optionally narrowed to one crawl, source, domain or page type.',
    fields: [
      { name: 'crawl_id', in: 'query', type: 'text' },
      { name: 'source_id', in: 'query', type: 'text' },
      { name: 'domain', in: 'query', type: 'text', placeholder: 'example.com' },
      { name: 'page_type', in: 'query', type: 'text', placeholder: 'article' },
    ],
  },
  {
    id: 'get-document',
    method: 'GET',
    path: '/bluweb/documents/:documentId',
    upstream: 'GET /scrape/api/v1/documents/{document_id}',
    label: 'Get document',
    description: 'Metadata, extraction confidence, current version and linked entities/story.',
    fields: [{ name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' }],
  },
  {
    id: 'document-versions',
    method: 'GET',
    path: '/bluweb/documents/:documentId/versions',
    upstream: 'GET /scrape/api/v1/documents/{document_id}/versions',
    label: 'List document versions',
    description: 'Every captured revision of this document.',
    fields: [{ name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' }],
  },
  {
    id: 'document-version',
    method: 'GET',
    path: '/bluweb/documents/:documentId/versions/:versionNumber',
    upstream: 'GET /scrape/api/v1/documents/{document_id}/versions/{version_number}',
    label: 'Get one document version',
    description: 'Returns the stored content of that specific version.',
    fields: [
      { name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' },
      { name: 'versionNumber', in: 'path', type: 'number', required: true, label: 'version_number' },
    ],
  },
  {
    id: 'document-changes',
    method: 'GET',
    path: '/bluweb/documents/:documentId/changes',
    upstream: 'GET /scrape/api/v1/documents/{document_id}/changes',
    label: 'List detected changes',
    description: 'Change events recorded for this document, filterable by severity, type and date range.',
    fields: [
      { name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' },
      { name: 'severity', in: 'query', type: 'text', placeholder: 'major' },
      { name: 'change_type', in: 'query', type: 'text' },
      { name: 'from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
    ],
  },
  {
    id: 'document-diff',
    method: 'GET',
    path: '/bluweb/documents/:documentId/diff',
    upstream: 'GET /scrape/api/v1/documents/{document_id}/diff',
    label: 'Diff two versions',
    description: 'Line-level diff between two version numbers of the same document.',
    fields: [
      { name: 'documentId', in: 'path', type: 'text', required: true, label: 'document_id' },
      { name: 'from_version', in: 'query', type: 'number', required: true },
      { name: 'to_version', in: 'query', type: 'number', required: true },
    ],
  },
];

// ── Pre-flight and search ─────────────────────────────────────────────────────
const PREFLIGHT_OPS = [
  {
    id: 'run-preflight',
    method: 'POST',
    path: '/bluweb/preflight',
    upstream: 'POST /scrape/api/v1/preflight',
    label: 'Run a pre-flight assessment',
    description:
      'Probes a URL live and reports whether it can be crawled, which extractor suits it, and any limitations. '
      + 'A source can only be created from a pre-flight report, so run this first.',
    writes: true,
    fields: [{ name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' }],
  },
  {
    id: 'get-preflight',
    method: 'GET',
    path: '/bluweb/preflight/:preflightId',
    upstream: 'GET /scrape/api/v1/preflight/{preflight_id}',
    label: 'Retrieve a pre-flight report',
    description: 'Reports expire upstream after PREFLIGHT_REPORT_TTL_HOURS.',
    fields: [{ name: 'preflightId', in: 'path', type: 'text', required: true, label: 'preflight_id' }],
  },
];

const SEARCH_OPS = [
  {
    id: 'search',
    method: 'POST',
    path: '/bluweb/search',
    upstream: 'POST /scrape/api/v1/search',
    label: 'Search collected documents',
    description: 'Searches what has already been crawled. Fast — no live fetching.',
    fields: [
      { name: 'query', in: 'body', type: 'text', placeholder: 'keyword' },
      { name: 'domain', in: 'body', type: 'text' },
      { name: 'source_id', in: 'body', type: 'text' },
      { name: 'language', in: 'body', type: 'text', placeholder: 'en' },
      { name: 'date_from', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number', default: 20 },
      { name: 'offset', in: 'body', type: 'number', default: 0 },
    ],
  },
  {
    id: 'instant-search',
    method: 'POST',
    path: '/bluweb/search/instant',
    upstream: 'POST /scrape/api/v1/search/instant',
    label: 'Instant crawl and search',
    description:
      'Crawls the URL on the spot and searches what it just collected. Genuinely slow — '
      + 'it waits for the crawl before answering.',
    writes: true,
    fields: [
      { name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' },
      { name: 'query', in: 'body', type: 'text' },
      { name: 'max_pages', in: 'body', type: 'number', placeholder: '10' },
      { name: 'wait_seconds', in: 'body', type: 'number', placeholder: '30' },
    ],
  },
];

// ── Sources ───────────────────────────────────────────────────────────────────
const SOURCE_OPS = [
  {
    id: 'list-sources',
    method: 'GET',
    path: '/bluweb/sources',
    upstream: 'GET /scrape/api/v1/sources',
    label: 'List monitored sources',
    fields: [],
  },
  {
    id: 'create-source',
    method: 'POST',
    path: '/bluweb/sources',
    upstream: 'POST /scrape/api/v1/sources',
    label: 'Create a monitored source',
    description: 'preflight_id is mandatory — take it from a pre-flight report that succeeded.',
    writes: true,
    fields: [
      { name: 'name', in: 'body', type: 'text', required: true },
      { name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://example.com' },
      { name: 'preflight_id', in: 'body', type: 'text', required: true },
      { name: 'source_type', in: 'body', type: 'text', placeholder: 'news' },
      { name: 'interval_seconds', in: 'body', type: 'number' },
      { name: 'max_interval_seconds', in: 'body', type: 'number' },
    ],
  },
  {
    id: 'get-source',
    method: 'GET',
    path: '/bluweb/sources/:sourceId',
    upstream: 'GET /scrape/api/v1/sources/{source_id}',
    label: 'Get source',
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'update-source',
    method: 'PATCH',
    path: '/bluweb/sources/:sourceId',
    upstream: 'PATCH /scrape/api/v1/sources/{source_id}',
    label: 'Update source',
    writes: true,
    fields: [
      { name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' },
      { name: 'name', in: 'body', type: 'text' },
      { name: 'source_type', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'delete-source',
    method: 'DELETE',
    path: '/bluweb/sources/:sourceId',
    upstream: 'DELETE /scrape/api/v1/sources/{source_id}',
    label: 'Delete source',
    description: 'Irreversible — removes the source upstream.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'source-statistics',
    method: 'GET',
    path: '/bluweb/sources/:sourceId/statistics',
    upstream: 'GET /scrape/api/v1/sources/{source_id}/statistics',
    label: 'Source statistics',
    description: 'Crawl cadence, document and event totals, next scheduled crawl.',
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'source-events',
    method: 'GET',
    path: '/bluweb/sources/:sourceId/events',
    upstream: 'GET /scrape/api/v1/sources/{source_id}/events',
    label: 'Source events',
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'start-source',
    method: 'POST',
    path: '/bluweb/sources/:sourceId/start',
    upstream: 'POST /scrape/api/v1/sources/{source_id}/start',
    label: 'Start source',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'pause-source',
    method: 'POST',
    path: '/bluweb/sources/:sourceId/pause',
    upstream: 'POST /scrape/api/v1/sources/{source_id}/pause',
    label: 'Pause source',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
  {
    id: 'resume-source',
    method: 'POST',
    path: '/bluweb/sources/:sourceId/resume',
    upstream: 'POST /scrape/api/v1/sources/{source_id}/resume',
    label: 'Resume source',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'text', required: true, label: 'source_id' }],
  },
];

// ── Entities ──────────────────────────────────────────────────────────────────
const ENTITY_OPS = [
  {
    id: 'list-entities',
    method: 'GET',
    path: '/bluweb/entities',
    upstream: 'GET /scrape/api/v1/entities',
    label: 'List entities',
    description: 'People, organisations and places extracted from collected documents.',
    fields: [{ name: 'entity_type', in: 'query', type: 'text', placeholder: 'PERSON' }],
  },
  {
    id: 'get-entity',
    method: 'GET',
    path: '/bluweb/entities/:entityId',
    upstream: 'GET /scrape/api/v1/entities/{entity_id}',
    label: 'Get entity',
    fields: [{ name: 'entityId', in: 'path', type: 'text', required: true, label: 'entity_id' }],
  },
  {
    id: 'entity-documents',
    method: 'GET',
    path: '/bluweb/entities/:entityId/documents',
    upstream: 'GET /scrape/api/v1/entities/{entity_id}/documents',
    label: 'Documents mentioning an entity',
    fields: [{ name: 'entityId', in: 'path', type: 'text', required: true, label: 'entity_id' }],
  },
  {
    id: 'entity-stories',
    method: 'GET',
    path: '/bluweb/entities/:entityId/stories',
    upstream: 'GET /scrape/api/v1/entities/{entity_id}/stories',
    label: 'Stories involving an entity',
    fields: [{ name: 'entityId', in: 'path', type: 'text', required: true, label: 'entity_id' }],
  },
];

// ── Stories ───────────────────────────────────────────────────────────────────
const STORY_OPS = [
  {
    id: 'list-stories',
    method: 'GET',
    path: '/bluweb/stories',
    upstream: 'GET /scrape/api/v1/stories',
    label: 'List stories',
    description: 'Documents clustered into one developing narrative.',
    fields: [
      { name: 'status', in: 'query', type: 'text', placeholder: 'active' },
      { name: 'from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
    ],
  },
  {
    id: 'get-story',
    method: 'GET',
    path: '/bluweb/stories/:storyId',
    upstream: 'GET /scrape/api/v1/stories/{story_id}',
    label: 'Get story',
    fields: [{ name: 'storyId', in: 'path', type: 'text', required: true, label: 'story_id' }],
  },
  {
    id: 'story-documents',
    method: 'GET',
    path: '/bluweb/stories/:storyId/documents',
    upstream: 'GET /scrape/api/v1/stories/{story_id}/documents',
    label: 'Story documents',
    fields: [{ name: 'storyId', in: 'path', type: 'text', required: true, label: 'story_id' }],
  },
  {
    id: 'story-entities',
    method: 'GET',
    path: '/bluweb/stories/:storyId/entities',
    upstream: 'GET /scrape/api/v1/stories/{story_id}/entities',
    label: 'Story entities',
    fields: [{ name: 'storyId', in: 'path', type: 'text', required: true, label: 'story_id' }],
  },
  {
    id: 'story-sources',
    method: 'GET',
    path: '/bluweb/stories/:storyId/sources',
    upstream: 'GET /scrape/api/v1/stories/{story_id}/sources',
    label: 'Story sources',
    fields: [{ name: 'storyId', in: 'path', type: 'text', required: true, label: 'story_id' }],
  },
  {
    id: 'story-timeline',
    method: 'GET',
    path: '/bluweb/stories/:storyId/timeline',
    upstream: 'GET /scrape/api/v1/stories/{story_id}/timeline',
    label: 'Story timeline',
    fields: [{ name: 'storyId', in: 'path', type: 'text', required: true, label: 'story_id' }],
  },
];

// ── Domain intelligence and service status ────────────────────────────────────
const DOMAIN_OPS = [
  {
    id: 'domain-profile',
    method: 'GET',
    path: '/bluweb/domains/:domain/profile',
    upstream: 'GET /scrape/api/v1/domains/{domain}/profile',
    label: 'Domain profile',
    description: 'Health score, preferred strategy and extractors, URL patterns, recent failures.',
    fields: [{ name: 'domain', in: 'path', type: 'text', required: true, placeholder: 'example.com' }],
  },
  {
    id: 'domain-capabilities',
    method: 'GET',
    path: '/bluweb/domains/:domain/capabilities',
    upstream: 'GET /scrape/api/v1/domains/{domain}/capabilities',
    label: 'Domain capabilities',
    description: 'What this crawler has observed the domain to support, and its recommendation.',
    fields: [{ name: 'domain', in: 'path', type: 'text', required: true, placeholder: 'example.com' }],
  },
];

const SERVICE_OPS = [
  {
    id: 'health',
    method: 'GET',
    path: '/bluweb/health',
    upstream: 'GET /scrape/health',
    label: 'Service health',
    fields: [],
  },
  {
    id: 'liveness',
    method: 'GET',
    path: '/bluweb/health/live',
    upstream: 'GET /scrape/health/live',
    label: 'Liveness probe',
    fields: [],
  },
  {
    id: 'readiness',
    method: 'GET',
    path: '/bluweb/health/ready',
    upstream: 'GET /scrape/health/ready',
    label: 'Readiness probe',
    fields: [],
  },
  {
    id: 'metrics',
    method: 'GET',
    path: '/bluweb/metrics',
    upstream: 'GET /scrape/metrics',
    label: 'Prometheus metrics',
    description: 'Returns Prometheus text format rather than JSON.',
    writes: true,
    fields: [],
  },
];

const TABS = [
  { id: 'stored', label: 'Stored Content', icon: Database, groups: [
    { title: 'Stored content', description: 'Served from this tenant’s database. No call leaves this backend.', operations: STORED_OPS },
  ] },
  { id: 'fetch', label: 'Fetch', icon: DownloadCloud, groups: [
    { title: 'Fetch and store', description: 'Calls Bluweb, then writes what comes back into the collection above.', operations: INGEST_OPS },
  ] },
  { id: 'crawls', label: 'Crawls', icon: Radar, groups: [
    { title: 'Crawls', description: 'Run a crawl and inspect what it fetched.', operations: CRAWL_OPS },
  ] },
  { id: 'documents', label: 'Documents', icon: FileText, groups: [
    { title: 'Documents, versions and diffs', description: 'Every fetched page is versioned; changes between versions are recorded.', operations: DOCUMENT_OPS },
  ] },
  { id: 'search', label: 'Search', icon: Search, groups: [
    { title: 'Search', description: 'Search what has been collected, or crawl and search in one call.', operations: SEARCH_OPS },
    { title: 'Pre-flight', description: 'Assess a site before committing to monitor it.', operations: PREFLIGHT_OPS },
  ] },
  { id: 'sources', label: 'Sources', icon: Rss, groups: [
    { title: 'Monitored sources', description: 'Sites crawled on a recurring, self-adjusting schedule.', operations: SOURCE_OPS },
  ] },
  { id: 'entities', label: 'Entities', icon: Users, groups: [
    { title: 'Entities', description: 'Named entities extracted from collected documents.', operations: ENTITY_OPS },
  ] },
  { id: 'stories', label: 'Stories', icon: BookOpen, groups: [
    { title: 'Stories', description: 'Related documents clustered into one narrative.', operations: STORY_OPS },
  ] },
  { id: 'domains', label: 'Domains', icon: ShieldCheck, groups: [
    { title: 'Domain intelligence', description: 'What the crawler has learned about a domain.', operations: DOMAIN_OPS },
  ] },
  { id: 'service', label: 'Service', icon: Server, groups: [
    { title: 'Service status', description: 'Upstream health and operational metrics.', operations: SERVICE_OPS },
  ] },
];

export default function WebCrawler() {
  const [activeTab, setActiveTab] = useState('stored');
  const [health, checkHealth] = useServiceHealth('/bluweb/health');
  // Permissions and stored totals come from this backend's own database, so
  // they stay correct when the external service is unreachable.
  const stored = useStoredStats('/bluweb/stored/stats');

  useEffect(() => { checkHealth(); }, [checkHealth]);

  const tab = TABS.find((t) => t.id === activeTab) || TABS[0];

  return (
    <div className="p-4 space-y-4 min-h-screen bg-slate-50">
      <ToolHeader
        icon={Globe}
        title="Web Crawler"
        subtitle="Crawl sites, version every page, diff what changed, and track entities and stories — Bluweb via the Unified Saga API."
        accent={ACCENT}
        status={health}
      />

      <StoredNotice
        service="Bluweb"
        stats={stored.stats}
        failed={stored.failed}
        countKey="total_documents"
        noun="documents"
      />

      <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} accent={ACCENT} />

      <div className="space-y-5 max-w-4xl">
        {tab.groups.map((group) => (
          <OperationGroup key={group.title} {...group} canWrite={stored.canWrite} />
        ))}
      </div>
    </div>
  );
}
