const { clientFor, tenantHeaders, SLOW_TIMEOUT_MS } = require('../unifiedApiService');
const OsintFinding = require('../../models/OsintFinding');
const { upsertMany } = require('./ingestRunner');

// Pulls OSINT investigations out of the Unified API and into this tenant's
// database. The upstream service is called to run the lookup; the findings are
// then read back from OsintFinding, never from upstream's SQLite.
const api = () => clientFor('osint');

const KEY = ['investigation_id'];

// The five lookup endpoints, each taking a differently named single field.
const LOOKUPS = {
  email: { path: '/api/v1/email/lookup', field: 'email' },
  phone: { path: '/api/v1/phone/lookup', field: 'phone' },
  username: { path: '/api/v1/username/lookup', field: 'username' },
  domain: { path: '/api/v1/domain/lookup', field: 'domain' },
  person: { path: '/api/v1/person/lookup', field: 'person_name' },
};

/**
 * Entities arrive in whatever shape the contributing adapter produced. This
 * pulls out the handful of fields that are worth searching on without
 * discarding the originals, which stay embedded untouched.
 */
function flattenEntityValues(entities) {
  const values = new Set();
  (entities || []).forEach((entity) => {
    if (!entity || typeof entity !== 'object') return;
    ['value', 'name', 'identifier', 'canonical_value', 'label'].forEach((field) => {
      const v = entity[field];
      if (typeof v === 'string' && v.trim()) values.add(v.trim());
    });
  });
  return Array.from(values);
}

/**
 * The graph, timeline and report are separate endpoints. They are pulled
 * alongside the investigation so the stored record can render them later
 * without another upstream round trip — and they are best-effort, because an
 * investigation that is still running legitimately has none of them yet.
 */
async function fetchDerivedViews(req, investigationId) {
  const id = encodeURIComponent(investigationId);
  const get = (suffix) => api()
    .get(`/api/v1/investigations/${id}/${suffix}`, tenantHeaders(req))
    .then((r) => r.data)
    .catch(() => undefined);

  const [graph, timeline, report] = await Promise.all([
    get('graph'), get('timeline'), get('report'),
  ]);
  return { graph, timeline, report };
}

function normalize(investigation, derived, fetchedBy) {
  return {
    investigation_id: investigation.id || investigation.investigation_id,
    input_identifier: investigation.input_identifier,
    identifier_type: investigation.identifier_type,
    normalized_identifier: investigation.normalized_identifier,
    status: investigation.status,
    mode: investigation.mode,
    cancel_requested: investigation.cancel_requested,
    analyst_notes: investigation.analyst_notes,

    jobs: investigation.jobs || [],
    entities: investigation.entities || [],
    relationships: investigation.relationships || [],
    evidence: investigation.evidence || [],
    pivots: investigation.pivots || [],
    technical_metadata: investigation.technical_metadata,

    entity_values: flattenEntityValues(investigation.entities),

    graph: derived?.graph,
    timeline: derived?.timeline,
    report: derived?.report,

    upstream_created_at: investigation.created_at ? new Date(investigation.created_at) : undefined,
    upstream_updated_at: investigation.updated_at ? new Date(investigation.updated_at) : undefined,

    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

/** Pull one investigation by id, with its derived views, and store it. */
async function ingestInvestigation(req, investigationId) {
  const { data } = await api().get(
    `/api/v1/investigations/${encodeURIComponent(investigationId)}`, tenantHeaders(req),
  );
  const derived = await fetchDerivedViews(req, investigationId);
  const record = normalize(data, derived, req.user?.email || req.user?.id);

  const summary = await upsertMany(OsintFinding, req.tenantId, [record], KEY);
  summary.investigation_id = record.investigation_id;
  summary.status = record.status;
  return summary;
}

/**
 * Run a lookup and store the investigation it produces.
 *
 * The lookup response already carries the first results, but it omits
 * relationships and pivots — so the full investigation is re-read once the
 * lookup returns. That second call is against the same investigation the
 * lookup just created, not a search of upstream's store.
 */
async function ingestLookup(req, type, value) {
  const spec = LOOKUPS[type];
  if (!spec) throw new Error(`Unknown OSINT lookup type: ${type}`);

  const { data } = await api().post(spec.path, { [spec.field]: value }, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });

  const investigationId = data?.investigation_id;
  if (!investigationId) {
    // No id means nothing durable to key on, so store what came back keyed by
    // the identifier itself rather than silently dropping the result.
    const record = normalize(
      { ...data, id: `adhoc:${type}:${value}` }, null, req.user?.email || req.user?.id,
    );
    const summary = await upsertMany(OsintFinding, req.tenantId, [record], KEY);
    summary.notes = 'Upstream returned no investigation_id; stored under a generated key.';
    return summary;
  }

  const summary = await ingestInvestigation(req, investigationId);
  summary.lookup_type = type;
  return summary;
}

/**
 * Store every investigation the upstream currently knows about.
 *
 * Used to backfill this tenant's copy — for instance after the collection is
 * first introduced, when lookups already exist upstream but none of them have
 * been pulled across yet.
 */
async function ingestAllInvestigations(req, options = {}) {
  const limit = Math.min(Number(options.limit) || 50, 200);

  const { data } = await api().get('/api/v1/investigations', {
    params: { limit }, ...tenantHeaders(req),
  });
  const list = Array.isArray(data) ? data : [];
  if (!list.length) return { fetched: 0, inserted: 0, updated: 0, skipped: 0 };

  const fetchedBy = req.user?.email || req.user?.id;
  const records = [];

  // Sequential on purpose: each investigation costs four upstream calls (the
  // record plus three derived views), and the adapters behind them are the
  // slowest part of this service. Fanning out would risk tripping its limits
  // for a backfill that is not latency-sensitive.
  for (const summaryRow of list) {
    const investigationId = summaryRow.id || summaryRow.investigation_id;
    if (!investigationId) continue;
    try {
      const { data: full } = await api().get(
        `/api/v1/investigations/${encodeURIComponent(investigationId)}`, tenantHeaders(req),
      );
      const derived = await fetchDerivedViews(req, investigationId);
      records.push(normalize(full, derived, fetchedBy));
    } catch (err) {
      // One unreadable investigation should not abandon the backfill.
      records.push(normalize(summaryRow, null, fetchedBy));
    }
  }

  return upsertMany(OsintFinding, req.tenantId, records, KEY);
}

module.exports = { ingestLookup, ingestInvestigation, ingestAllInvestigations, LOOKUPS };
