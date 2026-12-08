/**
 * llmProvider — which LLM backend a given tenant's analysis runs on.
 *
 * Strategy comes from the tenant's own `Settings.llm_provider`:
 *   'ollama' — local model only; a failure is a failure
 *   'github' — hosted model only; a failure is a failure
 *   'auto'   — try local first, fall back to hosted on failure
 *
 * Unset falls back to the deployment default (`PRIMARY_LLM_PROVIDER`, else
 * 'auto'), so a tenant nobody has configured keeps the behaviour it has today.
 *
 * ── WHY THE CACHE IS KEYED BY TENANT ────────────────────────────────────────
 * The single-client original cached the resolved provider in ONE module-level
 * slot. Ported as-is into a multi-tenant process that is exactly the R5 leak:
 * whichever tenant's analysis ran first would pin the provider for every other
 * tenant for the whole TTL. A tenant pinned to 'ollama' — say because its
 * contract forbids sending text to a hosted model — would silently start
 * falling back to the hosted one because an unrelated tenant warmed the cache
 * with 'auto'. The database read was never the problem; the memory in front of
 * it was. So the cache is a Map keyed by tenant id, and a resolve with no
 * tenant in scope gets its own '_default' slot rather than borrowing someone
 * else's answer.
 */

const { AsyncLocalStorage } = require('async_hooks');

let getTenantId = () => null;
try {
  ({ getTenantId } = require('../config/tenantContext'));
} catch (_) { /* optional: unit tests load this module standalone */ }

let Settings = null;
try {
  Settings = require('../models/Settings');
} catch (_) { /* optional during tests */ }

const VALID_PROVIDERS = ['ollama', 'github', 'auto'];

const FLAG_CACHE_MS = parseInt(process.env.LLM_PROVIDER_FLAG_CACHE_MS || '30000', 10);

/** Deployment-wide default when a tenant has expressed no preference. */
const deploymentDefault = () => {
  const raw = String(process.env.PRIMARY_LLM_PROVIDER || '').trim().toLowerCase();
  return VALID_PROVIDERS.includes(raw) ? raw : 'auto';
};

/** tenantId → { value, at }. Never a single shared slot; see the note above. */
const cacheByTenant = new Map();

const NO_TENANT = '_default';

const slotFor = (tenantId) => {
  const id = tenantId === undefined || tenantId === null ? '' : String(tenantId).trim();
  return id || NO_TENANT;
};

/**
 * Per-call-tree provider pin, scoped with AsyncLocalStorage rather than a
 * global. Lets one caller guarantee a single provider for everything inside its
 * own call — and therefore guarantee the hosted model is never reached — without
 * touching the setting every other caller reads. Nothing outside a
 * withForcedProvider() scope is affected.
 */
const providerOverrideStorage = new AsyncLocalStorage();

const withForcedProvider = (provider, fn) => {
  const p = String(provider || '').trim().toLowerCase();
  if (!VALID_PROVIDERS.includes(p)) {
    throw new Error(`[llmProvider] withForcedProvider: unknown provider '${provider}'`);
  }
  return providerOverrideStorage.run(p, fn);
};

/** The provider pinned for this call tree, or null. */
const forcedProvider = () => providerOverrideStorage.getStore() || null;

/**
 * Read the tenant's configured provider, cached per tenant for FLAG_CACHE_MS.
 *
 * @param {string} [tenantId] defaults to the tenant in the current async scope
 */
const getProvider = async (tenantId) => {
  const slot = slotFor(tenantId !== undefined ? tenantId : getTenantId());

  const hit = cacheByTenant.get(slot);
  if (hit && Date.now() - hit.at < FLAG_CACHE_MS) return hit.value;

  let value = deploymentDefault();
  try {
    if (Settings) {
      // Settings is a tenantModel, so this read is already bound to the tenant
      // connection in scope. An explicit tenantId is honoured where the caller
      // has one (schedulers iterating tenants).
      const query = slot === NO_TENANT ? {} : { tenant_id: slot };
      const doc = await Settings.findOne(query).select('llm_provider').lean();
      const raw = String(doc?.llm_provider || '').trim().toLowerCase();
      if (VALID_PROVIDERS.includes(raw)) value = raw;
    }
  } catch (err) {
    console.warn(`[llmProvider] could not read Settings.llm_provider for ${slot}: ${err.message}`);
  }

  cacheByTenant.set(slot, { value, at: Date.now() });
  return value;
};

/**
 * The provider to use right now: a forced pin wins, otherwise the tenant's
 * configured value.
 */
const resolveProvider = async (tenantId) => forcedProvider() || getProvider(tenantId);

/**
 * Drop cached flags. With a tenant id, only that tenant's slot — so changing
 * one tenant's setting does not force every other tenant back to the database.
 */
const invalidateProviderCache = (tenantId) => {
  if (tenantId === undefined || tenantId === null) {
    cacheByTenant.clear();
    return;
  }
  cacheByTenant.delete(slotFor(tenantId));
};

/**
 * The ordered list of backends to attempt for this tenant. One entry for a
 * pinned provider (so a failure surfaces instead of silently switching), two
 * for 'auto'.
 */
const providerChain = async (tenantId) => {
  const provider = await resolveProvider(tenantId);
  if (provider === 'ollama') return ['ollama'];
  if (provider === 'github') return ['github'];
  return ['ollama', 'github'];
};

/** Inspect the cache — used by the tenancy verifier, not by request paths. */
const stats = () => ({
  slots: cacheByTenant.size,
  entries: Object.fromEntries(
    [...cacheByTenant.entries()].map(([k, v]) => [k, { value: v.value, age_ms: Date.now() - v.at }]),
  ),
  ttl_ms: FLAG_CACHE_MS,
  deployment_default: deploymentDefault(),
});

module.exports = {
  VALID_PROVIDERS,
  getProvider,
  resolveProvider,
  providerChain,
  invalidateProviderCache,
  withForcedProvider,
  forcedProvider,
  deploymentDefault,
  stats,
  FLAG_CACHE_MS,
};
