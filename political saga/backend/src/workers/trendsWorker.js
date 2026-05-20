/**
 * trendsWorker.js
 *
 * Contains the full Google Trends fetch pipeline and registers it as a
 * Bull queue processor.  One concurrent worker per process ensures we
 * never fire parallel requests at Google's unofficial API.
 *
 * Also exports `fetchTrends(jobData)` so the controller can call it
 * directly when Redis/Bull is not configured (dev / no-queue fallback).
 */
const googleTrends = require('google-trends-api');
const cacheService = require('../services/cacheService');
const { getTrendsQueue } = require('../queues/trendsQueue');

const CACHE_PREFIX = 'trends:';
const STALE_PREFIX = 'trends:stale:';
const FRESH_TTL = 15 * 60;      // 15 minutes
const STALE_TTL = 12 * 60 * 60; // 12 hours

const PROPERTY_MAP = {
  web: '',
  '': '',
  images: 'images',
  news: 'news',
  youtube: 'youtube',
  froogle: 'froogle',
  shopping: 'froogle',
};

// ─── helpers ────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const safeParse = (raw) => {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  const str = String(raw).trim();
  if (!str || str.startsWith('<')) return null;
  try { return JSON.parse(str); } catch { return null; }
};

const callTrends = async (fn, args) => {
  try {
    const raw = await fn(args);
    const parsed = safeParse(raw);
    if (parsed) return { data: parsed, rateLimited: false };
    return { data: null, rateLimited: true };
  } catch (err) {
    const msg = String(err?.message || err || '');
    const rateLimited =
      msg.includes('Unexpected token') ||
      msg.includes('429') ||
      msg.toLowerCase().includes('too many');
    return { data: null, rateLimited, error: msg };
  }
};

const callTrendsWithRetry = async (fn, args, retries = 1) => {
  let last = await callTrends(fn, args);
  for (let i = 0; i < retries && last.rateLimited; i++) {
    await sleep(3000 + i * 2000);
    last = await callTrends(fn, args);
  }
  return last;
};

const computeTrendingScore = (timeline) => {
  if (!Array.isArray(timeline) || timeline.length === 0) return 0;
  const values = timeline.map((p) => p.value).filter((v) => Number.isFinite(v));
  if (values.length === 0) return 0;
  const window = Math.max(3, Math.floor(values.length * 0.2));
  const avg = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const recent  = avg(values.slice(-window));
  const earlier = avg(values.slice(0, window)) || 1;
  const peak     = Math.max(...values);
  const momentum = ((recent - earlier) / earlier) * 100;
  return Math.round(
    Math.min(100, Math.max(0, recent * 0.6 + (momentum > 0 ? momentum * 0.3 : 0) + peak * 0.1))
  );
};

const computeMomentum = (timeline) => {
  if (!Array.isArray(timeline) || timeline.length < 4) return { changePct: 0, direction: 'flat' };
  const values = timeline.map((p) => p.value).filter((v) => Number.isFinite(v));
  if (values.length < 4) return { changePct: 0, direction: 'flat' };
  const half = Math.floor(values.length / 2);
  const avg = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const recent  = avg(values.slice(half));
  const earlier = avg(values.slice(0, half)) || 1;
  const changePct = Math.round(((recent - earlier) / earlier) * 100);
  return { changePct, direction: changePct > 2 ? 'up' : changePct < -2 ? 'down' : 'flat' };
};

const formatRisingChange = (item) => {
  const raw = item.value;
  const formatted = item.formattedValue;
  if (typeof formatted === 'string' && /breakout/i.test(formatted))
    return { breakout: true, changePct: null, label: 'Breakout' };
  if (typeof raw === 'number' && raw >= 5000)
    return { breakout: true, changePct: null, label: 'Breakout' };
  if (typeof formatted === 'string' && formatted.includes('%')) {
    const pct = parseInt(formatted.replace(/[^0-9-]/g, ''), 10);
    return { breakout: false, changePct: Number.isFinite(pct) ? pct : null, label: formatted };
  }
  return {
    breakout: false,
    changePct: typeof raw === 'number' ? raw : null,
    label: formatted || (typeof raw === 'number' ? `+${raw}%` : '—'),
  };
};

// ─── core fetch pipeline ─────────────────────────────────────────────────────

/**
 * Performs all Google Trends calls for one job.
 *
 * Returns a payload object on success (fresh or stale).
 * Throws an Error when truly rate-limited with no stale fallback —
 * Bull will catch the throw and mark the job failed (triggering a retry).
 */
async function fetchTrends(jobData) {
  const {
    keyword, geo, property, category,
    startTime: startRaw, endTime: endRaw,
    cacheKey, propertyRaw, countryRaw,
  } = jobData;

  const startTime = new Date(startRaw);
  const endTime   = new Date(endRaw);
  const regionResolution = geo ? 'REGION' : 'COUNTRY';
  const appliedFallbacks = [];

  const buildOptions = (cat, prop) => {
    const opts = { keyword, geo, startTime, endTime };
    if (prop) opts.property = prop;
    if (cat)  opts.category = cat;
    return opts;
  };

  let activeCategory = category;
  let activeProperty = property;
  let baseOptions    = buildOptions(activeCategory, activeProperty);

  // ── primary call (1 retry) ──────────────────────────────────────────────
  let interestRes = await callTrendsWithRetry(googleTrends.interestOverTime, baseOptions, 1);

  const hasInterestData = (r) => {
    if (r.rateLimited || !r.data) return false;
    const tl = r.data?.default?.timelineData || [];
    return tl.length > 0 && tl.reduce((s, p) => s + (Array.isArray(p.value) ? p.value[0] : 0), 0) > 0;
  };

  // Auto-relax filters once if data is empty (not rate-limited)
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

  // ── rate-limit gate: skip secondary calls, serve stale or throw ─────────
  if (interestRes.rateLimited) {
    const stale = await cacheService.get(STALE_PREFIX + cacheKey);
    if (stale) return { ...stale, stale: true, staleReason: 'rate_limited' };
    throw new Error(
      'Google Trends rate-limited this request. Wait ~30 seconds and try again, or pick a narrower keyword / range.'
    );
  }

  // ── secondary calls (no retries — one strike and skip) ──────────────────
  await sleep(1200);
  const regionRes = await callTrendsWithRetry(
    googleTrends.interestByRegion,
    { ...baseOptions, resolution: regionResolution },
    0
  );
  await sleep(1200);
  const relatedQueriesRes = await callTrendsWithRetry(googleTrends.relatedQueries, baseOptions, 0);

  const queriesHaveData =
    !relatedQueriesRes.rateLimited &&
    ((relatedQueriesRes.data?.default?.rankedList?.[0]?.rankedKeyword || []).length > 0 ||
     (relatedQueriesRes.data?.default?.rankedList?.[1]?.rankedKeyword || []).length > 0);

  let relatedTopicsRes = { data: null, rateLimited: false };
  if (!queriesHaveData) {
    await sleep(1200);
    relatedTopicsRes = await callTrendsWithRetry(googleTrends.relatedTopics, baseOptions, 0);
  }

  // ── build payload ────────────────────────────────────────────────────────
  const timelineRaw = interestRes.data?.default?.timelineData || [];
  const interestOverTime = timelineRaw.map((point) => ({
    time:  point.formattedAxisTime || point.formattedTime || '',
    date:  point.time ? new Date(Number(point.time) * 1000).toISOString() : null,
    value: Array.isArray(point.value) ? point.value[0] : 0,
  }));

  const mapTopQuery = (item, idx) => ({
    rank: idx + 1, query: item.query, value: item.value,
    link: item.link ? `https://trends.google.com${item.link}` : null,
  });
  const mapRisingQuery = (item, idx) => ({
    rank: idx + 1, query: item.query, value: item.value,
    link: item.link ? `https://trends.google.com${item.link}` : null,
    ...formatRisingChange(item),
  });
  const mapTopTopic = (item, idx) => ({
    rank: idx + 1,
    query: item.topic?.title || item.topic?.mid || '(topic)',
    topicType: item.topic?.type || null,
    value: item.value,
    link: item.link ? `https://trends.google.com${item.link}` : null,
  });
  const mapRisingTopic = (item, idx) => ({
    rank: idx + 1,
    query: item.topic?.title || item.topic?.mid || '(topic)',
    topicType: item.topic?.type || null,
    value: item.value,
    link: item.link ? `https://trends.google.com${item.link}` : null,
    ...formatRisingChange(item),
  });

  const topBlock         = relatedQueriesRes.data?.default?.rankedList?.[0]?.rankedKeyword || [];
  const risingBlock      = relatedQueriesRes.data?.default?.rankedList?.[1]?.rankedKeyword || [];
  const topicsTopBlock   = relatedTopicsRes.data?.default?.rankedList?.[0]?.rankedKeyword || [];
  const topicsRisingBlock= relatedTopicsRes.data?.default?.rankedList?.[1]?.rankedKeyword || [];

  const queries = {
    top:    topBlock.slice(0, 25).map(mapTopQuery),
    rising: risingBlock.slice(0, 25).map(mapRisingQuery),
  };
  const topics = {
    top:    topicsTopBlock.slice(0, 25).map(mapTopTopic),
    rising: topicsRisingBlock.slice(0, 25).map(mapRisingTopic),
  };

  const relatedQueries = {
    top:    queries.top.length    ? queries.top    : topics.top,
    rising: queries.rising.length ? queries.rising : topics.rising,
    source:
      queries.top.length || queries.rising.length ? 'queries' :
      topics.top.length  || topics.rising.length  ? 'topics'  : 'none',
  };

  const regionRows = regionRes.data?.default?.geoMapData || [];
  const topRegions = regionRows
    .filter((row) => Array.isArray(row.value) && row.value[0] > 0)
    .map((row) => ({
      geoCode: row.geoCode, geoName: row.geoName,
      value: row.value[0],
      formatted: Array.isArray(row.formattedValue) ? row.formattedValue[0] : row.formattedValue,
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 25);

  const trendingScore = computeTrendingScore(interestOverTime);
  const momentum      = computeMomentum(interestOverTime);
  const peak = interestOverTime.reduce(
    (acc, p) => (p.value > acc.value ? p : acc),
    { value: -1, time: '', date: null }
  );

  const effectivePropertyKey =
    Object.entries(PROPERTY_MAP).find(([, v]) => v === activeProperty)?.[0] || 'web';

  const payload = {
    success: true,
    query: keyword,
    country: countryRaw,
    geo: geo || 'GLOBAL',
    property: propertyRaw,
    category,
    effective: { property: effectivePropertyKey, category: activeCategory },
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
      dataPoints:          interestOverTime.length,
      topRegionsCount:     topRegions.length,
      topQueriesCount:     queries.top.length,
      risingQueriesCount:  queries.rising.length,
      topTopicsCount:      topics.top.length,
      risingTopicsCount:   topics.rising.length,
    },
    partial: {
      interestOverTime: interestRes.rateLimited,
      relatedQueries:   relatedQueriesRes.rateLimited && relatedTopicsRes.rateLimited,
      topRegions:       regionRes.rateLimited,
    },
    lastUpdated: new Date().toISOString(),
  };

  // Store fresh result in both cache tiers
  await cacheService.set(CACHE_PREFIX + cacheKey, payload, FRESH_TTL);
  await cacheService.set(STALE_PREFIX + cacheKey, payload, STALE_TTL);

  return payload;
}

// ─── worker registration ─────────────────────────────────────────────────────

function registerWorker() {
  const queue = getTrendsQueue();
  if (!queue) {
    console.log('[TrendsWorker] REDIS_URL not set — queue worker disabled, using synchronous fallback');
    return;
  }

  // Concurrency = 1: never fire two Google Trends sessions in parallel
  queue.process(1, async (job) => {
    console.log(`[TrendsWorker] Job ${job.id} started — keyword: "${job.data.keyword}"`);
    await job.progress(5);
    const result = await fetchTrends(job.data);
    await job.progress(100);
    return result;
  });

  queue.on('completed', (job) => {
    console.log(`[TrendsWorker] Job ${job.id} completed — keyword: "${job.data.keyword}"`);
  });
  queue.on('failed', (job, err) => {
    console.error(`[TrendsWorker] Job ${job.id} failed — ${err.message}`);
  });

  console.log('[TrendsWorker] Worker registered (concurrency: 1)');
}

module.exports = { fetchTrends, registerWorker };
