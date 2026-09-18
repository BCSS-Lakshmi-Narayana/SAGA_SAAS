const {
  clientFor, tenantHeaders, requireTenant, requireWriteAccess,
  canWrite, forwardError, pickParams, pickBody, SLOW_TIMEOUT_MS,
} = require('../services/unifiedApiService');
const OsintFinding = require('../models/OsintFinding');
const osintIngest = require('../services/unifiedIngest/osintIngest');
const { runIngestion, lastRun } = require('../services/unifiedIngest/ingestRunner');
const { paging, dateRange, contains, findPage } = require('../services/unifiedIngest/storeQuery');

// OSINT Intelligence — the OSINT service of the Unified Saga API, mounted
// upstream at /osint. Runs identifier lookups (email / phone / username /
// domain / person) and manages long-running investigations that fan out across
// adapters, building an entity graph, a timeline and an evidence trail.
//
// DISTINCT from the existing "OSINT Tools" feature (osintToolsController.js,
// /api/osint-tools), which proxies a different, separately deployed Flask app in
// rag_pipeline. Neither is affected by the other; they are separate upstreams.
const osintApi = clientFor('osint');

const TAG = 'OsintIntel';

const read = (name, handler) => async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

const write = (name, handler) => async (req, res) => {
  if (!requireWriteAccess(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

const id = (value) => encodeURIComponent(value);

/**
 * Every lookup below performs live third-party network work and each one
 * returns the same investigation-shaped payload, so they differ only in the
 * single field they accept. Declared once here, then bound to a named export
 * per identifier type so each endpoint keeps its own real request schema.
 */
const lookup = (path, field) => write(`run ${field} lookup`, async (req, res) => {
  const value = req.body?.[field];
  if (!value) return res.status(400).json({ message: `${field} is required` });

  const { data } = await osintApi.post(path, { [field]: value }, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// ── Identifier lookups ────────────────────────────────────────────────────────
// Each starts an investigation and returns it with the jobs/entities/evidence
// collected so far: { investigation_id, input_identifier, identifier_type,
// normalized_identifier, status, jobs[], entities[], evidence[] }

// POST /api/osint-intel/lookup/email     -> POST /osint/api/v1/email/lookup    { email* }
exports.lookupEmail = lookup('/api/v1/email/lookup', 'email');

// POST /api/osint-intel/lookup/phone     -> POST /osint/api/v1/phone/lookup    { phone* }
exports.lookupPhone = lookup('/api/v1/phone/lookup', 'phone');

// POST /api/osint-intel/lookup/username  -> POST /osint/api/v1/username/lookup { username* }
exports.lookupUsername = lookup('/api/v1/username/lookup', 'username');

// POST /api/osint-intel/lookup/domain    -> POST /osint/api/v1/domain/lookup   { domain* }
exports.lookupDomain = lookup('/api/v1/domain/lookup', 'domain');

// POST /api/osint-intel/lookup/person    -> POST /osint/api/v1/person/lookup   { person_name* }
exports.lookupPerson = lookup('/api/v1/person/lookup', 'person_name');

// ── Investigations ────────────────────────────────────────────────────────────

// POST /api/osint-intel/investigations  ->  POST /osint/api/v1/investigations
// Body: { input_identifier*, identifier_type, analyst_notes, mode } -> 201
// Header: Idempotency-Key (optional) — forwarded so a retried submit does not
// open a second investigation for the same identifier.
exports.createInvestigation = write('create investigation', async (req, res) => {
  const body = pickBody(req.body, ['input_identifier', 'identifier_type', 'analyst_notes', 'mode']);
  if (!body.input_identifier) {
    return res.status(400).json({ message: 'input_identifier is required' });
  }

  const idempotencyKey = req.get('Idempotency-Key');
  const config = tenantHeaders(req, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {});

  const { data } = await osintApi.post('/api/v1/investigations', body, config);
  res.status(201).json(data);
});

// GET /api/osint-intel/investigations  ->  GET /osint/api/v1/investigations
// Query: limit (default 50 upstream)
exports.listInvestigations = read('list investigations', async (req, res) => {
  const { data } = await osintApi.get('/api/v1/investigations', {
    params: pickParams(req.query, ['limit']),
    ...tenantHeaders(req),
  });
  res.json({ investigations: data, can_manage: canWrite(req.user) });
});

// GET /api/osint-intel/investigations/:investigationId
// Full record: jobs, entities, relationships, evidence, pivots.
exports.getInvestigation = read('fetch investigation', async (req, res) => {
  const { data } = await osintApi.get(
    `/api/v1/investigations/${id(req.params.investigationId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/osint-intel/investigations/:investigationId/status
// Cheap poll target while an investigation is still running.
exports.getInvestigationStatus = read('fetch investigation status', async (req, res) => {
  const { data } = await osintApi.get(
    `/api/v1/investigations/${id(req.params.investigationId)}/status`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/osint-intel/investigations/:investigationId/graph
exports.getInvestigationGraph = read('fetch investigation graph', async (req, res) => {
  const { data } = await osintApi.get(
    `/api/v1/investigations/${id(req.params.investigationId)}/graph`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/osint-intel/investigations/:investigationId/timeline
exports.getInvestigationTimeline = read('fetch investigation timeline', async (req, res) => {
  const { data } = await osintApi.get(
    `/api/v1/investigations/${id(req.params.investigationId)}/timeline`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/osint-intel/investigations/:investigationId/report
exports.getInvestigationReport = read('fetch investigation report', async (req, res) => {
  const { data } = await osintApi.get(
    `/api/v1/investigations/${id(req.params.investigationId)}/report`, tenantHeaders(req),
  );
  res.json(data);
});

// PUT /api/osint-intel/investigations/:investigationId/notes   { analyst_notes* }
exports.updateInvestigationNotes = write('update investigation notes', async (req, res) => {
  const analyst_notes = req.body?.analyst_notes;
  if (analyst_notes === undefined) {
    return res.status(400).json({ message: 'analyst_notes is required' });
  }
  const { data } = await osintApi.put(
    `/api/v1/investigations/${id(req.params.investigationId)}/notes`,
    { analyst_notes }, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/osint-intel/investigations/:investigationId/cancel
exports.cancelInvestigation = write('cancel investigation', async (req, res) => {
  const { data } = await osintApi.post(
    `/api/v1/investigations/${id(req.params.investigationId)}/cancel`, null, tenantHeaders(req),
  );
  res.json(data);
});

// ── Search ────────────────────────────────────────────────────────────────────

// GET /api/osint-intel/search  ->  GET /osint/api/v1/search
// Query: q*, page=1, language=en, safesearch=0
exports.searchGet = read('run search', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await osintApi.get('/api/v1/search', {
    params: pickParams(req.query, ['q', 'page', 'language', 'safesearch']),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/osint-intel/search  ->  POST /osint/api/v1/search
// Body: { query*, page, language, safesearch }
exports.searchPost = read('run search', async (req, res) => {
  const body = pickBody(req.body, ['query', 'page', 'language', 'safesearch']);
  if (!body.query) return res.status(400).json({ message: 'query is required' });

  const { data } = await osintApi.post('/api/v1/search', body, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// ── Utilities ─────────────────────────────────────────────────────────────────

// POST /api/osint-intel/utils/pwned-password  ->  POST /osint/api/v1/utils/pwned-password
// Body: { password* } -> { pwned, times_seen, note }
// The candidate password is forwarded to the upstream check and is never logged
// here, never stored, and never echoed back in the response.
exports.checkPwnedPassword = read('check password exposure', async (req, res) => {
  const password = req.body?.password;
  if (!password) return res.status(400).json({ message: 'password is required' });

  try {
    const { data } = await osintApi.post(
      '/api/v1/utils/pwned-password', { password }, tenantHeaders(req),
    );
    res.json(data);
  } catch (err) {
    // Deliberately not using forwardError's logging path with the body in scope.
    const status = err.response?.status;
    res.status(status || 502).json({ message: 'Failed to check password exposure' });
  }
});

// ── Service status ────────────────────────────────────────────────────────────

// GET /api/osint-intel/health  ->  GET /osint/health
exports.getHealth = async (req, res) => {
  try {
    if (!requireTenant(req, res)) return;
    const { data } = await osintApi.get('/health', tenantHeaders(req));
    res.json({ ...data, can_manage: canWrite(req.user) });
  } catch (err) {
    console.error(`[${TAG}] getHealth error:`, err.message);
    res.status(503).json({ status: 'error', message: 'OSINT service is not reachable' });
  }
};

// GET /api/osint-intel/ready  ->  GET /osint/ready
exports.getReadiness = read('check readiness', async (req, res) => {
  const { data } = await osintApi.get('/ready', tenantHeaders(req));
  res.json(data);
});

// GET /api/osint-intel/sources/health  ->  GET /osint/api/v1/sources/health
// Per-adapter reachability, so the UI can say which data source is degraded.
exports.getSourceHealth = read('fetch source health', async (req, res) => {
  const { data } = await osintApi.get('/api/v1/sources/health', tenantHeaders(req));
  res.json(data);
});

// GET /api/osint-intel/metrics  ->  GET /osint/metrics   (Prometheus text, admin-only)
exports.getMetrics = write('fetch metrics', async (req, res) => {
  const upstream = await osintApi.get('/metrics', {
    ...tenantHeaders(req),
    responseType: 'text',
  });
  res.type('text/plain').send(upstream.data);
});

// ══ Ingestion ════════════════════════════════════════════════════════════════
// The upstream runs the lookup; the findings are written to this tenant's own
// collection and read back from there.

// POST /api/osint-intel/ingest/lookup/:type   { value* }
// type is one of email | phone | username | domain | person.
exports.ingestLookup = write('run and store lookup', async (req, res) => {
  const { type } = req.params;
  if (!osintIngest.LOOKUPS[type]) {
    return res.status(400).json({
      message: `Unknown lookup type "${type}". Expected one of: ${Object.keys(osintIngest.LOOKUPS).join(', ')}`,
    });
  }

  // Accept the value under `value` or under the upstream's own field name, so
  // a caller that already knows the API does not have to rename it.
  const value = req.body?.value ?? req.body?.[osintIngest.LOOKUPS[type].field];
  if (!value) return res.status(400).json({ message: 'value is required' });

  const result = await runIngestion({
    req, service: 'osint', operation: `lookup_${type}`, params: { type, value },
    fetch: () => osintIngest.ingestLookup(req, type, value),
  });
  res.json(result);
});

// POST /api/osint-intel/ingest/investigations/:investigationId
// Refreshes this tenant's stored copy of one investigation.
exports.ingestInvestigation = write('store investigation', async (req, res) => {
  const { investigationId } = req.params;

  const result = await runIngestion({
    req, service: 'osint', operation: 'investigation',
    params: { investigation_id: investigationId },
    fetch: () => osintIngest.ingestInvestigation(req, investigationId),
  });
  res.json(result);
});

// POST /api/osint-intel/ingest/investigations   { limit }
// Backfills every investigation the upstream currently holds.
exports.ingestAllInvestigations = write('backfill investigations', async (req, res) => {
  const options = pickBody(req.body, ['limit']);

  const result = await runIngestion({
    req, service: 'osint', operation: 'backfill_investigations', params: options,
    fetch: () => osintIngest.ingestAllInvestigations(req, options),
  });
  res.json(result);
});

// ══ Stored findings (this tenant's MongoDB) ══════════════════════════════════

// GET /api/osint-intel/stored/findings
// Query: q, identifier_type, status, identifier, entity, date_from, date_to, limit, offset|page
exports.listStoredFindings = read('list stored findings', async (req, res) => {
  const filter = { tenant_id: req.tenantId };
  const { q, identifier_type, status, identifier, entity, date_from, date_to } = req.query;

  if (identifier_type) filter.identifier_type = identifier_type;
  if (status) filter.status = status;
  if (identifier) filter.normalized_identifier = contains(identifier);
  if (entity) filter.entity_values = contains(entity);
  if (q) filter.$or = [{ input_identifier: contains(q) }, { analyst_notes: contains(q) }];

  const fetched = dateRange(date_from, date_to);
  if (fetched) filter.fetched_at = fetched;

  // The embedded arrays make a full record large; the list view needs only the
  // header fields, and the single-finding endpoint below returns everything.
  const page = await findPage(OsintFinding, filter, paging(req.query), {
    sort: { fetched_at: -1 },
    projection: {
      jobs: 0, entities: 0, relationships: 0, evidence: 0,
      pivots: 0, graph: 0, timeline: 0, report: 0,
    },
  });

  res.json({ ...page, can_manage: canWrite(req.user) });
});

// GET /api/osint-intel/stored/findings/:investigationId   (full record)
exports.getStoredFinding = read('fetch stored finding', async (req, res) => {
  const finding = await OsintFinding.findOne({
    tenant_id: req.tenantId,
    investigation_id: req.params.investigationId,
  }).lean();

  if (!finding) return res.status(404).json({ message: 'Investigation not found in stored findings' });
  res.json(finding);
});

// GET /api/osint-intel/stored/stats
exports.getStoredStats = read('fetch stored stats', async (req, res) => {
  const [total, byType, run] = await Promise.all([
    OsintFinding.countDocuments({ tenant_id: req.tenantId }),
    OsintFinding.aggregate([
      { $match: { tenant_id: req.tenantId } },
      { $group: { _id: '$identifier_type', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $project: { _id: 0, identifier_type: '$_id', count: 1 } },
    ]),
    lastRun(req.tenantId, 'osint'),
  ]);

  res.json({ total_findings: total, by_identifier_type: byType, last_ingestion: run, can_manage: canWrite(req.user) });
});
