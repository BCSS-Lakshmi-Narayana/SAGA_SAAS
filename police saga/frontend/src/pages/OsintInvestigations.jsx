import React, { useState, useEffect } from 'react';
import {
  Fingerprint, Mail, FolderSearch, Search, ShieldAlert, Server,
  Database, DownloadCloud,
} from 'lucide-react';
import {
  ToolHeader, TabBar, OperationGroup, useServiceHealth, useStoredStats, StoredNotice,
} from './unified/UnifiedToolKit';

// OSINT Investigations — the OSINT service of the Unified Saga API (upstream
// /osint/*), proxied by this application's backend at /api/osint-intel.
//
// This is NOT the existing "OSINT Tools" feature. That one talks to a different,
// separately deployed application and is unaffected by anything here.

const ACCENT = 'emerald';

// ── Stored findings (this tenant's MongoDB) ───────────────────────────────────
const STORED_OPS = [
  {
    id: 'stored-findings',
    method: 'GET',
    path: '/osint-intel/stored/findings',
    upstream: 'MongoDB · osint_findings',
    label: 'Search stored findings',
    description:
      'Every investigation this tenant has run. The list omits the embedded evidence and '
      + 'entity arrays — open a single finding below for the full record.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'identifier or notes' },
      { name: 'identifier', in: 'query', type: 'text', placeholder: 'name@example.com' },
      { name: 'identifier_type', in: 'query', type: 'select', options: ['email', 'phone', 'username', 'domain', 'person'] },
      { name: 'entity', in: 'query', type: 'text', placeholder: 'a discovered value' },
      { name: 'status', in: 'query', type: 'text', placeholder: 'completed' },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'page', in: 'query', type: 'number', default: 1 },
    ],
  },
  {
    id: 'stored-finding',
    method: 'GET',
    path: '/osint-intel/stored/findings/:investigationId',
    upstream: 'MongoDB · osint_findings',
    label: 'Read one stored finding',
    description: 'Everything collected: jobs, entities, relationships, evidence, pivots, graph, timeline and report.',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'stored-stats',
    method: 'GET',
    path: '/osint-intel/stored/stats',
    upstream: 'MongoDB · osint_findings',
    label: 'What this tenant holds',
    fields: [],
  },
];

// ── Ingestion ─────────────────────────────────────────────────────────────────
const INGEST_OPS = [
  {
    id: 'ingest-lookup',
    method: 'POST',
    path: '/osint-intel/ingest/lookup/:type',
    upstream: 'OSINT lookup → MongoDB',
    label: 'Run a lookup and store the result',
    description:
      'Runs the lookup upstream, then stores the investigation it produced — including its '
      + 'graph, timeline and report — in this tenant’s database. Live third-party calls, '
      + 'so allow up to a minute, longer for a username.',
    writes: true,
    fields: [
      { name: 'type', in: 'path', type: 'select', required: true, options: ['email', 'phone', 'username', 'domain', 'person'] },
      { name: 'value', in: 'body', type: 'text', required: true, placeholder: 'name@example.com' },
    ],
  },
  {
    id: 'ingest-investigation',
    method: 'POST',
    path: '/osint-intel/ingest/investigations/:investigationId',
    upstream: 'OSINT investigation → MongoDB',
    label: 'Refresh one stored investigation',
    description: 'Re-pulls an investigation that is still running, or whose results have moved on.',
    writes: true,
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'ingest-backfill',
    method: 'POST',
    path: '/osint-intel/ingest/investigations',
    upstream: 'OSINT investigations → MongoDB',
    label: 'Backfill every investigation',
    description:
      'Copies across everything the upstream currently holds. Runs one investigation at a time '
      + 'on purpose, so a backfill does not exhaust the adapters behind it.',
    writes: true,
    fields: [{ name: 'limit', in: 'body', type: 'number', default: 50 }],
  },
];

// ── Identifier lookups ────────────────────────────────────────────────────────
// Each starts an investigation and returns it with whatever jobs, entities and
// evidence have completed so far. All of them make live third-party calls.
const LOOKUP_OPS = [
  {
    id: 'lookup-email',
    method: 'POST',
    path: '/osint-intel/lookup/email',
    upstream: 'POST /osint/api/v1/email/lookup',
    label: 'Email lookup',
    description: 'Breach exposure, linked accounts and pivots for an email address.',
    writes: true,
    fields: [{ name: 'email', in: 'body', type: 'text', required: true, placeholder: 'name@example.com' }],
  },
  {
    id: 'lookup-phone',
    method: 'POST',
    path: '/osint-intel/lookup/phone',
    upstream: 'POST /osint/api/v1/phone/lookup',
    label: 'Phone lookup',
    description: 'Carrier, region and linked-account intelligence for a phone number.',
    writes: true,
    fields: [{ name: 'phone', in: 'body', type: 'text', required: true, placeholder: '+919876543210' }],
  },
  {
    id: 'lookup-username',
    method: 'POST',
    path: '/osint-intel/lookup/username',
    upstream: 'POST /osint/api/v1/username/lookup',
    label: 'Username lookup',
    description:
      'Checks the username across many sites. The slowest lookup — it fans out across '
      + 'hundreds of sources upstream.',
    writes: true,
    fields: [{ name: 'username', in: 'body', type: 'text', required: true, placeholder: 'handle' }],
  },
  {
    id: 'lookup-domain',
    method: 'POST',
    path: '/osint-intel/lookup/domain',
    upstream: 'POST /osint/api/v1/domain/lookup',
    label: 'Domain lookup',
    description: 'Registration, infrastructure and related-host intelligence for a domain.',
    writes: true,
    fields: [{ name: 'domain', in: 'body', type: 'text', required: true, placeholder: 'example.com' }],
  },
  {
    id: 'lookup-person',
    method: 'POST',
    path: '/osint-intel/lookup/person',
    upstream: 'POST /osint/api/v1/person/lookup',
    label: 'Person lookup',
    description: 'Open-source search against a person’s name.',
    writes: true,
    fields: [{ name: 'person_name', in: 'body', type: 'text', required: true, placeholder: 'Full Name' }],
  },
];

// ── Investigations ────────────────────────────────────────────────────────────
const INVESTIGATION_OPS = [
  {
    id: 'list-investigations',
    method: 'GET',
    path: '/osint-intel/investigations',
    upstream: 'GET /osint/api/v1/investigations',
    label: 'List investigations',
    fields: [{ name: 'limit', in: 'query', type: 'number', default: 50 }],
  },
  {
    id: 'create-investigation',
    method: 'POST',
    path: '/osint-intel/investigations',
    upstream: 'POST /osint/api/v1/investigations',
    label: 'Create investigation',
    description:
      'Opens an investigation explicitly rather than implicitly through a lookup. '
      + 'identifier_type may be left blank to let the service classify the input.',
    writes: true,
    fields: [
      { name: 'input_identifier', in: 'body', type: 'text', required: true, placeholder: 'name@example.com' },
      { name: 'identifier_type', in: 'body', type: 'select', options: ['email', 'phone', 'username', 'domain', 'person'] },
      { name: 'mode', in: 'body', type: 'text', placeholder: 'standard' },
      { name: 'analyst_notes', in: 'body', type: 'textarea' },
    ],
  },
  {
    id: 'get-investigation',
    method: 'GET',
    path: '/osint-intel/investigations/:investigationId',
    upstream: 'GET /osint/api/v1/investigations/{investigation_id}',
    label: 'Get investigation',
    description: 'Full record: jobs, entities, relationships, evidence and pivots.',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'investigation-status',
    method: 'GET',
    path: '/osint-intel/investigations/:investigationId/status',
    upstream: 'GET /osint/api/v1/investigations/{investigation_id}/status',
    label: 'Poll investigation status',
    description: 'Cheap poll target while an investigation is still running.',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'investigation-graph',
    method: 'GET',
    path: '/osint-intel/investigations/:investigationId/graph',
    upstream: 'GET /osint/api/v1/investigations/{investigation_id}/graph',
    label: 'Investigation graph',
    description: 'Entities and the relationships discovered between them.',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'investigation-timeline',
    method: 'GET',
    path: '/osint-intel/investigations/:investigationId/timeline',
    upstream: 'GET /osint/api/v1/investigations/{investigation_id}/timeline',
    label: 'Investigation timeline',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'investigation-report',
    method: 'GET',
    path: '/osint-intel/investigations/:investigationId/report',
    upstream: 'GET /osint/api/v1/investigations/{investigation_id}/report',
    label: 'Investigation report',
    description: 'Consolidated findings, suitable for attaching to a case file.',
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
  {
    id: 'update-notes',
    method: 'PUT',
    path: '/osint-intel/investigations/:investigationId/notes',
    upstream: 'PUT /osint/api/v1/investigations/{investigation_id}/notes',
    label: 'Update analyst notes',
    writes: true,
    fields: [
      { name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' },
      { name: 'analyst_notes', in: 'body', type: 'textarea', required: true, rows: 4 },
    ],
  },
  {
    id: 'cancel-investigation',
    method: 'POST',
    path: '/osint-intel/investigations/:investigationId/cancel',
    upstream: 'POST /osint/api/v1/investigations/{investigation_id}/cancel',
    label: 'Cancel investigation',
    description: 'Requests cancellation; jobs already in flight finish before it settles.',
    writes: true,
    fields: [{ name: 'investigationId', in: 'path', type: 'text', required: true, label: 'investigation_id' }],
  },
];

// ── Search and utilities ──────────────────────────────────────────────────────
const SEARCH_OPS = [
  {
    id: 'search-get',
    method: 'GET',
    path: '/osint-intel/search',
    upstream: 'GET /osint/api/v1/search',
    label: 'Search (query string)',
    description: 'Metasearch across the configured search backend.',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true, placeholder: 'search terms' },
      { name: 'page', in: 'query', type: 'number', default: 1 },
      { name: 'language', in: 'query', type: 'text', default: 'en' },
      { name: 'safesearch', in: 'query', type: 'number', default: 0 },
    ],
  },
  {
    id: 'search-post',
    method: 'POST',
    path: '/osint-intel/search',
    upstream: 'POST /osint/api/v1/search',
    label: 'Search (JSON body)',
    description: 'Same search, body form — use when the query contains characters awkward in a URL.',
    fields: [
      { name: 'query', in: 'body', type: 'text', required: true, placeholder: 'search terms' },
      { name: 'page', in: 'body', type: 'number' },
      { name: 'language', in: 'body', type: 'text', placeholder: 'en' },
      { name: 'safesearch', in: 'body', type: 'number' },
    ],
  },
];

const UTILITY_OPS = [
  {
    id: 'pwned-password',
    method: 'POST',
    path: '/osint-intel/utils/pwned-password',
    upstream: 'POST /osint/api/v1/utils/pwned-password',
    label: 'Check password exposure',
    description:
      'Reports whether a candidate password appears in known breach corpora, and how often. '
      + 'The value is checked and discarded — it is never logged or stored by this application.',
    fields: [{ name: 'password', in: 'body', type: 'text', required: true, placeholder: 'candidate password' }],
  },
];

// ── Service status ────────────────────────────────────────────────────────────
const SERVICE_OPS = [
  {
    id: 'health',
    method: 'GET',
    path: '/osint-intel/health',
    upstream: 'GET /osint/health',
    label: 'Service health',
    fields: [],
  },
  {
    id: 'ready',
    method: 'GET',
    path: '/osint-intel/ready',
    upstream: 'GET /osint/ready',
    label: 'Readiness probe',
    description: 'Also reports whether the in-process worker pool has started.',
    fields: [],
  },
  {
    id: 'source-health',
    method: 'GET',
    path: '/osint-intel/sources/health',
    upstream: 'GET /osint/api/v1/sources/health',
    label: 'Per-adapter source health',
    description: 'Which individual OSINT data sources are currently reachable.',
    fields: [],
  },
  {
    id: 'metrics',
    method: 'GET',
    path: '/osint-intel/metrics',
    upstream: 'GET /osint/metrics',
    label: 'Prometheus metrics',
    description: 'Returns Prometheus text format rather than JSON.',
    writes: true,
    fields: [],
  },
];

const TABS = [
  { id: 'stored', label: 'Stored Findings', icon: Database, groups: [
    { title: 'Stored findings', description: 'Served from this tenant’s database. No call leaves this backend.', operations: STORED_OPS },
  ] },
  { id: 'fetch', label: 'Fetch', icon: DownloadCloud, groups: [
    { title: 'Fetch and store', description: 'Runs a lookup upstream, then writes the investigation into the collection above.', operations: INGEST_OPS },
  ] },
  { id: 'lookups', label: 'Lookups', icon: Mail, groups: [
    { title: 'Identifier lookups', description: 'Each lookup opens an investigation and returns its first findings.', operations: LOOKUP_OPS },
  ] },
  { id: 'investigations', label: 'Investigations', icon: FolderSearch, groups: [
    { title: 'Investigations', description: 'Create, track, annotate and cancel long-running investigations.', operations: INVESTIGATION_OPS },
  ] },
  { id: 'search', label: 'Search', icon: Search, groups: [
    { title: 'Search', description: 'Open-source metasearch.', operations: SEARCH_OPS },
    { title: 'Utilities', description: 'Standalone checks that do not open an investigation.', operations: UTILITY_OPS },
  ] },
  { id: 'service', label: 'Service', icon: Server, groups: [
    { title: 'Service status', description: 'Upstream health, adapter reachability and metrics.', operations: SERVICE_OPS },
  ] },
];

export default function OsintInvestigations() {
  const [activeTab, setActiveTab] = useState('stored');
  const [health, checkHealth] = useServiceHealth('/osint-intel/health');
  // Permissions and stored totals come from this backend's own database, so
  // they stay correct when the external service is unreachable.
  const stored = useStoredStats('/osint-intel/stored/stats');

  useEffect(() => { checkHealth(); }, [checkHealth]);

  const tab = TABS.find((t) => t.id === activeTab) || TABS[0];

  return (
    <div className="p-4 space-y-4 min-h-screen bg-slate-50">
      <ToolHeader
        icon={Fingerprint}
        title="OSINT Investigations"
        subtitle="Look up an email, phone, username, domain or person, then track the resulting investigation, graph and evidence trail."
        accent={ACCENT}
        status={health}
      />

      <StoredNotice
        service="the OSINT service"
        stats={stored.stats}
        failed={stored.failed}
        countKey="total_findings"
        noun="findings"
      />

      <div className="flex items-start gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 max-w-4xl">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
        <span>
          Lookups query live third-party sources and can take a minute or more, the username
          lookup especially. Each one is recorded as an investigation with a full evidence trail.
        </span>
      </div>

      <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} accent={ACCENT} />

      <div className="space-y-5 max-w-4xl">
        {tab.groups.map((group) => (
          <OperationGroup key={group.title} {...group} canWrite={stored.canWrite} />
        ))}
      </div>
    </div>
  );
}
