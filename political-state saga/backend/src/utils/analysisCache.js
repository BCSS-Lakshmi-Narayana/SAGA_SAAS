/**
 * analysisCache — reuse a verdict for text we have already analysed.
 *
 * Identical or near-identical text is common: reposts, retweets, the same
 * article picked up by several keyword sweeps. Re-running the model on it costs
 * GPU time on a shared host and can return a slightly different answer for the
 * same words, which then shows up as two different verdicts for what users see
 * as one post.
 *
 * ── THE TENANT RULE (non-negotiable) ───────────────────────────────────────
 * The cache key MUST include the tenant id.
 *
 * The verdict is not a property of the text. It is a property of the text
 * ANALYSED AGAINST A PARTICULAR ROSTER. "The government has failed on water
 * supply" is `anti_client` for the tenant in office and `pro_client` for the
 * tenant in opposition — same words, opposite verdicts. A key built from the
 * text alone would serve the first tenant's answer to the second, inverting it.
 * That is not a slow cache or a stale cache; it is one tenant reading another
 * tenant's political conclusions about its own content.
 *
 * It is also why `roster_as_of` is in the key. When a tenant's roster changes —
 * a defection, a by-election, a corrected alignment — every verdict derived
 * from the old roster is suspect. Including the roster stamp retires those
 * entries instead of serving conclusions drawn from a roster that no longer
 * exists.
 */

const crypto = require('crypto');

const cacheService = require('../services/cacheService');

/** A verdict is worth reusing for a week; after that, re-analyse. */
const TEXT_ANALYSIS_CACHE_TTL_SECONDS = Number(
  process.env.ANALYSIS_TEXT_CACHE_TTL_SECONDS || 7 * 24 * 60 * 60,
);

/**
 * Bumped when the SHAPE of a cached verdict changes, which retires every older
 * entry rather than serving an object that is missing fields the readers now
 * expect. v1 = pre-Stage-5; v2 = carries target/target_tone/validation/
 * needs_review/stance_source. v3 = client-context fixes of 18 Dec 2026 (explicit neutral
 * tone, @alias authors, nested aliases, courtesy, speaker rules). v4 = a rival account's attack
 * is not softened by the attack check — bump on any verdict-logic
 * change so old answers are not served.
 */
const CACHE_SHAPE_VERSION = 'v4';

/**
 * @param {object} args
 * @param {string} args.text          the post text
 * @param {string} [args.tenantId]    REQUIRED in practice; see the tenant rule above
 * @param {string} [args.authorHandle] who posted it
 * @param {string} [args.rosterAsOf]  the tenant's roster stamp (engine.rosterAsOf)
 */
const textAnalysisCacheKey = ({ text, tenantId, authorHandle = '', rosterAsOf = '' } = {}) => {
  const tenant = String(tenantId == null ? '' : tenantId).trim();
  if (!tenant) {
    // Failing closed: a key without a tenant is the cross-tenant bug above, so
    // there is no "default" to fall back on. Callers that genuinely have no
    // tenant must skip the cache, not share a slot.
    throw new Error('[analysisCache] textAnalysisCacheKey requires a tenantId');
  }

  // Links are dropped: the same post re-shared with a different shortened link
  // must get the SAME verdict, not a fresh (and possibly different) one.
  const normalized = String(text || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  // The verdict depends on WHO posted (author-is-target correction, cross-camp
  // prior), so the same text from a different author is a different entry.
  const author = String(authorHandle || '').trim().replace(/^@+/, '').toLowerCase();

  const roster = String(rosterAsOf || 'no-roster-stamp');

  const hash = crypto
    .createHash('sha256')
    .update(`${tenant}|${roster}|${author}|${normalized}`)
    .digest('hex');

  // The tenant also goes in the key PREFIX, not only inside the hash, so a
  // tenant's entries can be dropped wholesale by prefix when its roster is
  // re-imported — and so anyone reading the cache can see whose entry it is.
  return `analysis:text:${CACHE_SHAPE_VERSION}:${tenant}:${hash}`;
};

/** Cached verdict for this text, or null. Never throws. */
const getCachedAnalysis = async (args) => {
  try {
    return await cacheService.get(textAnalysisCacheKey(args));
  } catch (err) {
    console.warn(`[analysisCache] read skipped: ${err.message}`);
    return null;
  }
};

/**
 * Store a verdict. Incomplete results are NOT cached — a retry has to really
 * re-analyse, or a transient model failure would be frozen in for a week.
 */
const setCachedAnalysis = async (args, verdict) => {
  try {
    if (!verdict) return false;
    await cacheService.set(
      textAnalysisCacheKey(args),
      verdict,
      TEXT_ANALYSIS_CACHE_TTL_SECONDS,
    );
    return true;
  } catch (err) {
    console.warn(`[analysisCache] write skipped: ${err.message}`);
    return false;
  }
};

/**
 * Drop every cached verdict for one tenant. Call this after a roster import or
 * a re-score sweep: the stored verdicts were drawn against the old roster.
 */
const invalidateTenantAnalysisCache = async (tenantId) => {
  const tenant = String(tenantId == null ? '' : tenantId).trim();
  if (!tenant) throw new Error('[analysisCache] invalidateTenantAnalysisCache requires a tenantId');
  if (typeof cacheService.invalidatePrefix !== 'function') return false;
  await cacheService.invalidatePrefix(`analysis:text:${CACHE_SHAPE_VERSION}:${tenant}:`);
  return true;
};

module.exports = {
  TEXT_ANALYSIS_CACHE_TTL_SECONDS,
  CACHE_SHAPE_VERSION,
  textAnalysisCacheKey,
  getCachedAnalysis,
  setCachedAnalysis,
  invalidateTenantAnalysisCache,
};
