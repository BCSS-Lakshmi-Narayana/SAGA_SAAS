/**
 * displayGate — keep a freshly ingested record OUT of the UI until the pipeline has
 * scored it, so an operator never sees a card appear with no sentiment and then
 * silently change a minute later.
 *
 * THE RULE: a record ingested from now on is displayed only once its analysis is
 * complete. Not "after N hours". Complete, or hidden — for as long as it takes.
 *
 * ─── WHY THERE IS A TIMESTAMP IN HERE AT ALL ────────────────────────────────────
 * It is a LEGACY LINE, not a timeout. A plain `analysed = true` filter cannot tell
 * "not scored YET" from "was never scored, months ago". An unconditional gate would
 * hide every already-stored unscored record the moment it shipped, with no error and
 * no way for anyone to notice they were gone.
 *
 * So the line says: everything already in a tenant's database when the gate first ran
 * for that tenant is history and always displays; everything ingested after it must
 * be scored.
 *
 * ─── WHY THE LINE IS PERSISTED, NOT `new Date()` AT BOOT ────────────────────────
 * The obvious implementation — capture the line at require() time — is wrong, and
 * subtly so. It moves forward on every restart, which means anything still waiting
 * for analysis is silently reclassified as "history" and released UNSCORED. It would
 * fire hardest exactly when the pipeline is struggling and the pending queue is
 * longest, which is the one case the gate exists for.
 *
 * So the line is written ONCE per tenant, with `$setOnInsert`, and every later boot
 * reads that same value back. A plain collection handle is used rather than a
 * Mongoose model on purpose: nothing else touches this document, so no schema, no
 * strict-mode surprises, and no settings controller can overwrite it.
 *
 * ─── WHY EVERY PIECE OF STATE HERE IS KEYED BY TENANT ───────────────────────────
 * This is the part that differs from the clone, which held `startAt` and the alert
 * cache in module-level singletons. In this saga each tenant has its own database, so
 * a single shared line would be whichever tenant's database happened to be opened
 * first — and every other tenant would be gated against a date that means nothing in
 * their data. Worse, the alert cache would serve one tenant's hidden-id list to
 * another, which is a cross-tenant leak and not merely a wrong answer.
 *
 * So: `startAt` is a Map keyed by tenant, the alert cache is a Map keyed by tenant,
 * and the flag document carries `tenant_id` so it is also correct in shared-DB mode
 * where every tenant lives in one database.
 *
 * ─── FAIL OPEN, ALWAYS ──────────────────────────────────────────────────────────
 * Until a tenant's line is loaded the gates return null — i.e. they show everything.
 * Withholding records on the strength of a line we have not loaded would be guessing,
 * and guessing in the hiding direction is the one failure worth avoiding: a hidden
 * record looks exactly like a record that does not exist.
 *
 * ─── ENV ────────────────────────────────────────────────────────────────────────
 *   HIDE_UNANALYSED_POSTS       'false' disables every gate outright (default on)
 *   REQUIRE_TOPIC_FOR_DISPLAY   'false' drops the topic condition from the mention
 *                               gate (default on). News never carries a topic.
 *   ANALYSIS_GATE_START_AT      ISO date; overrides the persisted line for ALL tenants
 *   ANALYSIS_PENDING_WINDOW_HOURS  optional age-out for pending records. 0/unset means
 *                               never age out (the intended behaviour)
 *   ALERT_GATE_CACHE_MS         alert-gate cache TTL, default 30000
 */
const mongoose = require('mongoose');
const { getTenantId, getConnection } = require('./tenantContext');

const ENABLED = String(process.env.HIDE_UNANALYSED_POSTS || 'true').toLowerCase() !== 'false';
const REQUIRE_TOPIC = String(process.env.REQUIRE_TOPIC_FOR_DISPLAY || 'true').toLowerCase() !== 'false';

// 0 (the default) means "no age-out" — a pending record waits as long as it takes.
const WINDOW_HOURS = Number(process.env.ANALYSIS_PENDING_WINDOW_HOURS || 0);
const ALERT_CACHE_MS = Number(process.env.ALERT_GATE_CACHE_MS || 30000);

const FLAG_COLLECTION = 'system_flags';
const FLAG_KEY = 'display_gate_start_at';

/** "this field holds a real value", as a Mongo fragment. */
const SET = { $exists: true, $nin: [null, ''] };

const envStart = (() => {
  if (!process.env.ANALYSIS_GATE_START_AT) return null;
  const d = new Date(process.env.ANALYSIS_GATE_START_AT);
  return Number.isNaN(d.getTime()) ? null : d;
})();

/** tenantId -> Date. Absent means "not resolved yet — show everything". */
const startAtByTenant = new Map();
/** tenantId -> { at, fragment } */
const alertCacheByTenant = new Map();

/** Tenant key for the maps. A tenant-less context gets its own slot, never a shared one. */
const tenantKey = () => getTenantId() || '__no_tenant__';

const db = () => {
  const conn = getConnection();
  return (conn && conn.db) || mongoose.connection.db;
};

/**
 * Load (or, on this tenant's first run, write) its legacy line.
 *
 * Safe to call repeatedly and safe to call concurrently from several instances:
 * `$setOnInsert` means whichever one gets there first defines the line and the rest
 * read it back. Never throws — a gate that cannot read its own config must not take
 * the API down.
 */
const initDisplayGate = async () => {
  const key = tenantKey();
  if (envStart) {
    startAtByTenant.set(key, envStart);
    return envStart;
  }
  if (startAtByTenant.has(key)) return startAtByTenant.get(key);

  try {
    const database = db();
    if (!database) return null;
    const col = database.collection(FLAG_COLLECTION);
    const tenantId = getTenantId() || null;

    await col.updateOne(
      { key: FLAG_KEY, tenant_id: tenantId },
      { $setOnInsert: { key: FLAG_KEY, tenant_id: tenantId, value: new Date(), created_at: new Date() } },
      { upsert: true }
    );
    const doc = await col.findOne({ key: FLAG_KEY, tenant_id: tenantId });
    const resolved = doc && doc.value ? new Date(doc.value) : null;
    if (resolved) startAtByTenant.set(key, resolved);
    console.log(`[displayGate] tenant=${tenantId || '(none)'} enabled=${ENABLED} start=${resolved ? resolved.toISOString() : 'unresolved'} requireTopic=${REQUIRE_TOPIC} windowHours=${WINDOW_HOURS}`);
    return resolved;
  } catch (err) {
    // Stays open rather than hiding on a guess.
    console.error(`[displayGate] could not resolve start line for ${tenantKey()}, gates stay open: ${err.message}`);
    return null;
  }
};

/**
 * Tenants whose init is already running, so a burst of requests triggers one lookup
 * rather than one per request.
 */
const initInFlight = new Set();

/**
 * Kick off a resolve for a tenant that has no line yet, without blocking this request.
 *
 * Needed because the boot-time init only covers tenants that existed at boot. A tenant
 * provisioned afterwards — or one whose boot lookup failed — would otherwise stay
 * ungated until the next restart, and since the gate fails open that means the feature
 * silently does nothing for them.
 *
 * This request still shows everything (the line is not known yet, and guessing in the
 * hiding direction is the one thing to avoid); the next one is gated.
 */
const kickInit = () => {
  const key = tenantKey();
  if (initInFlight.has(key) || startAtByTenant.has(key)) return;
  initInFlight.add(key);
  // getConnection()/getTenantId() read AsyncLocalStorage, so this must be started
  // inside the current context — which it is, being called synchronously from a gate.
  Promise.resolve()
    .then(() => initDisplayGate())
    .catch(() => {})
    .finally(() => initInFlight.delete(key));
};

const startAt = () => {
  if (envStart) return envStart;
  const line = startAtByTenant.get(tenantKey());
  if (line) return line;
  if (ENABLED) kickInit();
  return null;
};

const active = () => ENABLED && startAt() instanceof Date;

/**
 * Build the filter fragment. `scoredConditions` are ANDed to mean "fully scored";
 * `ageField` is what places a record on the legacy side of the line. A record
 * displays when it is fully scored, OR predates the line, OR has no timestamp at all
 * (nothing to compare, so never withhold it).
 */
const gate = (scoredConditions, ageField) => {
  const line = startAt();
  const passes = [
    { $and: scoredConditions },
    { [ageField]: { $lt: line } },
    { [ageField]: null },
  ];
  if (WINDOW_HOURS > 0) {
    passes.push({ [ageField]: { $lt: new Date(Date.now() - WINDOW_HOURS * 3600 * 1000) } });
  }
  return { $or: passes };
};

/**
 * Mentions / grievances.
 *
 * The scored test mirrors the read order in services/stance/labels.js
 * (`analysis.stance || analysis.political_stance`, with `client_sentiment` as the
 * inferred fallback) because a card is displayable exactly when that read order can
 * produce a label. A Mongo filter cannot call that function, so this is the
 * filter-expressible mirror of it — if the read order in labels.js changes, this must
 * change with it. A drift test asserts the two still name the same fields.
 */
const grievanceGate = () => {
  if (!active()) return null;
  const scored = [
    { 'analysis.analyzed_at': { $ne: null } },
    {
      $or: [
        { 'analysis.stance': SET },
        { 'analysis.political_stance': SET },
        { 'analysis.client_sentiment': SET },
      ],
    },
  ];
  if (REQUIRE_TOPIC) scored.push({ 'analysis.topic_taxonomy_version': { $ne: null } });
  return gate(scored, 'detected_date');
};

/**
 * News. Aged on `scraped_at` — when WE received it, not when the outlet published it,
 * since a backdated article is not "pending".
 */
const newsGate = () => {
  if (!active()) return null;
  const scored = [
    { 'analysis.analyzed_at': { $ne: null } },
    {
      $or: [
        { 'analysis.stance': SET },
        { 'analysis.client_sentiment': SET },
      ],
    },
  ];
  // No topic condition here: the news writer (rssAnalysisService) stores no topic
  // and NewsArticle has no topic field, and a news card shows none. Requiring one
  // hid every fully analysed article scraped after the line.
  return gate(scored, 'scraped_at');
};

/* ─── alerts ───────────────────────────────────────────────────────────────────
 *
 * Alerts cannot use the same shape, because the stance an alert card DISPLAYS is not
 * necessarily the one stored on the alert: the read order in labels.js consults the
 * alert's own `llm_analysis` / `political` AND the linked Analysis record. Judging an
 * alert by its own fields alone understates coverage and would hide cards that will
 * render perfectly well.
 *
 * So this resolves the join itself and returns an id-exclusion fragment. Mongo cannot
 * filter on a joined collection inside a find(), and a $lookup here would risk the
 * 32MB sort limit on a large alert set. Resolving it instead is cheap because the
 * candidate set is only the alerts created since this tenant's line.
 *
 * It is async and cached per tenant for that reason.
 */

const hasStance = (a) => !!(a && (a.stance || a.political_stance || a.client_sentiment));

const alertGate = async () => {
  if (!active()) return null;

  const key = tenantKey();
  const cached = alertCacheByTenant.get(key);
  if (cached && Date.now() - cached.at < ALERT_CACHE_MS) return cached.fragment;

  let fragment = null;
  try {
    const database = db();
    if (!database) return null;
    const tenantId = getTenantId() || null;
    const line = startAt();

    // tenant_id on the candidate read as well as the per-tenant connection: in
    // shared-DB mode the connection alone does not scope anything.
    const since = { created_at: { $gte: line } };
    if (tenantId) since.tenant_id = tenantId;

    const filter = WINDOW_HOURS > 0
      ? { $and: [since, { created_at: { $gte: new Date(Date.now() - WINDOW_HOURS * 3600 * 1000) } }] }
      : since;

    const candidates = await database.collection('alerts')
      .find(filter)
      // Whole subdocs, not dotted leaves: both are small, hasStance() below decides
      // what counts, and a dotted `'political.stance': 1` line is indistinguishable
      // from a $set to the Rule A guard in scripts/check-stance-writers.js.
      .project({ id: 1, content_id: 1, llm_analysis: 1, political: 1 })
      .toArray();

    // Anything already carrying its own stance is done; only the rest needs a join.
    const pending = candidates.filter((a) => !hasStance(a.llm_analysis) && !hasStance(a.political));

    if (pending.length) {
      const contentIds = [...new Set(pending.map((a) => a.content_id).filter(Boolean))];
      const analysisFilter = { content_id: { $in: contentIds } };
      if (tenantId) analysisFilter.tenant_id = tenantId;

      const analyses = contentIds.length
        ? await database.collection('analyses')
            .find(analysisFilter)
            .project({ content_id: 1, llm_analysis: 1 })
            .toArray()
        : [];

      const scored = new Set(
        analyses.filter((a) => hasStance(a.llm_analysis)).map((a) => a.content_id)
      );
      const hide = pending
        .filter((a) => !a.content_id || !scored.has(a.content_id))
        .map((a) => a.id)
        .filter(Boolean);
      if (hide.length) fragment = { id: { $nin: hide } };
    }
  } catch (err) {
    // Same principle as initDisplayGate: never hide on a failed lookup.
    console.error(`[displayGate] alert gate lookup failed for ${key}, showing all alerts: ${err.message}`);
    fragment = null;
  }

  alertCacheByTenant.set(key, { at: Date.now(), fragment });
  return fragment;
};

/** Merge a gate into an existing filter without clobbering a caller's own $and/$or. */
const applyGate = (filter, gateFragment) => {
  if (!gateFragment) return filter;
  const existing = Array.isArray(filter.$and) ? filter.$and : [];
  return { ...filter, $and: [...existing, gateFragment] };
};

/** Test seam: drop all resolved state so a test can set up a different tenant. */
const _reset = () => {
  startAtByTenant.clear();
  alertCacheByTenant.clear();
  initInFlight.clear();
};

/** Test seam: set a tenant's line without touching a database. */
const _setStartAt = (tenantId, date) => {
  startAtByTenant.set(tenantId || '__no_tenant__', date);
};

module.exports = {
  initDisplayGate,
  grievanceGate,
  newsGate,
  alertGate,
  applyGate,
  _reset,
  _setStartAt,
  _config: {
    ENABLED,
    REQUIRE_TOPIC,
    WINDOW_HOURS,
    ALERT_CACHE_MS,
    FLAG_COLLECTION,
    FLAG_KEY,
    get startAt() { return startAt(); },
  },
};
