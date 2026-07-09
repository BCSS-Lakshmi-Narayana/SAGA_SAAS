const deduplicator = require('../deduplicator');
const rapidApiXService = require('../services/rapidApiXService');
const rapidApiInstagramService = require('../services/rapidApiInstagramService');
const rapidApiFacebookService = require('../services/rapidApiFacebookService');
const youtubeService = require('../services/youtube.service');
const { isModuleEnabled } = require('../tenants/pipelines');
const { v4: uuidv4 } = require('uuid');

function isPunjabTenant(tenantName) {
  return String(tenantName || '').trim().toLowerCase() === 'punjab_saga';
}

function toDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function shouldIncludeEventForTenant(tenantName, event) {
  const status = String(event?.status || '').toLowerCase();
  if (isPunjabTenant(tenantName)) {
    if (status === 'archived') return false;
    const now = Date.now();
    const start = toDate(event?.start_date)?.getTime();
    const end = toDate(event?.end_date)?.getTime();
    if (!start || !end) return false;
    return now >= start && now <= end;
  }
  return ['active', 'planned'].includes(status);
}

function normalizeKeywords(event) {
  const raw = Array.isArray(event?.keywords) ? event.keywords : [];
  const list = raw
    .map((k) => (typeof k === 'string' ? k : k?.keyword))
    .map((k) => String(k || '').trim())
    .filter(Boolean);
  return Array.from(new Set(list));
}

function buildQuery(keywords) {
  return keywords.map((k) => `"${k}"`).join(' OR ');
}

function extractText(rawItem, platform) {
  if (!rawItem) return '';
  if (platform === 'x') return String(rawItem.text || rawItem.full_text || '');
  if (platform === 'instagram') return String(rawItem.caption || rawItem.text || '');
  if (platform === 'facebook') return String(rawItem.text || rawItem.message || '');
  if (platform === 'youtube') return String(rawItem.title || '') + ' ' + String(rawItem.description || '');
  return '';
}

function matchesKeywords(rawItem, platform, keywords) {
  const text = extractText(rawItem, platform).toLowerCase();
  if (!text || keywords.length === 0) return true;
  return keywords.some((k) => text.includes(String(k).toLowerCase()));
}

async function fetchByPlatform(platform, query) {
  if (platform === 'x') return await rapidApiXService.searchTweets(query);
  if (platform === 'instagram') return await rapidApiInstagramService.searchPosts(query, 50);
  if (platform === 'facebook') return await rapidApiFacebookService.searchPosts(query, 50);
  if (platform === 'youtube') return await youtubeService.searchVideos(query);
  return [];
}

function normalizeEventItem(raw, platform, eventId) {
  const contentId = String(raw?.id || raw?.videoId || raw?.post_id || '').trim();
  if (!contentId) return null;

  const text = String(raw?.text || raw?.full_text || raw?.caption || raw?.message || raw?.title || '').trim();
  const contentUrl = String(raw?.url || raw?.content_url || raw?.post_url || (platform === 'x' ? `https://x.com/i/web/status/${contentId}` : '')).trim();
  const author = String(raw?.author || raw?.author_name || raw?.channelTitle || 'unknown').trim() || 'unknown';
  const authorHandle = String(raw?.author_handle || raw?.author_id || raw?.channelId || author).replace(/^@/, '').trim() || 'unknown';

  const createdAtRaw = raw?.created_at || raw?.publishedAt || raw?.published_at || raw?.timestamp || raw?.time;
  const publishedAt = createdAtRaw ? new Date(createdAtRaw) : new Date();

  return {
    id: uuidv4(),
    platform,
    content_type: platform === 'x' ? 'tweet' : (platform === 'youtube' ? 'video' : 'post'),
    content_id: contentId,
    content_url: contentUrl || `https://${platform}.com`,
    text,
    author,
    author_handle: authorHandle,
    published_at: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
    event_ids: eventId ? [eventId] : [],
    media: Array.isArray(raw?.media) ? raw.media : [],
    raw_data: raw,
    created_at: new Date()
  };
}

async function persistBluraEventItems(tenantManager, plan, rawItems) {
  const tenant = tenantManager.getTenant(plan.tenantName);
  if (!tenant?.connection?.db) return 0;

  const col = tenant.connection.db.collection('contents');
  let upserts = 0;

  for (const raw of rawItems || []) {
    const doc = normalizeEventItem(raw, plan.platform, plan.event?.id || null);
    if (!doc) continue;

    await col.updateOne(
      { platform: doc.platform, content_id: doc.content_id },
      {
        $setOnInsert: {
          id: doc.id,
          created_at: doc.created_at,
          content_type: doc.content_type
        },
        $set: {
          content_url: doc.content_url,
          text: doc.text,
          author: doc.author,
          author_handle: doc.author_handle,
          published_at: doc.published_at,
          raw_data: doc.raw_data,
          media: doc.media
        },
        $addToSet: {
          event_ids: { $each: doc.event_ids }
        }
      },
      { upsert: true }
    );
    upserts += 1;
  }

  return upserts;
}

function buildPlans(tenants) {
  const plans = [];

  for (const tenant of tenants) {
    if (!isModuleEnabled(tenant.name, 'event')) continue;

    const settings = tenant.settings || {};
    const eventEnabled = settings?.api_config?.events?.enabled !== false;
    if (!eventEnabled) continue;

    const events = (tenant.events || []).filter((e) => shouldIncludeEventForTenant(tenant.name, e));
    for (const event of events) {
      const keywords = normalizeKeywords(event);
      if (keywords.length === 0) continue;

      const platforms = Array.isArray(event.platforms) && event.platforms.length > 0
        ? event.platforms.map((p) => String(p).toLowerCase())
        : (isPunjabTenant(tenant.name)
          ? ['youtube', 'x', 'facebook']
          : ['x', 'instagram', 'facebook', 'youtube']);

      const defaultEventInterval = Math.max(3, Math.floor(Number(settings?.monitoring_interval_minutes || 60) / 2));

      for (const platform of platforms) {
        const intervalMinutes = Number(event.polling_interval_minutes || settings?.api_config?.events?.[platform] || defaultEventInterval);
        plans.push({
          tenantName: tenant.name,
          moduleName: 'event',
          platform,
          target: `${event.id}:${platform}`,
          category: '',
          intervalMinutes,
          event,
          keywords
        });
      }
    }
  }

  return plans;
}

async function runCycle(tenantManager) {
  const tenants = tenantManager.getAllTenants();
  const plans = buildPlans(tenants);
  const duePlans = deduplicator.dueEntries(plans);

  let scanned = 0;
  let distributed = 0;

  for (const plan of duePlans) {
    try {
      const query = buildQuery(plan.keywords);
      if (!query) continue;
      const rawItems = await fetchByPlatform(plan.platform, query);
      scanned += 1;

      const matched = (rawItems || []).filter((item) => matchesKeywords(item, plan.platform, plan.keywords));
      const tempItems = matched.map((raw) => ({
        module: 'event',
        platform: plan.platform,
        event_id: plan.event?.id || null,
        event_name: plan.event?.name || null,
        event_keywords: plan.keywords,
        raw_data: raw
      }));

      if (plan.tenantName === 'blura_saga') {
        const upserts = await persistBluraEventItems(tenantManager, plan, matched);
        if (upserts > 0) {
          console.log(`[EventFetcher] blura_saga live upserts=${upserts} platform=${plan.platform} event=${plan.event?.id || 'na'}`);
        }
      } else if (tempItems.length > 0) {
        await tenantManager.writeTempContent(plan.tenantName, tempItems);
        distributed += tempItems.length;
      }

      deduplicator.markFetched(plan);
    } catch (err) {
      console.error(`[EventFetcher] ${plan.tenantName}/${plan.platform}/${plan.event?.name || plan.event?.id} failed: ${err.message}`);
    }
  }

  console.log(`[EventFetcher] scanned=${scanned}, distributed=${distributed}`);
  return { scanned, distributed };
}

async function runPlatformCycle(platform, tenantManager) {
  const tenants = tenantManager.getAllTenants();
  const allPlans = buildPlans(tenants);
  const platformPlans = allPlans.filter((p) => p.platform === platform);
  const duePlans = deduplicator.dueEntries(platformPlans);

  let scanned = 0;
  let distributed = 0;

  for (const plan of duePlans) {
    try {
      const query = buildQuery(plan.keywords);
      if (!query) continue;
      const rawItems = await fetchByPlatform(plan.platform, query);
      scanned += 1;

      const matched = (rawItems || []).filter((item) => matchesKeywords(item, plan.platform, plan.keywords));
      const tempItems = matched.map((raw) => ({
        module: 'event',
        platform: plan.platform,
        event_id: plan.event?.id || null,
        event_name: plan.event?.name || null,
        event_keywords: plan.keywords,
        raw_data: raw
      }));

      if (plan.tenantName === 'blura_saga') {
        const upserts = await persistBluraEventItems(tenantManager, plan, matched);
        if (upserts > 0) {
          console.log(`[EventFetcher] blura_saga live upserts=${upserts} platform=${plan.platform} event=${plan.event?.id || 'na'}`);
        }
      } else if (tempItems.length > 0) {
        await tenantManager.writeTempContent(plan.tenantName, tempItems);
        distributed += tempItems.length;
      }

      deduplicator.markFetched(plan);
    } catch (err) {
      console.error(`[EventFetcher] ${plan.tenantName}/${plan.platform}/${plan.event?.name || plan.event?.id} failed: ${err.message}`);
    }
  }

  console.log(`[EventFetcher:${platform}] scanned=${scanned}, distributed=${distributed}`);
  return { scanned, distributed };
}

const PLATFORMS = ['x', 'instagram', 'facebook', 'youtube'];

module.exports = {
  runCycle,
  runPlatformCycle,
  PLATFORMS
};
