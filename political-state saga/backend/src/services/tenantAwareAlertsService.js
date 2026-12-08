/**
 * tenantAwareAlertsService
 *
 * REPLACED: the hardcoded single-client alerts->mentions service (now deleted).
 *
 * Multi-tenant alert processing pipeline:
 * 1. For each incoming alert/content
 * 2. Check ALL tenants' keywords
 * 3. Create grievances for matching tenants only
 * 4. Complete isolation per tenant
 */

const Alert = require('../models/Alert');
const Content = require('../models/Content');
const Source = require('../models/Source');
const Grievance = require('../models/Grievance');
const Tenant = require('../models/Tenant');
const Settings = require('../models/Settings');
const { checkRelevanceForAllTenants, getKeywordsForTenant } = require('./tenantKeywordMatchService');
const { createGrievanceFromPost } = require('./grievanceService');
const { withTenant } = require('../utils/tenantFilter');

const MIN_CONFIDENCE = Number(process.env.ALERT_PROMOTE_MIN_CONF || 0.4);
const DEFAULT_BATCH = Number(process.env.ALERT_PROMOTE_BATCH || 50);

/**
 * Build text to be checked against keywords
 */
const resolveCandidateText = (alert, content) => {
  const candidates = [
    content?.text,
    content?.scraped_content,
    alert?.description,
    alert?.title,
    alert?.llm_analysis?.summary,
    alert?.llm_analysis?.text
  ];

  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s.length >= 5) return s;
  }
  return '';
};

/**
 * Build post object for grievance creation
 */
const buildPostFromAlert = (alert, content, source, tenantId, tenantName) => {
  const platform = alert.platform || content?.platform || 'x';
  const handle = alert.author_handle
    || content?.author_handle
    || source?.identifier
    || String(alert.author || '').toLowerCase().replace(/\s+/g, '_')
    || 'user';
  const displayName = alert.author
    || content?.author
    || source?.display_name
    || handle;

  return {
    tweet_id: `${tenantId}:alert:${alert.id || alert._id}`,
    text: resolveCandidateText(alert, content) || String(alert.title || ''),
    url: alert.content_url || content?.content_url || '',
    created_at: alert.created_at || content?.published_at || new Date(),
    author: {
      handle,
      display_name: displayName,
      profile_image_url: content?.original_author_avatar || source?.profile_image_url || '',
      is_verified: !!(source?.is_verified || content?.is_verified),
      follower_count: source?.statistics?.subscriber_count || 0
    },
    media: Array.isArray(content?.media) ? content.media : [],
    engagement: {
      likes: content?.engagement?.likes || 0,
      retweets: content?.engagement?.retweets || 0,
      replies: content?.engagement?.replies || 0,
      views: content?.engagement?.views || 0,
      quotes: content?.engagement?.quotes || 0
    },
    tenant_aware_pipeline: {
      source: 'tenant_aware_alerts',
      alert_id: alert.id,
      tenant_id: tenantId,
      tenant_name: tenantName,
      intake_tag: `${tenantId}:alert:${alert.id}`
    }
  };
};

/**
 * Stamp the pipeline verdict on the Alert for a specific tenant
 */
const stampAlertForTenant = async (alertId, tenantId, patch) => {
  // Update the alert with tenant-specific processing results
  await Alert.updateOne(
    { id: alertId, tenant_id: alertId }, // Alert must have tenant_id
    {
      $set: {
        [`tenant_pipeline.${tenantId}`]: {
          processed: true,
          processed_at: new Date(),
          ...patch
        }
      },
      $addToSet: {
        processed_by_tenants: tenantId
      }
    }
  );
};

/**
 * Process a single alert for a specific tenant
 * Returns { decision: 'promoted|rejected|skipped|error', grievance_id?, error? }
 */
const processAlertForTenant = async (alert, tenantId, tenantName, { dryRun = false } = {}) => {
  try {
    // Get alert text
    let content = null;
    if (alert.content_id) {
      content = await Content.findOne(
        withTenant({ tenantId }, { id: alert.content_id })
      ).lean();
    }

    const text = resolveCandidateText(alert, content);
    if (!text) {
      return {
        decision: 'skipped',
        reason: 'No text to process',
        tenant_id: tenantId
      };
    }

    // Get tenant keywords
    const keywords = await getKeywordsForTenant(tenantId);
    if (keywords.length === 0) {
      return {
        decision: 'skipped',
        reason: 'No keywords configured for tenant',
        tenant_id: tenantId
      };
    }

    // Check if text matches this tenant's keywords
    const keywordMatches = keywords.filter(k => {
      const escapedKeyword = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escapedKeyword}\\b`, 'i');
      return regex.test(text.toLowerCase());
    });

    const isRelevant = keywordMatches.length > 0;
    const confidence = isRelevant ? 0.95 : 0.0;

    if (!isRelevant || confidence < MIN_CONFIDENCE) {
      if (!dryRun) {
        await stampAlertForTenant(alert.id, tenantId, {
          decision: 'rejected',
          reason: isRelevant ? 'Low confidence' : 'No keyword match',
          confidence,
          matched_keywords: []
        });
      }

      return {
        decision: 'rejected',
        reason: 'No keyword match for tenant',
        tenant_id: tenantId,
        confidence
      };
    }

    // Build post and create grievance
    let source = null;
    if (content?.source_id) {
      source = await Source.findOne(
        withTenant({ tenantId }, { id: content.source_id })
      ).lean();
    }

    const post = buildPostFromAlert(alert, content, source, tenantId, tenantName);

    let grievanceId = null;
    if (!dryRun) {
      // Signature: (post, platform, taggedKeyword, forceLocation, tenantId)
      const grievance = await createGrievanceFromPost(
        post,
        post.platform || alert.platform || 'x',
        post.tagged_account || tenantName || '',
        null,
        tenantId
      );
      grievanceId = grievance?.id;

      await stampAlertForTenant(alert.id, tenantId, {
        decision: 'promoted',
        reason: 'Keyword match - promoted to grievance',
        confidence,
        matched_keywords: keywordMatches,
        grievance_id: grievanceId
      });
    }

    return {
      decision: 'promoted',
      grievance_id: grievanceId,
      tenant_id: tenantId,
      confidence,
      matched_keywords: keywordMatches
    };
  } catch (error) {
    console.error(`[tenantAwareAlertsService] Error processing alert for tenant ${tenantId}:`, error);
    return {
      decision: 'error',
      error: error.message,
      tenant_id: tenantId
    };
  }
};

/**
 * Process a single alert for ALL matching tenants
 */
const processAlertForAllTenants = async (alert, { dryRun = false } = {}) => {
  try {
    if (!alert || !alert.id) {
      return {
        alert_id: null,
        error: 'Invalid alert'
      };
    }

    // Get all active tenants
    const tenants = await Tenant.find({
      status: { $in: ['trial', 'active'] }
    }).select('id name').lean();

    if (!tenants || tenants.length === 0) {
      return {
        alert_id: alert.id,
        error: 'No active tenants found'
      };
    }

    // Process for each tenant
    const results = {
      alert_id: alert.id,
      results_by_tenant: [],
      promoted_count: 0,
      rejected_count: 0,
      error_count: 0
    };

    for (const tenant of tenants) {
      const result = await processAlertForTenant(alert, tenant.id, tenant.name, { dryRun });

      results.results_by_tenant.push({
        tenant_id: tenant.id,
        tenant_name: tenant.name,
        ...result
      });

      if (result.decision === 'promoted') {
        results.promoted_count++;
      } else if (result.decision === 'rejected') {
        results.rejected_count++;
      } else if (result.decision === 'error') {
        results.error_count++;
      }
    }

    return results;
  } catch (error) {
    console.error('[tenantAwareAlertsService] Error processing alert for all tenants:', error);
    return {
      alert_id: alert?.id,
      error: error.message
    };
  }
};

/**
 * Process a batch of unprocessed alerts
 */
const runBatch = async ({ dryRun = false, limit = DEFAULT_BATCH } = {}) => {
  try {
    // Get unprocessed alerts (alerts that haven't been checked for all tenants yet)
    const alerts = await Alert.find({
      $or: [
        { processed_by_tenants: { $exists: false } },
        { processed_by_tenants: { $eq: [] } }
      ]
    })
      .limit(limit)
      .lean();

    const batchResults = {
      total_alerts_processed: alerts.length,
      alerts_results: [],
      total_grievances_created: 0,
      total_rejected: 0,
      errors: []
    };

    for (const alert of alerts) {
      console.log(`[tenantAwareAlertsService] Processing alert ${alert.id} for all tenants...`);

      const alertResult = await processAlertForAllTenants(alert, { dryRun });
      batchResults.alerts_results.push(alertResult);

      if (alertResult.promoted_count) {
        batchResults.total_grievances_created += alertResult.promoted_count;
      }
      if (alertResult.rejected_count) {
        batchResults.total_rejected += alertResult.rejected_count;
      }
      if (alertResult.error_count) {
        batchResults.errors.push({
          alert_id: alert.id,
          error: alertResult.error_count
        });
      }
    }

    console.log('[tenantAwareAlertsService] Batch complete:', {
      alerts_processed: batchResults.total_alerts_processed,
      grievances_created: batchResults.total_grievances_created,
      rejected: batchResults.total_rejected
    });

    return batchResults;
  } catch (error) {
    console.error('[tenantAwareAlertsService] Batch processing error:', error);
    return {
      error: error.message,
      total_alerts_processed: 0
    };
  }
};

module.exports = {
  processAlertForTenant,
  processAlertForAllTenants,
  runBatch
};
