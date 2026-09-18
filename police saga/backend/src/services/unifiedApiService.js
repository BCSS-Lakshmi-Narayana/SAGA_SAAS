const axios = require('axios');

// Unified Saga API — one external FastAPI process (repo: saga-apis) serving four
// independent services behind a single base URL, each under its own path prefix:
//
//   /scrape/*    Bluweb        web crawling, documents, entities, stories
//   /osint/*     OSINT         identifier lookups + investigations
//   /reddit/*    reddit_server Reddit posts/users/subreddits + RSS monitoring
//   /telegram/*  telegram_poc  Telegram sources, messages, live search
//
// Same proxy shape as webArticlesController.js: an env-var base URL, an
// X-Tenant-Id header derived from THIS backend's own authenticated session
// (never from the client), and an optional shared X-API-Key proving to the
// upstream that the caller is this backend and not a browser.
//
// The four services stay logically separate — each gets its own client, its own
// controller and its own route table. This module only holds what would
// otherwise be copied verbatim four times.
const UNIFIED_API_URL = (process.env.UNIFIED_API_URL || 'http://localhost').replace(/\/+$/, '');

// Only reddit_server supports an API key today (its API_KEYS setting); the other
// three ignore the header. Sending it uniformly costs nothing and means enabling
// auth upstream later needs no change here.
const UNIFIED_API_KEY = process.env.UNIFIED_API_KEY || '';

// Upstream nginx allows 300s. Most calls are fast database reads, but several
// endpoints make live network calls (Telegram MTProto, Reddit OAuth, OSINT
// adapters, Bluweb instant crawl) and legitimately take much longer, so slow
// routes pass an explicit per-request timeout rather than raising this default
// for everything.
const DEFAULT_TIMEOUT_MS = Number(process.env.UNIFIED_API_TIMEOUT_MS || 30000);

/** Long timeout for endpoints that perform live third-party network work. */
const SLOW_TIMEOUT_MS = Number(process.env.UNIFIED_API_SLOW_TIMEOUT_MS || 180000);

function createNamespaceClient(namespace) {
  return axios.create({
    baseURL: `${UNIFIED_API_URL}/${namespace}`,
    timeout: DEFAULT_TIMEOUT_MS,
    headers: UNIFIED_API_KEY ? { 'X-API-Key': UNIFIED_API_KEY } : {},
    // Large crawl/search payloads: don't let axios truncate a legitimate response.
    maxContentLength: 50 * 1024 * 1024,
    maxBodyLength: 50 * 1024 * 1024,
  });
}

/**
 * Per-request config. The tenant always comes from the backend session, so a
 * client cannot select another tenant's data by sending its own header.
 */
const tenantHeaders = (req, extra = {}) => ({
  headers: { 'X-Tenant-Id': req.tenantId || '', ...extra },
});

/** Tenant guard — answers the request itself and returns false when absent. */
function requireTenant(req, res) {
  if (!req.tenantId) {
    res.status(403).json({ message: 'Tenant context required' });
    return false;
  }
  return true;
}

// Writes and live third-party actions are admin-only, matching the roles
// webArticlesController.js already uses for tenant-wide changes. Reads stay open
// to anyone who can reach the tool page.
const WRITE_ROLES = ['superadmin', 'super_admin', 'admin'];

function canWrite(user) {
  return !!user && WRITE_ROLES.includes(user.role);
}

/** Write guard — answers the request itself and returns false when denied. */
function requireWriteAccess(req, res) {
  if (!requireTenant(req, res)) return false;
  if (!canWrite(req.user)) {
    res.status(403).json({ message: 'Not authorized to perform this action' });
    return false;
  }
  return true;
}

/**
 * Restricted to the platform owner. Used for the Telegram account login flow,
 * which sends a real SMS and accepts the account's 2FA password — an operator
 * action against the shared upstream account, not tenant-level functionality.
 */
function requireSuperAdmin(req, res) {
  if (!requireTenant(req, res)) return false;
  if (!req.user || !['superadmin', 'super_admin'].includes(req.user.role)) {
    res.status(403).json({ message: 'Not authorized: platform administrator only' });
    return false;
  }
  return true;
}

/**
 * The upstream answers a rejected request with a precise FastAPI `detail`
 * (validation error, not found, quota exhausted). Passing it through unchanged
 * is what lets the UI show something useful instead of a generic failure.
 */
function forwardError(tag, err, res, fallback) {
  const status = err.response?.status;
  const detail = err.response?.data?.detail ?? err.response?.data?.error?.message;

  if (err.code === 'ECONNABORTED') {
    console.error(`[${tag}] timeout:`, err.message);
    return res.status(504).json({ message: 'Unified API timed out' });
  }
  if (!err.response) {
    console.error(`[${tag}] unreachable:`, err.message);
    return res.status(503).json({ message: 'Unified API is not reachable' });
  }
  if (detail) {
    const message = typeof detail === 'string' ? detail : JSON.stringify(detail);
    return res.status(status).json({ message });
  }
  console.error(`[${tag}] ${fallback}:`, err.message);
  return res.status(status || 502).json({ message: fallback });
}

/** Drops undefined/empty entries so axios doesn't serialize `?q=undefined`. */
function pickParams(source, keys) {
  const out = {};
  keys.forEach((key) => {
    const value = source?.[key];
    if (value !== undefined && value !== null && value !== '') out[key] = value;
  });
  return out;
}

/** Same, for JSON request bodies. */
function pickBody(source, keys) {
  const out = {};
  keys.forEach((key) => {
    const value = source?.[key];
    if (value !== undefined) out[key] = value;
  });
  return out;
}

// One client per namespace, shared by that service's controller and its ingest
// module. They issue the same calls against the same base URL; two axios
// instances would only mean two sets of defaults to keep in step.
const clients = new Map();

function clientFor(namespace) {
  if (!clients.has(namespace)) clients.set(namespace, createNamespaceClient(namespace));
  return clients.get(namespace);
}

module.exports = {
  UNIFIED_API_URL,
  DEFAULT_TIMEOUT_MS,
  SLOW_TIMEOUT_MS,
  createNamespaceClient,
  clientFor,
  tenantHeaders,
  requireTenant,
  requireWriteAccess,
  requireSuperAdmin,
  canWrite,
  forwardError,
  pickParams,
  pickBody,
};
