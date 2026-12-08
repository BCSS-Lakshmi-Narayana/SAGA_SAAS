const axios = require('axios');
const fallback = require('../services/webArticlesFallback');

// Web Articles — standalone FastAPI service (police saga/web articles),
// independently deployable and independently startable from this backend.
// Same proxy shape as ragController.js's RAG_API_URL: an env-var base URL,
// an X-Tenant-Id header derived from THIS backend's own authenticated
// session (never from the client directly), and a shared X-API-Key proving
// to the Python service that the caller is this backend, not a browser.
const WEB_ARTICLES_URL = process.env.WEB_ARTICLES_URL || 'http://localhost:8110';
const WEB_ARTICLES_API_KEY = process.env.WEB_ARTICLES_API_KEY || '';

const webArticlesApi = axios.create({
  baseURL: `${WEB_ARTICLES_URL}/internal/web-articles`,
  timeout: 30000,
  headers: { 'X-API-Key': WEB_ARTICLES_API_KEY },
});

const tenantHeaders = (req) => ({ headers: { 'X-Tenant-Id': req.tenantId || '' } });

// RBAC stays here, not in the Python service: this backend is the one with
// the authenticated user/session; the Python service only verifies THIS
// backend's identity (the API key), not the end user's.
function canTriggerScrape(user) {
  if (!user) return false;
  return ['superadmin', 'super_admin', 'admin'].includes(user.role);
}

// Same roles that may trigger a scrape may configure keywords: both change
// what the whole tenant sees in Web Articles, as opposed to merely reading
// it. Reading the configuration is allowed to anyone who can reach the page,
// because the Articles Feed keyword filter needs the list to render at all.
//
// Enforced HERE, on every write, and never inferred from what the frontend
// chose to display — can_manage in the GET response drives the UI only.
function canManageKeywords(user) {
  if (!user) return false;
  return ['superadmin', 'super_admin', 'admin'].includes(user.role);
}

// Every keyword write funnels through this: tenant present, role allowed.
// Returns true when the caller may proceed, and has already answered the
// request when it returns false.
function guardKeywordWrite(req, res) {
  if (!req.tenantId) {
    res.status(403).json({ message: 'Tenant context required' });
    return false;
  }
  if (!canManageKeywords(req.user)) {
    res.status(403).json({ message: 'Not authorized to manage keywords' });
    return false;
  }
  return true;
}

// The Python service answers a rejected keyword with a precise message
// (duplicate, too long, unknown language). Passing it through unchanged is
// what lets the UI show something useful instead of a generic failure.
function forwardKeywordError(err, res, fallback) {
  const status = err.response?.status;
  const detail = err.response?.data?.detail;
  if (status && detail) return res.status(status).json({ message: detail });
  console.error(`[WebArticles] ${fallback}:`, err.message);
  return res.status(status || 502).json({ message: fallback });
}

// ── Degraded reads ────────────────────────────────────────────────────────────
// The Python service is still the read path whenever it is up: it owns the
// filter semantics and the source registry, and keeping one implementation
// authoritative is why the reads were moved there in the first place.
//
// But it being down used to mean the page showed nothing at all, even though
// the articles and keywords are in a database this process is already connected
// to. So when — and only when — the service cannot be reached, the request is
// answered from that stored copy instead, flagged `degraded: true` so the UI
// can say what the user is looking at. An actual error response from the
// service (404, 422) is a real answer and is forwarded unchanged.
const logFallback = (handler, err) =>
  console.warn(`[WebArticles] ${handler}: service unreachable (${err.message}) — serving stored copy`);

// ── GET /api/web-articles/health ──────────────────────────────────────────────
exports.getHealth = async (req, res) => {
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });
  try {
    const { data } = await webArticlesApi.get('/health', tenantHeaders(req));
    res.json({
      status: data.status,
      articles: data.articles,
      can_scrape: canTriggerScrape(req.user),
      scrape_running: !!data.scrape_running,
      degraded: false,
    });
  } catch (err) {
    logFallback('getHealth', err);
    try {
      const articles = await fallback.countArticles(req.tenantId);
      // 200, not 503: the page is usable. What is unavailable is scraping, and
      // can_scrape false says exactly that without blanking the feed.
      res.json({
        status: 'degraded',
        articles,
        can_scrape: false,
        scrape_running: false,
        degraded: true,
        message: 'Web Articles service is unreachable — showing stored articles. Scraping is unavailable.',
      });
    } catch (dbErr) {
      console.error('[WebArticles] getHealth fallback failed:', dbErr.message);
      res.status(503).json({ status: 'error', message: 'Web Articles service is not reachable' });
    }
  }
};

// ── GET /api/web-articles ─────────────────────────────────────────────────────
exports.getArticles = async (req, res) => {
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });
  const { page = 1, limit = 20, search, country, language, state, district, source, keyword } = req.query;

  try {
    const { data } = await webArticlesApi.get('', {
      params: { page, limit, search, country, language, state, district, source, keyword },
      ...tenantHeaders(req),
    });

    res.json({
      articles: data.articles,
      pagination: data.pagination,
      can_scrape: canTriggerScrape(req.user),
      scrape_running: !!data.scrape_running,
      // The feed defaults to the tenant's configured keywords; this says so,
      // so the UI can explain a short result instead of looking broken.
      keyword_filtered: !!data.keyword_filtered,
      degraded: false,
    });
  } catch (err) {
    if (!fallback.isUnreachable(err)) {
      console.error('[WebArticles] getArticles error:', err.message);
      return res.status(err.response?.status || 500).json({ message: 'Failed to fetch web articles' });
    }

    logFallback('getArticles', err);
    try {
      const data = await fallback.listArticles(req.tenantId, {
        page, limit, search, country, language, state, district, source, keyword,
      });
      res.json({
        ...data,
        can_scrape: false,
        scrape_running: false,
        degraded: true,
        message: 'Showing stored articles — the Web Articles service is unreachable.',
      });
    } catch (dbErr) {
      console.error('[WebArticles] getArticles fallback failed:', dbErr.message);
      res.status(503).json({ message: 'Failed to fetch web articles' });
    }
  }
};

// ── GET /api/web-articles/sources ─────────────────────────────────────────────
exports.getSources = async (req, res) => {
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });
  try {
    const { data } = await webArticlesApi.get('/sources', tenantHeaders(req));
    res.json({ ...data, degraded: false });
  } catch (err) {
    if (!fallback.isUnreachable(err)) {
      console.error('[WebArticles] getSources error:', err.message);
      return res.status(err.response?.status || 500).json({ message: 'Failed to fetch web article sources' });
    }

    logFallback('getSources', err);
    try {
      const data = await fallback.listSources(req.tenantId);
      // Narrower than the live answer — only sources this tenant has articles
      // from, because the source registry lives inside the Python service.
      res.json({ ...data, degraded: true });
    } catch (dbErr) {
      console.error('[WebArticles] getSources fallback failed:', dbErr.message);
      res.status(503).json({ message: 'Failed to fetch web article sources' });
    }
  }
};

// ── GET /api/web-articles/:id ──────────────────────────────────────────────────
exports.getArticleById = async (req, res) => {
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });
  try {
    const { data } = await webArticlesApi.get(`/${encodeURIComponent(req.params.id)}`, tenantHeaders(req));
    res.json(data);
  } catch (err) {
    if (err.response?.status === 404) return res.status(404).json({ message: 'Article not found' });

    if (!fallback.isUnreachable(err)) {
      console.error('[WebArticles] getArticleById error:', err.message);
      return res.status(err.response?.status || 500).json({ message: 'Failed to fetch article' });
    }

    logFallback('getArticleById', err);
    try {
      const article = await fallback.getArticle(req.tenantId, req.params.id);
      if (!article) return res.status(404).json({ message: 'Article not found' });
      res.json({ ...article, degraded: true });
    } catch (dbErr) {
      console.error('[WebArticles] getArticleById fallback failed:', dbErr.message);
      res.status(503).json({ message: 'Failed to fetch article' });
    }
  }
};

// ── POST /api/web-articles/scrape ──────────────────────────────────────────────
// Forwards the trigger to the Web Articles service, which owns the scraper
// and its own per-tenant lock (see api/routes/internal.py) — this backend no
// longer spawns the Python process itself, so the service can run anywhere
// (a different host or container), not just alongside this backend on the
// same filesystem. No lock is kept here: a Node-local flag would either be
// too narrow to matter (released as soon as the forward call returns) or,
// if kept for the scrape's full duration, would incorrectly block a
// DIFFERENT tenant's concurrent scrape — the service's lock is per-tenant
// and is the only correct source of truth.
exports.triggerScrape = async (req, res) => {
  if (!canTriggerScrape(req.user)) return res.status(403).json({ message: 'Not authorized' });
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });

  try {
    const { data } = await webArticlesApi.post('/scrape', null, tenantHeaders(req));
    res.status(202).json({ message: data.message || 'Scrape started' });
  } catch (err) {
    const status = err.response?.status;
    if (status === 409) return res.status(409).json({ message: 'A scrape is already running' });
    console.error('[WebArticles] triggerScrape error:', err.message);
    res.status(status || 502).json({ message: 'Failed to start scrape' });
  }
};

// ── Keyword configuration ─────────────────────────────────────────────────────
// Same proxy shape as every handler above — the frontend never reaches the
// Python service, and the tenant is always THIS backend's session tenant, never
// a value the browser supplied. No database name or connection string is ever
// accepted from, or forwarded on behalf of, the client.

// GET /api/web-articles/keywords
// Reading the configuration falls back to the stored copy like the feed does;
// the writes below never do, because the validation and normalisation that make
// a keyword well-formed live in the Python service and must not be duplicated.
exports.getKeywords = async (req, res) => {
  if (!req.tenantId) return res.status(403).json({ message: 'Tenant context required' });
  try {
    const { data } = await webArticlesApi.get('/keywords', tenantHeaders(req));
    res.json({ ...data, can_manage: canManageKeywords(req.user), degraded: false });
  } catch (err) {
    if (!fallback.isUnreachable(err)) {
      console.error('[WebArticles] getKeywords error:', err.message);
      return res.status(err.response?.status || 502).json({ message: 'Failed to fetch keywords' });
    }

    logFallback('getKeywords', err);
    try {
      const data = await fallback.listKeywords(req.tenantId);
      res.json({
        ...data,
        // The list is visible but not editable: every write needs the service.
        can_manage: false,
        degraded: true,
        message: 'Showing stored keywords — the Web Articles service is unreachable, so they cannot be edited.',
      });
    } catch (dbErr) {
      console.error('[WebArticles] getKeywords fallback failed:', dbErr.message);
      res.status(503).json({ message: 'Failed to fetch keywords' });
    }
  }
};

// POST /api/web-articles/keywords   { language, keyword }
exports.addKeyword = async (req, res) => {
  if (!guardKeywordWrite(req, res)) return;
  try {
    const { language, keyword } = req.body || {};
    const { data } = await webArticlesApi.post(
      '/keywords', { language, keyword }, tenantHeaders(req),
    );
    res.status(201).json(data);
  } catch (err) {
    forwardKeywordError(err, res, 'Failed to add keyword');
  }
};

// DELETE /api/web-articles/keywords/:id
exports.removeKeyword = async (req, res) => {
  if (!guardKeywordWrite(req, res)) return;
  try {
    const { data } = await webArticlesApi.delete(
      `/keywords/${encodeURIComponent(req.params.id)}`, tenantHeaders(req),
    );
    res.json(data);
  } catch (err) {
    forwardKeywordError(err, res, 'Failed to remove keyword');
  }
};

// POST /api/web-articles/keywords/languages   { language }
exports.addKeywordLanguage = async (req, res) => {
  if (!guardKeywordWrite(req, res)) return;
  try {
    const { data } = await webArticlesApi.post(
      '/keywords/languages', { language: req.body?.language }, tenantHeaders(req),
    );
    res.status(201).json({ ...data, can_manage: true });
  } catch (err) {
    forwardKeywordError(err, res, 'Failed to add language');
  }
};

// DELETE /api/web-articles/keywords/languages/:language
exports.removeKeywordLanguage = async (req, res) => {
  if (!guardKeywordWrite(req, res)) return;
  try {
    const { data } = await webArticlesApi.delete(
      `/keywords/languages/${encodeURIComponent(req.params.language)}`, tenantHeaders(req),
    );
    res.json(data);
  } catch (err) {
    forwardKeywordError(err, res, 'Failed to remove language');
  }
};

// Exported for the route table's tests and for reuse by any future Web
// Articles admin surface — the rule must not be re-implemented per handler.
exports.canManageKeywords = canManageKeywords;
