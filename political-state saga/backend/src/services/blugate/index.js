/**
 * BluGate — the one way this backend reaches a social platform.
 *
 *   const blugate = require('../services/blugate');
 *   const data = await blugate.x('USER_TWEETS', { user: '44196397', count: 20 });
 *   const feed = await blugate.instagram('POSTS', { username: 'someone' });
 *
 * The caller names a platform and an endpoint key. Everything else — the
 * gateway URL, the tenant's API key and client code, whether the endpoint is a
 * GET with a query string or a POST with a JSON body — is resolved here. No
 * controller or service builds a provider URL or holds a provider credential.
 *
 * The tenant comes from the ambient request scope, so a call made while serving
 * tenant A can only ever spend tenant A's quota. Background work must wrap
 * itself in runWithTenant(), the same requirement it already has for reading
 * any tenant-scoped model — which the monitor pipeline already satisfies via
 * services/pipeline/tenantWorkerPool.
 *
 * NO DIRECT TRANSPORT HERE, UNLIKE THE POLICE SAGA
 * ------------------------------------------------
 * Police keeps a `blugate.direct` escape hatch that calls the upstream provider
 * with one environment key, bypassing the gateway. That is deliberately absent:
 * this saga routes every platform call through BluGate, so there is exactly one
 * code path and no state in which it is unclear which credential was spent.
 *
 * The consequence is intended. A tenant with no credentials entered does not
 * quietly fall back to a shared env key — it fails closed, naming the screen
 * where an operator enters them. An env fallback is how one tenant ends up
 * spending another's quota, which per-tenant keys exist to prevent.
 *
 * Google Trends, Google AI-mode and Google Search are NOT routed here. They are
 * not BluGate platforms and keep their own direct RapidAPI calls by decision.
 */

const { blugateRequest, resolveGatewayBaseUrl } = require('./blugate.http');
const { getPlatform, getEndpoint, PLATFORMS, findEndpointKeyByPath } = require('./blugate.endpoints');
const { getPlatformAuth, isConfigured: isGatewayConfigured, invalidate } = require('./blugate.auth');

const DEFAULT_TIMEOUT_MS = 60000;

/**
 * Call one BluGate endpoint for the tenant in scope.
 *
 * @param {'x'|'instagram'|'facebook'|'youtube'} slug
 * @param {string} endpointKey  a key from blugate.endpoints (e.g. 'USER_TWEETS')
 * @param {object} [params]     query string for GET, JSON body for POST
 * @param {{timeout?: number}} [options]
 * @returns {Promise<any>} the provider's response, passed through by the gateway
 */
const call = async (slug, endpointKey, params = {}, options = {}) => {
  const platform = getPlatform(slug);
  const endpoint = getEndpoint(slug, endpointKey);

  // Reads the tenant's row; throws a configuration error if it is missing,
  // disabled, or its credentials will not decrypt.
  const { auth, baseUrlOverride } = await getPlatformAuth(slug, platform.label);

  const baseUrl = resolveGatewayBaseUrl(platform.segment, {
    override: baseUrlOverride,
    envKeys: platform.envKeys,
  });

  return blugateRequest({
    // Some gateways nest the provider's own prefix beneath the segment; the
    // endpoint map records that once per platform rather than in every path.
    baseUrl: platform.pathPrefix ? `${baseUrl}${platform.pathPrefix}` : baseUrl,
    path: endpoint.path,
    method: endpoint.method,
    params,
    auth,
    timeout: options.timeout || Number(process.env.BLUGATE_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
    label: platform.label,
    endpointKey,
  });
};

// Per-platform shorthands. These read better at call sites than passing the
// slug as a string, and they make a typo a missing-function error rather than
// an unknown-platform error thrown at runtime.
const x = (endpointKey, params, options) => call('x', endpointKey, params, options);
const instagram = (endpointKey, params, options) => call('instagram', endpointKey, params, options);
const facebook = (endpointKey, params, options) => call('facebook', endpointKey, params, options);
const youtube = (endpointKey, params, options) => call('youtube', endpointKey, params, options);

/**
 * Call an endpoint by its upstream path rather than its key — the form the
 * provider services already use internally. Same auth, same tenant resolution.
 */
// `async` on purpose: findEndpointKeyByPath THROWS for a path the gateway does
// not expose, and as a plain arrow that throw escaped synchronously — before any
// .catch() could be attached, so a call site using .catch() or Promise.all
// instead of try/await crashed rather than handling it. Now every failure of
// this function, configuration or endpoint, arrives as a rejection.
const callByPath = async (slug, rawPath, params, options) =>
  call(slug, findEndpointKeyByPath(slug, rawPath), params, options);

/**
 * Can this platform be fetched right now, for the tenant in scope?
 *
 * monitorService and sourceController use this to decide whether to scan a
 * platform at all — previously they tested `!!process.env.RAPIDAPI_KEY`, which
 * is the wrong question once credentials are per tenant: it answers for the
 * process, so one tenant's missing key looked present because another's was.
 */
const isConfigured = async (slug) => isGatewayConfigured(slug);

/** Which platforms this backend can route, for logs and preflight. */
const transport = () => ({ mode: 'blugate', platforms: Object.keys(PLATFORMS) });

module.exports = {
  call,
  callByPath,
  findEndpointKeyByPath,
  x,
  instagram,
  facebook,
  youtube,
  // Configuration helpers — used by the monitor's scan gate, by health checks,
  // and by the Super Admin controller after credentials change.
  isConfigured,
  invalidate,
  PLATFORMS,
  transport,
};
