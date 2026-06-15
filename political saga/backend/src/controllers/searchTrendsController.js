/**
 * searchTrendsController.js
 *
 * HTTP layer for Google Trends (via RapidAPI).
 *
 * Flow:
 *   1. Check Redis cache → return immediately on HIT
 *   2a. Redis/Bull available → enqueue job → return { status:'queued', jobId }
 *   2b. No Redis → run fetchTrends() synchronously
 *
 * Frontend polls GET /search-trends/status/:jobId until status === 'completed'.
 */
const cacheService = require('../services/cacheService');
const { getTrendsQueue, makeJobId } = require('../queues/trendsQueue');
const { fetchTrends } = require('../workers/trendsWorker');

const CACHE_PREFIX = 'trends:';
const STALE_PREFIX = 'trends:stale:';

// Map frontend range (days) → hours supported by RapidAPI (max 168)
const daysToHours = (days) => Math.min(Math.max(parseInt(days, 10) || 7, 1) * 24, 168);

// ─── GET /api/search-trends ──────────────────────────────────────────────────

exports.getSearchTrends = async (req, res) => {
  const keyword = String(req.query.q || '').trim();
  const geo     = String(req.query.country || 'IN').toUpperCase();
  const hours   = daysToHours(req.query.range || req.query.days || 7);

  const cacheKey = `${keyword.toLowerCase()}|${geo}|${hours}`;

  // ── 1. Cache hit ────────────────────────────────────────────────────────
  const cached = await cacheService.get(CACHE_PREFIX + cacheKey);
  if (cached) {
    res.set('X-Cache', 'HIT');
    return res.json(cached);
  }

  const jobData = { keyword, geo, hours, cacheKey };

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
      console.warn('[searchTrends] Queue error, falling back to sync:', queueErr?.message || queueErr);
    }
  }

  const job = (async () => {
  try {
    const buildOptions = (cat, prop) => {
    const opts = { keyword, geo, startTime, endTime };
    if (prop) opts.property = prop;
    if (cat) opts.category = cat;
    return opts;
  };

  const regionResolution = geo ? 'REGION' : 'COUNTRY';
  const appliedFallbacks = [];

  // First attempt: with whatever filters the user picked.
  let activeCategory = category;
  let activeProperty = property;
  let baseOptions = buildOptions(activeCategory, activeProperty);

    // 1 retry on the primary call — additional retries multiply rate-limit risk.
    let interestRes = await callTrendsWithRetry(googleTrends.interestOverTime, baseOptions, 1);

    const hasInterestData = (res) => {
      if (res.rateLimited || !res.data) return false;
      const tl = res.data?.default?.timelineData || [];
      if (tl.length === 0) return false;
      const total = tl.reduce((s, p) => s + (Array.isArray(p.value) ? p.value[0] : 0), 0);
      return total > 0;
    };

    // Auto-relax ONCE — prefer dropping category first (most common cause of empty
    // results), otherwise drop property. Cascading both burns through Google's
    // rate limit fast, so we stop after one relaxation.
    if (!hasInterestData(interestRes) && !interestRes.rateLimited) {
      if (activeCategory) {
        appliedFallbacks.push(`category (${activeCategory}) → all categories`);
        activeCategory = 0;
      } else if (activeProperty) {
        appliedFallbacks.push(`${propertyRaw} → web search`);
        activeProperty = '';
      }
      if (appliedFallbacks.length > 0) {
        baseOptions = buildOptions(activeCategory, activeProperty);
        await sleep(800);
        interestRes = await callTrendsWithRetry(googleTrends.interestOverTime, baseOptions, 0);
      }
    }

    await sleep(700);
    const regionRes = await callTrendsWithRetry(
      googleTrends.interestByRegion,
      { ...baseOptions, resolution: regionResolution },
      1
    );
    await sleep(700);
    const relatedQueriesRes = await callTrendsWithRetry(googleTrends.relatedQueries, baseOptions, 0);

    const queriesHaveData =
      !relatedQueriesRes.rateLimited &&
      ((relatedQueriesRes.data?.default?.rankedList?.[0]?.rankedKeyword || []).length > 0 ||
        (relatedQueriesRes.data?.default?.rankedList?.[1]?.rankedKeyword || []).length > 0);

    // Only fetch related topics if queries returned nothing — saves one Google
    // call per request. The Topics tab in the UI falls back gracefully when empty.
    let relatedTopicsRes = { data: null, rateLimited: false };
    if (!queriesHaveData) {
      await sleep(700);
      relatedTopicsRes = await callTrendsWithRetry(googleTrends.relatedTopics, baseOptions, 0);
    }

    if (interestRes.rateLimited) {
      const stale = cacheGetStale(cacheKey) || cacheGetAnyStaleForKeyword(keyword);
      if (stale) {
        res.set('X-Cache', 'STALE');
        return res.json({ ...stale, stale: true, staleReason: 'rate_limited' });
      }
      return res.status(429).json({
        success: false,
        rateLimited: true,
        message:
          'Google Trends rate-limited this request. Wait ~30 seconds and try again, or pick a narrower keyword / range.'
      });
    }

    const timelineRaw = interestRes.data?.default?.timelineData || [];
    const interestOverTime = timelineRaw.map((point) => ({
      time: point.formattedAxisTime || point.formattedTime || '',
      date: point.time ? new Date(Number(point.time) * 1000).toISOString() : null,
      value: Array.isArray(point.value) ? point.value[0] : 0
    }));

    const topBlock = relatedQueriesRes.data?.default?.rankedList?.[0]?.rankedKeyword || [];
    const risingBlock = relatedQueriesRes.data?.default?.rankedList?.[1]?.rankedKeyword || [];
    const topicsTopBlock = relatedTopicsRes.data?.default?.rankedList?.[0]?.rankedKeyword || [];
    const topicsRisingBlock = relatedTopicsRes.data?.default?.rankedList?.[1]?.rankedKeyword || [];

    const mapTopQuery = (item, idx) => ({
      rank: idx + 1,
      query: item.query,
      value: item.value,
      link: item.link ? `https://trends.google.com${item.link}` : null
    });
    const mapRisingQuery = (item, idx) => {
      const change = formatRisingChange(item);
      return {
        rank: idx + 1,
        query: item.query,
        value: item.value,
        link: item.link ? `https://trends.google.com${item.link}` : null,
        ...change
      };
    };
    const mapTopTopic = (item, idx) => ({
      rank: idx + 1,
      query: item.topic?.title || item.topic?.mid || '(topic)',
      topicType: item.topic?.type || null,
      value: item.value,
      link: item.link ? `https://trends.google.com${item.link}` : null
    });
    const mapRisingTopic = (item, idx) => {
      const change = formatRisingChange(item);
      return {
        rank: idx + 1,
        query: item.topic?.title || item.topic?.mid || '(topic)',
        topicType: item.topic?.type || null,
        value: item.value,
        link: item.link ? `https://trends.google.com${item.link}` : null,
        ...change
      };
    };

    const queries = {
      top: topBlock.slice(0, 25).map(mapTopQuery),
      rising: risingBlock.slice(0, 25).map(mapRisingQuery)
    };
    const topics = {
      top: topicsTopBlock.slice(0, 25).map(mapTopTopic),
      rising: topicsRisingBlock.slice(0, 25).map(mapRisingTopic)
    };

    // Back-compat shape used by older parts of the UI.
    const relatedQueries = {
      top: queries.top.length ? queries.top : topics.top,
      rising: queries.rising.length ? queries.rising : topics.rising,
      source:
        queries.top.length || queries.rising.length
          ? 'queries'
          : topics.top.length || topics.rising.length
          ? 'topics'
          : 'none'
    };

    const regionRows = regionRes.data?.default?.geoMapData || [];
    const topRegions = regionRows
      .filter((row) => Array.isArray(row.value) && row.value[0] > 0)
      .map((row) => ({
        geoCode: row.geoCode,
        geoName: row.geoName,
        value: row.value[0],
        formatted: Array.isArray(row.formattedValue) ? row.formattedValue[0] : row.formattedValue
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 25);

    const trendingScore = computeTrendingScore(interestOverTime);
    const momentum = computeMomentum(interestOverTime);
    const peak = interestOverTime.reduce(
      (acc, p) => (p.value > acc.value ? p : acc),
      { value: -1, time: '', date: null }
    );

    const partial = {
      interestOverTime: interestRes.rateLimited,
      relatedQueries: relatedQueriesRes.rateLimited && relatedTopicsRes.rateLimited,
      topRegions: regionRes.rateLimited
    };

    const effectivePropertyKey =
      Object.entries(PROPERTY_MAP).find(([, v]) => v === activeProperty)?.[0] || 'web';

    const payload = {
      success: true,
      query: keyword,
      country: countryRaw,
      geo: geo || 'GLOBAL',
      property: propertyRaw,
      category,
      effective: {
        property: effectivePropertyKey,
        category: activeCategory
      },
      fallbacks: appliedFallbacks,
      range: { startTime: startTime.toISOString(), endTime: endTime.toISOString() },
      interestOverTime,
      queries,
      topics,
      relatedQueries,
      topRegions,
      summary: {
        trendingScore,
        momentum,
        averageInterest: interestOverTime.length
          ? Math.round(interestOverTime.reduce((s, p) => s + p.value, 0) / interestOverTime.length)
          : 0,
        peakInterest: peak.value > 0 ? peak : null,
        dataPoints: interestOverTime.length,
        topRegionsCount: topRegions.length,
        topQueriesCount: queries.top.length,
        risingQueriesCount: queries.rising.length,
        topTopicsCount: topics.top.length,
        risingTopicsCount: topics.rising.length
      },
      partial,
      lastUpdated: new Date().toISOString()
    };

    cacheSet(cacheKey, payload);
    res.set('X-Cache', 'MISS');
    return res.json(payload);
    } catch (err) {
      console.error('[searchTrends] failed:', err.message);
      return res.status(502).json({
        success: false,
        message: 'Failed to fetch Google Trends data',
        error: err.message
      });
    }
  })();

  inflight.set(cacheKey, job);
  try {
    const result = await job;
    inflight.delete(cacheKey);
    return result;
  } catch (err) {
    inflight.delete(cacheKey);
    throw err;
  }
};

// ─── GET /api/search-trends/status/:jobId ────────────────────────────────────

exports.getJobStatus = async (req, res) => {
  const queue = getTrendsQueue();
  if (!queue) {
    return res.status(503).json({
      status: 'unavailable',
      message: 'Queue not configured',
    });
  }

  const { jobId } = req.params;
  let job;
  try {
    job = await queue.getJob(jobId);
  } catch (err) {
    return res.status(500).json({ status: 'error', message: err.message });
  }

  if (!job) return res.status(404).json({ status: 'not_found' });

  const state = await job.getState();

  if (state === 'completed') {
    const data = job.returnvalue;
    if (data?.stale) res.set('X-Cache', 'STALE');
    return res.json({ status: 'completed', data });
  }

  if (state === 'failed') {
    const stale = await cacheService.get(STALE_PREFIX + job.data?.cacheKey);
    if (stale) {
      res.set('X-Cache', 'STALE');
      return res.json({ status: 'completed', data: { ...stale, stale: true } });
    }
    return res.json({
      status: 'failed',
      error: job.failedReason || 'Trends fetch failed. Please try again.',
    });
  }

  const progress = typeof job.progress === 'function' ? job.progress() : (job._progress || 0);
  return res.json({ status: 'processing', progress });
};
