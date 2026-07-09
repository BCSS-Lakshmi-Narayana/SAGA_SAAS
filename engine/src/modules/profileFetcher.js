const deduplicator = require('../deduplicator');
const rapidApiXService = require('../services/rapidApiXService');
const rapidApiInstagramService = require('../services/rapidApiInstagramService');
const rapidApiFacebookService = require('../services/rapidApiFacebookService');
const youtubeService = require('../services/youtube.service');
const { isModuleEnabled } = require('../tenants/pipelines');

const PLATFORMS = ['x', 'instagram', 'facebook', 'youtube'];
const CATEGORIES = ['political', 'communal', 'trouble_makers', 'defamation', 'narcotics', 'history_sheeters', 'others'];
const PROFILE_MAX_AGE_HOURS = Number(process.env.ENGINE_PROFILE_MAX_AGE_HOURS || 24);
const PROFILE_MAX_ITEMS_PER_TARGET = Math.max(1, Number(process.env.ENGINE_PROFILE_MAX_ITEMS_PER_TARGET || 10));

function normalizeItems(platform, payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];

  if (platform === 'instagram') {
    const candidates = [
      payload?.result?.edges,
      payload?.edges,
      payload?.items,
      payload?.data?.items,
      payload?.data?.edges,
      payload?.result?.items,
      payload?.result?.data,
      payload?.data,
      payload?.results
    ];

    for (const c of candidates) {
      if (Array.isArray(c)) return c;
    }
  }

  if (platform === 'x' && Array.isArray(payload?.tweets)) return payload.tweets;
  if (platform === 'facebook' && Array.isArray(payload?.data)) return payload.data;
  if (platform === 'youtube' && Array.isArray(payload?.items)) return payload.items;

  return [];
}

function extractPublishedAt(platform, raw) {
  if (!raw || typeof raw !== 'object') return null;

  if (platform === 'instagram') {
    const node = raw.node && typeof raw.node === 'object' ? raw.node : raw;
    const ts = node.taken_at || node.created_at || node.timestamp;
    if (typeof ts === 'number') return new Date(ts * 1000);
    if (ts) return new Date(ts);
    return null;
  }

  const ts = raw.created_at || raw.timestamp || raw.time || raw.publishedAt || raw.published_at;
  if (!ts) return null;
  return new Date(ts);
}

function filterRecentProfileItems(platform, rawItems) {
  if (!Array.isArray(rawItems)) return [];
  if (!Number.isFinite(PROFILE_MAX_AGE_HOURS) || PROFILE_MAX_AGE_HOURS <= 0) return rawItems;

  const cutoff = Date.now() - (PROFILE_MAX_AGE_HOURS * 60 * 60 * 1000);
  return rawItems.filter((raw) => {
    const publishedAt = extractPublishedAt(platform, raw);
    if (!publishedAt || Number.isNaN(publishedAt.getTime())) return true;
    return publishedAt.getTime() >= cutoff;
  });
}

function limitProfileItemsPerTarget(platform, rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const sorted = [...rawItems].sort((a, b) => {
    const da = extractPublishedAt(platform, a);
    const db = extractPublishedAt(platform, b);
    const ta = da && !Number.isNaN(da.getTime()) ? da.getTime() : 0;
    const tb = db && !Number.isNaN(db.getTime()) ? db.getTime() : 0;
    return tb - ta;
  });
  return sorted.slice(0, PROFILE_MAX_ITEMS_PER_TARGET);
}

const normalizeCategory = (value) => {
  const cat = String(value || '').toLowerCase().trim();
  return CATEGORIES.includes(cat) ? cat : 'others';
};

const normalizeHandle = (value) => String(value || '').trim().replace(/^@/, '').toLowerCase();

const getTenantPlatformKey = (settings, platform) => {
  if (platform === 'x') {
    return settings.rapidapi_key || settings.x_bearer_token || null;
  }
  if (platform === 'instagram') {
    return settings.rapidapi_instagram_key || settings.rapidapi_key || null;
  }
  if (platform === 'facebook') {
    return settings.rapidapi_key || settings.facebook_access_token || null;
  }
  if (platform === 'youtube') {
    return settings.youtube_api_key || null;
  }
  return null;
};

function buildGroups(tenants, platform) {
  const groups = new Map();

  for (const tenant of tenants) {
    if (!isModuleEnabled(tenant.name, 'profile')) continue;

    const settings = tenant.settings || {};
    const monitoringEnabled = settings?.api_config?.monitoring?.enabled !== false;
    if (!monitoringEnabled) continue;

    const frequencies = settings?.api_config?.monitoring?.frequencies?.[platform] || {};
    const defaultInterval = Number(settings?.monitoring_interval_minutes || 60);
    const sources = (tenant.sources || []).filter((s) => String(s.platform).toLowerCase() === platform && s.is_active !== false);

    for (const source of sources) {
      const identifier = normalizeHandle(source.identifier);
      if (!identifier) continue;

      const category = normalizeCategory(source.category);
      const intervalMinutes = Number(frequencies[category] || defaultInterval);

      const tenantKey = getTenantPlatformKey(settings, platform);
      const groupKey = tenantKey
        ? `${platform}:${identifier}:${tenant.name}`
        : `${platform}:${identifier}`;

      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          platform,
          identifier,
          members: []
        });
      }

      groups.get(groupKey).members.push({
        tenantName: tenant.name,
        moduleName: 'profile',
        platform,
        target: identifier,
        category,
        intervalMinutes,
        source
      });
    }
  }

  return Array.from(groups.values());
}

async function fetchByPlatform(platform, identifier, apiKeys = {}) {
  if (platform === 'x') {
    const result = await rapidApiXService.fetchUserTweets(identifier, 25, apiKeys.rapidapi_key);
    if (Array.isArray(result)) return result;
    return result?.tweets || [];
  }

  if (platform === 'instagram') {
    return await rapidApiInstagramService.fetchUserPosts(identifier, apiKeys.rapidapi_instagram_key || apiKeys.rapidapi_key);
  }

  if (platform === 'facebook') {
    return await rapidApiFacebookService.fetchPagePosts(identifier, 25, null, { customApiKey: apiKeys.rapidapi_key || apiKeys.facebook_access_token });
  }

  if (platform === 'youtube') {
    // Identifier can be channel id, handle, or free text. searchVideos handles broad lookup.
    return await youtubeService.searchVideos(identifier, 10, apiKeys.youtube_api_key);
  }

  return [];
}

async function runPlatformCycle(platform, tenantManager) {
  const tenants = tenantManager.getAllTenants();
  const groups = buildGroups(tenants, platform);

  if (groups.length === 0) {
    return { groups: 0, fetchedTargets: 0, distributedItems: 0 };
  }

  let fetchedTargets = 0;
  let distributedItems = 0;

  for (const group of groups) {
    const dueMembers = deduplicator.dueEntries(group.members);
    if (dueMembers.length === 0) continue;

    try {
      const firstMember = dueMembers[0];
      const memberTenant = tenants.find((t) => t.name === firstMember.tenantName);
      const memberSettings = memberTenant?.settings || {};
      const apiKeys = {
        rapidapi_key: memberSettings.rapidapi_key,
        rapidapi_instagram_key: memberSettings.rapidapi_instagram_key,
        facebook_access_token: memberSettings.facebook_access_token,
        youtube_api_key: memberSettings.youtube_api_key,
        x_bearer_token: memberSettings.x_bearer_token
      };

      const rawItems = normalizeItems(platform, await fetchByPlatform(platform, group.identifier, apiKeys));
      const filteredItems = filterRecentProfileItems(platform, rawItems);
      const throttledItems = limitProfileItemsPerTarget(platform, filteredItems);
      fetchedTargets += 1;

      for (const member of dueMembers) {
        const tempItems = (throttledItems || []).map((raw) => ({
          module: 'profile',
          platform,
          source_id: member.source?.id || null,
          source_identifier: member.source?.identifier || member.target,
          source_category: member.category,
          source_display_name: member.source?.display_name || member.source?.identifier || member.target,
          raw_data: raw
        }));

        if (tempItems.length > 0) {
          await tenantManager.writeTempContent(member.tenantName, tempItems);
          distributedItems += tempItems.length;
        }
      }

      deduplicator.markFetchedForEntries(dueMembers);
    } catch (err) {
      console.error(`[ProfileFetcher] ${platform}:${group.identifier} failed: ${err.message}`);
    }
  }

  return {
    groups: groups.length,
    fetchedTargets,
    distributedItems
  };
}

async function runAllPlatformsCycle(tenantManager) {
  const stats = {};
  for (const platform of PLATFORMS) {
    const s = await runPlatformCycle(platform, tenantManager);
    stats[platform] = s;
    console.log(`[ProfileFetcher] ${platform} => groups=${s.groups}, fetched=${s.fetchedTargets}, distributed=${s.distributedItems}`);
  }
  return stats;
}

module.exports = {
  runPlatformCycle,
  runAllPlatformsCycle,
  PLATFORMS,
  CATEGORIES
};
