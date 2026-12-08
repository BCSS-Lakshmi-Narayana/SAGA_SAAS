/**
 * tenantEngineContext.js — THE SOCKET THE WHOLE PORT HANGS ON.
 *
 * Every piece of the stance pipeline needs the roster. In the clone it got it from a
 * module-scope `require` of config/politicalEntities.js, which is a single global roster for
 * the entire process. That one line is what made the clone un-tenantable, and replacing it
 * is this file's only job:
 *
 *      clone:  const { POLITICAL_ENTITIES } = require('../config/politicalEntities');
 *      here:   const engine = await getEngine();        // the tenant in scope
 *
 * CONTRACT
 * ────────
 * 1. `getEngine()` takes no tenant argument. It reads the tenant from AsyncLocalStorage,
 *    the same way every model in this backend does. Passing one explicitly is available
 *    (`getEngineFor`) but is for schedulers and scripts that have already entered a context.
 * 2. **It throws when there is no tenant in scope.** It does NOT fall back to a default
 *    roster. A default roster is worse than a crash here: it would score Tenant B's posts
 *    against Tenant A's camps and the output would look completely normal.
 * 3. One roster read per tenant per TTL, not per post. A pipeline run analysing 500 posts
 *    does one query, not 500.
 * 4. `invalidate(tenantId)` is called whenever the roster or its config changes. Super
 *    Admin must call it after every roster write, or edits take up to the TTL to take
 *    effect and the operator sees their change "not working".
 *
 * WHY A TTL AND AN EXPLICIT INVALIDATE
 * ────────────────────────────────────
 * The invalidate is the correctness mechanism; the TTL is the backstop for the write paths
 * nobody remembered to wire it into (a mongo shell edit, a bulk import, another process).
 * Without the TTL a missed invalidate is permanent until restart.
 */

const { getTenantId, getTenantContext } = require('../../config/tenantContext');
const { buildEngine } = require('./engineBuilder');

/** Roster changes are rare and a stale camp table is costly, so this is short. */
const TTL_MS = Number(process.env.STANCE_ENGINE_CACHE_TTL_MS) || 300000; // 5 min

/** tenantId → { engine, loadedAt, promise } */
const cache = new Map();

const now = () => Date.now();

const isFresh = (entry) => entry && entry.engine && (now() - entry.loadedAt) < TTL_MS;

/**
 * Load the raw inputs. Separated so tests can inject a loader and so the two reads are
 * visible: config comes from the PLATFORM database (Tenant is a plain mongoose model), the
 * roster from the TENANT's own database (PoliticalEntity is a tenantModel proxy).
 */
const defaultLoader = async (tenantId) => {
  // Required lazily: these pull in mongoose models, and requiring them at module load would
  // make this file unusable in a pure unit test.
  const Tenant = require('../../models/Tenant');
  const PoliticalEntity = require('../../models/PoliticalEntity');

  const tenant = await Tenant.findOne({ id: tenantId })
    .select('id slug political_config state_config location_config')
    .lean();

  if (!tenant) {
    throw new Error(`[tenantEngineContext] tenant "${tenantId}" not found in the platform database`);
  }

  const political = tenant.political_config || {};
  const state = tenant.state_config || {};
  const location = tenant.location_config || {};

  // The roster query is tenant-scoped twice over: the proxy resolves to this tenant's
  // DATABASE, and the filter pins tenant_id inside it. Belt and braces is deliberate —
  // in shared mode the database is not the boundary, the filter is.
  const entities = await PoliticalEntity.find({ tenant_id: tenantId, active: true })
    .sort({ priority: -1 })
    .lean();

  const config = {
    ...political,
    // state_config / location_config carry the state name; political_config may not.
    state: political.state || state.state || location.state_name || '',
    // Two places have carried this: the location config (where the map picker
    // writes it) and political_config (where the stance work added it). Read
    // both, or a tenant that set it in the other one silently gets no native
    // matcher and every local-script post reads as being about nowhere.
    state_name_native: political.state_name_native || location.state_name_native || '',
  };

  return { config, entities };
};

let loader = defaultLoader;

/** Swap the loader. Tests only — production must use the real one. */
const __setLoader = (fn) => { loader = fn || defaultLoader; };

const build = async (tenantId) => {
  const { config, entities } = await loader(tenantId);
  return buildEngine({ tenantId, config, entities });
};

/**
 * The engine for an explicit tenant id.
 *
 * Concurrent callers during a cold load share ONE in-flight promise. Without that, a
 * pipeline tick that fans out over 20 posts issues 20 identical roster queries before the
 * first one lands.
 */
const getEngineFor = async (tenantId) => {
  if (!tenantId) {
    throw new Error('[tenantEngineContext] getEngineFor requires a tenantId');
  }

  const entry = cache.get(tenantId);
  if (isFresh(entry)) return entry.engine;
  if (entry && entry.promise) return entry.promise;

  const promise = build(tenantId)
    .then((engine) => {
      cache.set(tenantId, { engine, loadedAt: now(), promise: null });
      return engine;
    })
    .catch((err) => {
      // A failed load must not be cached as an engine, or one bad read poisons the tenant
      // for a whole TTL.
      cache.delete(tenantId);
      throw err;
    });

  cache.set(tenantId, { engine: entry && entry.engine, loadedAt: 0, promise });
  return promise;
};

/**
 * The engine for the tenant currently in scope.
 *
 * THROWS with no tenant context. See contract note 2 — do not "fix" this with a fallback.
 */
const getEngine = async () => {
  const tenantId = getTenantId();
  if (!tenantId) {
    throw new Error(
      '[tenantEngineContext] getEngine() was called outside a tenant context. '
      + 'Stance analysis cannot run without knowing whose roster to score against — '
      + 'scoring with a default roster would label another tenant\'s posts against the '
      + 'wrong camps and look entirely normal. Wrap the work in '
      + 'runWithTenant({ tenant, tenantId, connection }, fn) (config/tenantContext.js), '
      + 'or use scheduleTenantPipeline, which already does.',
    );
  }
  return getEngineFor(tenantId);
};

/** Drop one tenant's engine, or all of them. Call after EVERY roster or config write. */
const invalidate = (tenantId) => {
  if (!tenantId) {
    const n = cache.size;
    cache.clear();
    return n;
  }
  return cache.delete(tenantId) ? 1 : 0;
};

/** Observability: what is cached right now, and how stale. */
const stats = () => ({
  ttlMs: TTL_MS,
  size: cache.size,
  tenants: [...cache.entries()].map(([tenantId, e]) => ({
    tenantId,
    ageMs: e.loadedAt ? now() - e.loadedAt : null,
    loading: !!e.promise,
    entities: e.engine ? e.engine.stats.entities : 0,
    aliases: e.engine ? e.engine.stats.aliases : 0,
  })),
});

/** The tenant context, for callers that want to log which tenant a verdict came from. */
const currentTenant = () => getTenantContext();

module.exports = { getEngine, getEngineFor, invalidate, stats, currentTenant, TTL_MS, __setLoader };
