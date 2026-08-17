/**
 * Resolve a post's constituency against the tenant's own assembly-segment / village
 * index, in the shape Content stores it.
 *
 * Shared by the live monitoring path and the backfill so a post located on arrival
 * and one located months later carry identical values — the campaign engine filters
 * on `detected_location.constituency`, and two spellings would split one
 * constituency into two.
 *
 * Deliberately never guesses. A tenant with no location config, or text that matches
 * nothing, yields `location_found: false` and an empty constituency — which the
 * aggregation reads as "not in any constituency" rather than silently placing the
 * post somewhere.
 */

const { buildTenantLocationConfig, detectConstituencyFromText } = require('../services/grievanceService');

const EMPTY = Object.freeze({
  location_found: false,
  district: '',
  city: '',
  state: '',
  constituency: '',
  keyword_matched: '',
});

/**
 * Load a tenant's location matcher once, for reuse across many posts.
 * Returns null when the tenant has no location configuration at all.
 */
const loadLocationConfig = async (tenantId) => {
  if (!tenantId) return null;
  try {
    const cfg = await buildTenantLocationConfig(tenantId);
    return cfg && cfg.hasConfig ? cfg : null;
  } catch (err) {
    console.warn(`[contentLocation] config load failed for ${tenantId}: ${err.message}`);
    return null;
  }
};

/**
 * @param {string} text  post text
 * @param {object|null} locCfg  result of loadLocationConfig()
 * @returns {Promise<object>} the detected_location sub-document (never null)
 */
const detectContentLocation = async (text, locCfg) => {
  if (!text || !locCfg) return { ...EMPTY };
  try {
    const hit = await detectConstituencyFromText(text, locCfg);
    if (!hit) return { ...EMPTY };
    return {
      location_found: true,
      constituency: hit.constituency || '',
      district: hit.district || locCfg.defaultDistrict || '',
      city: hit.city || hit.constituency || '',
      state: locCfg.stateName || '',
      keyword_matched: hit.keyword_matched || '',
    };
  } catch (err) {
    // A location failure must never sink the classification that came with it.
    console.warn(`[contentLocation] detection failed: ${err.message}`);
    return { ...EMPTY };
  }
};

module.exports = { loadLocationConfig, detectContentLocation, EMPTY_LOCATION: EMPTY };
