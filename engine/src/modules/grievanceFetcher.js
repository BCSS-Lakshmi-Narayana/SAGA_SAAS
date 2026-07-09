const deduplicator = require('../deduplicator');
const rapidApiXService = require('../services/rapidApiXService');
const rapidApiInstagramService = require('../services/rapidApiInstagramService');
const rapidApiFacebookService = require('../services/rapidApiFacebookService');
const youtubeService = require('../services/youtube.service');
const { isModuleEnabled, getStrategyName } = require('../tenants/pipelines');
const { getGrievanceStrategy } = require('./grievanceStrategies');
const { v4: uuidv4 } = require('uuid');

function normalizeItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];

  const candidates = [
    payload?.tweets,
    payload?.results,
    payload?.items,
    payload?.result,
    payload?.data,
    payload?.data?.items,
    payload?.data?.results,
    payload?.result?.items,
    payload?.result?.edges,
    payload?.edges
  ];

  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }

  return [];
}

function collectGrievanceHandles(tenant) {
  const handles = new Set();

  // 0) Dedicated grievance source model (Punjab-compatible)
  (tenant.grievanceSources || []).forEach((s) => {
    handles.add(String(s.handle || s.account_handle || s.identifier || '').trim().replace(/^@/, ''));
  });

  // 1) Try settings-driven configs (shape can vary by tenant).
  const settings = tenant.settings || {};
  const grievanceConfig = settings?.grievance_accounts || settings?.grievances || settings?.api_config?.grievance_accounts;
  if (Array.isArray(grievanceConfig)) {
    grievanceConfig.forEach((h) => handles.add(String(h || '').trim().replace(/^@/, '')));
  } else if (grievanceConfig && typeof grievanceConfig === 'object') {
    Object.values(grievanceConfig).forEach((v) => {
      if (Array.isArray(v)) v.forEach((h) => handles.add(String(h || '').trim().replace(/^@/, '')));
    });
  }

  // 2) Fallback: sources tagged as grievance.
  (tenant.sources || []).forEach((s) => {
    const category = String(s.category || '').toLowerCase();
    if (category.includes('grievance')) {
      handles.add(String(s.identifier || '').trim().replace(/^@/, ''));
    }
  });

  return Array.from(handles).filter(Boolean);
}

function collectKeywordQueries(tenant) {
  return Array.from(new Set(
    (tenant.keywords || [])
      .map((k) => String(k.keyword || '').trim())
      .filter(Boolean)
  ));
}

function buildPlans(tenants) {
  const plans = [];

  for (const tenant of tenants) {
    if (!isModuleEnabled(tenant.name, 'grievance')) continue;

    const settings = tenant.settings || {};
    const grievanceEnabled = settings?.api_config?.grievances?.enabled !== false;
    if (!grievanceEnabled) continue;

    const strategyName = getStrategyName(tenant.name, 'grievance');
    const defaultInterval = strategyName === 'punjab_saga' ? 10 : 60;
    const xInterval = Number(settings?.api_config?.grievances?.x || defaultInterval);
    const fbInterval = Number(settings?.api_config?.grievances?.facebook || defaultInterval);

    const handles = collectGrievanceHandles(tenant);
    for (const handle of handles) {
      plans.push({
        tenantName: tenant.name,
        moduleName: 'grievance',
        platform: 'x',
        target: handle,
        category: '',
        intervalMinutes: xInterval,
        handle,
        strategyName
      });
      plans.push({
        tenantName: tenant.name,
        moduleName: 'grievance',
        platform: 'facebook',
        target: handle,
        category: '',
        intervalMinutes: fbInterval,
        handle,
        strategyName
      });
    }

    // Punjab strategy adds keyword grievance intake across additional platforms.
    if (strategyName === 'punjab_saga') {
      const keywords = collectKeywordQueries(tenant);
      const igInterval = Number(settings?.api_config?.grievances?.instagram || settings?.api_config?.events?.instagram || 60);
      const ytInterval = Number(settings?.api_config?.grievances?.youtube || settings?.api_config?.events?.youtube || 60);

      for (const keyword of keywords) {
        plans.push({
          tenantName: tenant.name,
          moduleName: 'grievance',
          platform: 'x',
          target: `keyword:${keyword}:x`,
          category: '',
          intervalMinutes: xInterval,
          keyword,
          mode: 'keyword',
          strategyName
        });
        plans.push({
          tenantName: tenant.name,
          moduleName: 'grievance',
          platform: 'facebook',
          target: `keyword:${keyword}:facebook`,
          category: '',
          intervalMinutes: fbInterval,
          keyword,
          mode: 'keyword',
          strategyName
        });
        plans.push({
          tenantName: tenant.name,
          moduleName: 'grievance',
          platform: 'instagram',
          target: `keyword:${keyword}:instagram`,
          category: '',
          intervalMinutes: igInterval,
          keyword,
          mode: 'keyword',
          strategyName
        });
        plans.push({
          tenantName: tenant.name,
          moduleName: 'grievance',
          platform: 'youtube',
          target: `keyword:${keyword}:youtube`,
          category: '',
          intervalMinutes: ytInterval,
          keyword,
          mode: 'keyword',
          strategyName
        });
      }
    }
  }

  return plans;
}

async function fetchByPlatform(platform, value, mode = 'handle') {
  if (mode === 'keyword') {
    if (platform === 'x') return await rapidApiXService.searchTweets(value);
    if (platform === 'facebook') return await rapidApiFacebookService.searchPosts(value, 30);
    if (platform === 'instagram') return await rapidApiInstagramService.searchPosts(value, 20);
    if (platform === 'youtube') return await youtubeService.searchVideos(value);
    return [];
  }

  if (platform === 'x') return await rapidApiXService.searchTweets(`@${value}`);
  if (platform === 'facebook') return await rapidApiFacebookService.searchPosts(value, 30);
  return [];
}

function normalizeBluraGrievanceDoc(plan, transformed) {
  const raw = transformed?.raw_data || {};
  const tweetId = String(raw?.id || raw?.post_id || '').trim();
  if (!tweetId) return null;

  const tweetUrl = String(raw?.url || raw?.post_url || (plan.platform === 'x' ? `https://x.com/i/web/status/${tweetId}` : '')).trim();
  const text = String(raw?.text || raw?.full_text || raw?.message || raw?.caption || '').trim() || '[no_text]';

  const postedHandle = String(raw?.author_handle || raw?.author_id || raw?.author || 'unknown').replace(/^@/, '').trim() || 'unknown';
  const postedName = String(raw?.author || raw?.author_name || postedHandle || 'Unknown').trim() || 'Unknown';
  const createdAt = raw?.created_at || raw?.timestamp || raw?.time || new Date();

  return {
    id: uuidv4(),
    tweet_id: tweetId,
    tagged_account: String(transformed?.source_identifier || plan.handle || plan.keyword || '').trim() || 'unknown',
    tagged_account_normalized: String(transformed?.source_identifier || plan.handle || plan.keyword || '').replace(/^@/, '').trim().toLowerCase(),
    grievance_source_id: null,
    platform: plan.platform,
    posted_by: {
      handle: postedHandle,
      display_name: postedName,
      profile_image_url: String(raw?.author_avatar || raw?.author_image || ''),
      is_verified: Boolean(raw?.verified),
      follower_count: Number(raw?.followers_count || 0)
    },
    content: {
      text,
      full_text: text,
      media: Array.isArray(raw?.media) ? raw.media : []
    },
    tweet_url: tweetUrl || `https://${plan.platform}.com`,
    engagement: {
      likes: Number(raw?.engagement?.likes || raw?.metrics?.likes || 0),
      retweets: Number(raw?.engagement?.retweets || raw?.metrics?.retweets || 0),
      replies: Number(raw?.engagement?.comments || raw?.metrics?.reply || 0),
      views: Number(raw?.engagement?.views || raw?.metrics?.views || 0),
      quotes: Number(raw?.engagement?.quotes || raw?.metrics?.quote || 0)
    },
    post_date: Number.isNaN(new Date(createdAt).getTime()) ? new Date() : new Date(createdAt),
    detected_date: new Date(),
    workflow_status: 'received',
    classification: 'unclassified',
    is_active: true,
    created_at: new Date(),
    updated_at: new Date()
  };
}

async function persistBluraGrievanceItems(tenantManager, plan, transformedItems) {
  const tenant = tenantManager.getTenant(plan.tenantName);
  if (!tenant?.connection?.db) return 0;
  const col = tenant.connection.db.collection('grievances');

  let upserts = 0;
  for (const item of transformedItems || []) {
    const doc = normalizeBluraGrievanceDoc(plan, item);
    if (!doc) continue;

    await col.updateOne(
      { tweet_id: doc.tweet_id },
      {
        $setOnInsert: {
          id: doc.id,
          created_at: doc.created_at
        },
        $set: {
          tagged_account: doc.tagged_account,
          tagged_account_normalized: doc.tagged_account_normalized,
          platform: doc.platform,
          posted_by: doc.posted_by,
          content: doc.content,
          tweet_url: doc.tweet_url,
          engagement: doc.engagement,
          post_date: doc.post_date,
          detected_date: doc.detected_date,
          workflow_status: doc.workflow_status,
          classification: doc.classification,
          is_active: doc.is_active,
          updated_at: new Date()
        }
      },
      { upsert: true }
    );
    upserts += 1;
  }

  return upserts;
}

async function runCycle(tenantManager) {
  const plans = buildPlans(tenantManager.getAllTenants());
  const duePlans = deduplicator.dueEntries(plans);

  let scanned = 0;
  let distributed = 0;

  for (const plan of duePlans) {
    try {
      const rawItems = normalizeItems(
        await fetchByPlatform(plan.platform, plan.mode === 'keyword' ? plan.keyword : plan.handle, plan.mode || 'handle')
      );
      scanned += 1;
      const strategy = getGrievanceStrategy(plan.strategyName);

      const tempItems = (rawItems || []).map((raw) => strategy.transform(raw, {
        platform: plan.platform,
        handle: plan.handle,
        keyword: plan.keyword,
        mode: plan.mode || 'handle',
        tenantName: plan.tenantName
      }));

      if (plan.tenantName === 'blura_saga') {
        const upserts = await persistBluraGrievanceItems(tenantManager, plan, tempItems);
        if (upserts > 0) {
          console.log(`[GrievanceFetcher] blura_saga live upserts=${upserts} platform=${plan.platform}`);
        }
      } else if (tempItems.length > 0) {
        await tenantManager.writeTempContent(plan.tenantName, tempItems);
        distributed += tempItems.length;
      }

      deduplicator.markFetched(plan);
    } catch (err) {
      const target = plan.mode === 'keyword' ? plan.keyword : plan.handle;
      console.error(`[GrievanceFetcher] ${plan.tenantName}/${plan.platform}/${target} failed: ${err.message}`);
    }
  }

  console.log(`[GrievanceFetcher] scanned=${scanned}, distributed=${distributed}`);
  return { scanned, distributed };
}

async function runPlatformCycle(platform, tenantManager) {
  const allPlans = buildPlans(tenantManager.getAllTenants());
  const platformPlans = allPlans.filter((p) => p.platform === platform);
  const duePlans = deduplicator.dueEntries(platformPlans);

  let scanned = 0;
  let distributed = 0;

  for (const plan of duePlans) {
    try {
      const rawItems = normalizeItems(
        await fetchByPlatform(plan.platform, plan.mode === 'keyword' ? plan.keyword : plan.handle, plan.mode || 'handle')
      );
      scanned += 1;
      const strategy = getGrievanceStrategy(plan.strategyName);

      const tempItems = (rawItems || []).map((raw) => strategy.transform(raw, {
        platform: plan.platform,
        handle: plan.handle,
        keyword: plan.keyword,
        mode: plan.mode || 'handle',
        tenantName: plan.tenantName
      }));

      if (plan.tenantName === 'blura_saga') {
        const upserts = await persistBluraGrievanceItems(tenantManager, plan, tempItems);
        if (upserts > 0) {
          console.log(`[GrievanceFetcher] blura_saga live upserts=${upserts} platform=${plan.platform}`);
        }
      } else if (tempItems.length > 0) {
        await tenantManager.writeTempContent(plan.tenantName, tempItems);
        distributed += tempItems.length;
      }

      deduplicator.markFetched(plan);
    } catch (err) {
      const target = plan.mode === 'keyword' ? plan.keyword : plan.handle;
      console.error(`[GrievanceFetcher] ${plan.tenantName}/${plan.platform}/${target} failed: ${err.message}`);
    }
  }

  console.log(`[GrievanceFetcher:${platform}] scanned=${scanned}, distributed=${distributed}`);
  return { scanned, distributed };
}

const PLATFORMS = ['x', 'instagram', 'facebook', 'youtube'];

module.exports = {
  runCycle,
  runPlatformCycle,
  PLATFORMS
};
