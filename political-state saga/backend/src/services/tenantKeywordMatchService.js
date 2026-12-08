/**
 * tenantKeywordMatchService
 *
 * Multi-tenant keyword matching service
 * Replaced the hardcoded single-client relevance filter (now deleted).
 *
 * For each incoming content (tweet, post, etc.):
 * 1. Check against EACH active tenant's keywords
 * 2. Create Content/Alert for matching tenants only
 * 3. Completely independent per-tenant processing
 */

const Keyword = require('../models/Keyword');
const Settings = require('../models/Settings');
const Tenant = require('../models/Tenant');
const { withTenant } = require('../utils/tenantFilter');

/**
 * Get keywords for a specific tenant
 * @param {string} tenantId - Tenant ID
 * @returns {Promise<Array>} Array of keyword terms
 */
const getKeywordsForTenant = async (tenantId) => {
  try {
    const keywords = await Keyword.find({
      tenant_id: tenantId,
      is_active: { $ne: false }
    }).select('keyword').lean();

    return keywords.map(k => (k.keyword || '').toLowerCase().trim()).filter(Boolean);
  } catch (error) {
    console.error(`[tenantKeywordMatchService] Error fetching keywords for tenant ${tenantId}:`, error);
    return [];
  }
};

/**
 * Check if text matches any of the keywords
 * @param {string} text - Text to check
 * @param {Array} keywords - Array of keywords
 * @returns {boolean} True if any keyword matches
 */
const textMatchesKeywords = (text, keywords) => {
  if (!text || !keywords || keywords.length === 0) return false;

  const lowerText = String(text).toLowerCase();

  // Check for exact word matches (with word boundaries)
  for (const keyword of keywords) {
    const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escapedKeyword}\\b`, 'i');
    if (regex.test(lowerText)) return true;
  }

  return false;
};

/**
 * Check if content is relevant for a specific tenant
 * @param {string} text - Content text to check
 * @param {string} tenantId - Tenant ID
 * @returns {Promise<Object>} Result object with match status
 */
const checkRelevanceForTenant = async (text, tenantId) => {
  try {
    // Get tenant details
    const tenant = await Tenant.findOne({ id: tenantId }).lean();
    if (!tenant) {
      return {
        is_relevant: false,
        confidence: 0,
        reason: 'Tenant not found',
        tenant_id: tenantId
      };
    }

    // Get keywords for this tenant
    const keywords = await getKeywordsForTenant(tenantId);

    if (keywords.length === 0) {
      return {
        is_relevant: false,
        confidence: 0,
        reason: 'No keywords configured for tenant',
        tenant_id: tenantId
      };
    }

    // Check if text matches keywords
    const matches = textMatchesKeywords(text, keywords);

    return {
      is_relevant: matches,
      confidence: matches ? 0.95 : 0.0,
      reason: matches ? 'Keyword match' : 'No keyword match',
      matched_keywords: matches ? keywords.filter(k => {
        const escapedKeyword = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\b${escapedKeyword}\\b`, 'i');
        return regex.test(String(text).toLowerCase());
      }) : [],
      tenant_id: tenantId,
      tenant_name: tenant.name,
      tenant_type: tenant.type
    };
  } catch (error) {
    console.error(`[tenantKeywordMatchService] Error checking relevance for tenant ${tenantId}:`, error);
    return {
      is_relevant: false,
      confidence: 0,
      reason: `Error: ${error.message}`,
      tenant_id: tenantId,
      error: true
    };
  }
};

/**
 * Check content relevance for ALL active tenants
 * This is the main entry point - checks if content matches any tenant
 * @param {string} text - Content text
 * @returns {Promise<Object>} Results for all tenants
 */
const checkRelevanceForAllTenants = async (text) => {
  try {
    if (!text || typeof text !== 'string') {
      return {
        matched_tenants: [],
        text_length: 0,
        error: 'Invalid text input'
      };
    }

    // Get all active tenants
    const tenants = await Tenant.find({
      status: { $in: ['trial', 'active'] }
    }).select('id name type').lean();

    if (!tenants || tenants.length === 0) {
      return {
        matched_tenants: [],
        total_tenants_checked: 0,
        text_length: text.length
      };
    }

    // Check relevance for each tenant
    const results = {
      matched_tenants: [],
      unmatched_tenants: [],
      total_tenants_checked: tenants.length,
      text_length: text.length,
      timestamp: new Date()
    };

    for (const tenant of tenants) {
      const relevance = await checkRelevanceForTenant(text, tenant.id);

      if (relevance.is_relevant) {
        results.matched_tenants.push({
          tenant_id: tenant.id,
          tenant_name: tenant.name,
          tenant_type: tenant.type,
          relevance: relevance
        });
      } else {
        results.unmatched_tenants.push({
          tenant_id: tenant.id,
          tenant_name: tenant.name,
          reason: relevance.reason
        });
      }
    }

    return results;
  } catch (error) {
    console.error('[tenantKeywordMatchService] Error checking relevance for all tenants:', error);
    return {
      error: error.message,
      matched_tenants: []
    };
  }
};

/**
 * Get all settings (keywords, alert emails, thresholds) for a tenant
 * @param {string} tenantId - Tenant ID
 * @returns {Promise<Object>} Tenant settings
 */
const getTenantSettings = async (tenantId) => {
  try {
    const settings = await Settings.findOne({ tenant_id: tenantId }).lean();

    if (!settings) {
      return {
        tenant_id: tenantId,
        keywords: [],
        alert_emails: [],
        alert_thresholds: {},
        error: 'No settings found for tenant'
      };
    }

    return {
      tenant_id: tenantId,
      keywords: settings.keywords || [],
      sources: settings.sources || [],
      alert_emails: settings.alert_emails || [],
      alert_sms: settings.alert_sms || [],
      alert_thresholds: settings.alert_thresholds || {},
      data_retention_days: settings.data_retention_days || 90,
      ai_enabled: settings.ai_enabled !== false,
      languages: settings.languages || ['en']
    };
  } catch (error) {
    console.error(`[tenantKeywordMatchService] Error getting tenant settings:`, error);
    return {
      tenant_id: tenantId,
      error: error.message
    };
  }
};

module.exports = {
  checkRelevanceForTenant,
  checkRelevanceForAllTenants,
  getKeywordsForTenant,
  getTenantSettings,
  textMatchesKeywords
};
