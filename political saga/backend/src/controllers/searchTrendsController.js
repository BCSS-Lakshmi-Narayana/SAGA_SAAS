/**
 * searchTrendsController.js
 *
 * HTTP layer for Google Trends.  All fetch logic lives in trendsWorker.js.
 *
 * Flow:
 *   1. Check Redis cache (via cacheService) → return immediately on HIT
 *   2a. Redis available → add job to Bull queue → return { status:'queued', jobId }
 *   2b. No Redis → run fetchTrends() synchronously (dev / no-queue fallback)
 *
 * Frontend polls GET /search-trends/status/:jobId until status === 'completed'.
 */
const cacheService = require('../services/cacheService');
const { getTrendsQueue, makeJobId } = require('../queues/trendsQueue');
const { fetchTrends } = require('../workers/trendsWorker');

const CACHE_PREFIX = 'trends:';
const STALE_PREFIX = 'trends:stale:';

const GEO_MAP = { IN: 'IN', US: 'US', GLOBAL: '', '': '' };
const PROPERTY_MAP = {
  web: '', '': '', images: 'images', news: 'news',
  youtube: 'youtube', froogle: 'froogle', shopping: 'froogle',
};

const parseDate = (value, fallback) => {
  if (!value) return fallback;
  const d = new Date(value);
  return isNaN(d.getTime()) ? fallback : d;
};

const makeCacheKey = (keyword, countryRaw, property, category, startTime, endTime) => {
  const hourBucket = (d) => Math.floor(d.getTime() / (60 * 60 * 1000));
  return `${keyword.toLowerCase()}|${countryRaw}|${property || 'web'}|${category}|${hourBucket(startTime)}|${hourBucket(endTime)}`;
};

// ─── GET /api/search-trends ──────────────────────────────────────────────────

exports.getSearchTrends = async (req, res) => {
  const keyword = String(req.query.q || '').trim();
  if (!keyword) {
    return res.status(400).json({ success: false, message: 'Query parameter "q" is required' });
  }

  const countryRaw  = String(req.query.country  || 'IN').toUpperCase();
  const geo         = GEO_MAP[countryRaw] ?? 'IN';
  const propertyRaw = String(req.query.property || 'web').toLowerCase();
  const property    = PROPERTY_MAP[propertyRaw] ?? '';
  const categoryRaw = parseInt(req.query.category, 10);
  const category    = Number.isFinite(categoryRaw) && categoryRaw >= 0 ? categoryRaw : 0;

  const now          = new Date();
  const defaultStart = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const startTime    = parseDate(req.query.startTime, defaultStart);
  const endTime      = parseDate(req.query.endTime, now);

  const cacheKey = makeCacheKey(keyword, countryRaw, property, category, startTime, endTime);

  // ── 1. Cache hit ────────────────────────────────────────────────────────
  const cached = await cacheService.get(CACHE_PREFIX + cacheKey);
  if (cached) {
    res.set('X-Cache', 'HIT');
    return res.json(cached);
  }

  const jobData = {
    keyword, geo, property, category,
    startTime:   startTime.toISOString(),
    endTime:     endTime.toISOString(),
    cacheKey,
    propertyRaw,
    countryRaw,
  };

  // ── 2a. Queue path (Redis + Bull) ───────────────────────────────────────
  const queue = getTrendsQueue();
  if (queue) {
    const jobId = makeJobId(cacheKey);
    try {
      const existing = await queue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (['waiting', 'active', 'delayed'].includes(state)) {
          return res.json({ status: 'queued', jobId });
        }
      }
      await queue.add(jobData, { jobId });
      return res.json({ status: 'queued', jobId });
    } catch (queueErr) {
      // Queue operation failed (Redis went away mid-request) — fall through to sync
      console.warn('[searchTrends] Queue unavailable, falling back to sync:', queueErr?.message || queueErr);
    }
  }

  // ── 2b. Synchronous fallback (no Redis / queue failed) ───────────────────
  try {
    const result = await fetchTrends(jobData);
    if (result.stale) {
      res.set('X-Cache', 'STALE');
      return res.json(result);
    }
    res.set('X-Cache', 'MISS');
    return res.json(result);
  } catch (err) {
    console.error('[searchTrends] sync fetch failed:', err.message);
    return res.status(429).json({
      success: false,
      rateLimited: true,
      message: err.message,
    });
  }
};

// ─── GET /api/search-trends/status/:jobId ────────────────────────────────────

exports.getJobStatus = async (req, res) => {
  const queue = getTrendsQueue();
  if (!queue) {
    return res.status(503).json({
      status: 'unavailable',
      message: 'Queue not configured — REDIS_URL is not set',
    });
  }

  const { jobId } = req.params;
  let job;
  try {
    job = await queue.getJob(jobId);
  } catch (err) {
    return res.status(500).json({ status: 'error', message: err.message });
  }

  if (!job) {
    return res.status(404).json({ status: 'not_found' });
  }

  const state = await job.getState();

  if (state === 'completed') {
    const data = job.returnvalue;
    // Stale results from the worker have stale:true but success:true; pass through.
    if (data?.stale) {
      res.set('X-Cache', 'STALE');
    }
    return res.json({ status: 'completed', data });
  }

  if (state === 'failed') {
    // Serve stale cache if available so the user still gets something.
    const stale = await cacheService.get(STALE_PREFIX + job.data?.cacheKey);
    if (stale) {
      res.set('X-Cache', 'STALE');
      return res.json({ status: 'completed', data: { ...stale, stale: true, staleReason: 'job_failed' } });
    }
    return res.json({
      status: 'failed',
      error: job.failedReason || 'Google Trends fetch failed. Please try again in ~30 seconds.',
    });
  }

  // waiting / active / delayed / paused
  const progress = typeof job.progress === 'function' ? job.progress() : (job._progress || 0);
  return res.json({ status: 'processing', progress });
};
