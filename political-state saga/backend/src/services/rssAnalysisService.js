/**
 * rssAnalysisService
 * ─────────────────────────────────────────────────────────────────────
 * Enriches ingested RSS news with SENTIMENT and LOCATION, reusing the exact
 * same tenant-scoped pipeline that powers mentions and alerts:
 *
 *   sentiment → analysisService.analyzeContent() → Ollama, driven by THIS
 *               tenant's own AI context (politician / party / opposition /
 *               custom prompts) so values match the mentions feed exactly
 *               (positive | negative | neutral — rendered as "Moderate").
 *   location  → grievanceService.detectConstituencyFromText() against THIS
 *               tenant's own assembly-segment / village index — never a
 *               static keyword list.
 *
 * Nothing is static and nothing is shared: every read/write is scoped by
 * tenant_id, and a tenant with no constituency configured simply gets no
 * location tag (we never guess). The Python engine stays a pure fetcher.
 */

const NewsArticle = require('../models/NewsArticle');
const { forEachTenant } = require('../config/tenantContext');
const { getActiveTenants } = require('./pipeline/tenantScheduler');
const { analyzeContent, isAnalysisComplete } = require('./analysisService');
const { STATUS, MAX_ANALYSIS_ATTEMPTS } = require('../models/analysisState');
const tenantContextService = require('./pipeline/tenantContextService');
const { buildTenantLocationConfig, detectConstituencyFromText } = require('./grievanceService');

const POLL_MS = Number(process.env.RSS_ANALYSIS_POLL_MS || 60000);
const BATCH = Number(process.env.RSS_ANALYSIS_BATCH || 25);

let timer = null;
let running = false;

const log = (msg) => console.log(`[RssAnalysis] ${msg}`);

/**
 * Matches articles the worker has not stamped yet (engine-written docs have no
 * `analysis` sub-document at all), PLUS articles scored before the stance block
 * existed.
 *
 * `analysis.stance_source` is the marker: it is written on every pass of the
 * current writer and on none of the old one. Without this arm, an article
 * analysed under the six-field writer would keep its `analyzed_at` forever and
 * never gain a stance, so news would stay permanently invisible to
 * lib/sentiment.js and to the review queue.
 *
 * A human correction is protected: `manual_override` rows are excluded, so a
 * re-analysis cannot overwrite a reviewer's verdict.
 */
const PENDING_FILTER = {
  $and: [
    {
      $or: [
        { 'analysis.analyzed_at': { $exists: false } },
        { 'analysis.analyzed_at': null },
        { 'analysis.stance_source': { $exists: false } },
        { 'analysis.stance_source': null },
      ],
    },
    { 'analysis.manual_override': { $ne: true } },
    // An article whose analysis keeps failing stops being picked after MAX attempts.
    { analysis_attempts: { $not: { $gte: MAX_ANALYSIS_ATTEMPTS } } },
  ],
};

// What the model actually reads — prefer the translated/English variants.
const articleText = (a) => [
  a.title_english || a.title,
  a.summary_english || a.summary,
  a.content,
].filter(Boolean).join('. ').trim().slice(0, 4000);

/**
 * Build the $set payload for ONE article. Sentiment and location are independent:
 * if one fails the other still applies, and `analyzed_at` is always stamped so a
 * permanently-unanalysable article is not retried forever.
 */
const buildAnalysisUpdate = async (article, tenantId, { tenantContext, locCfg }) => {
  const text = articleText(article);
  const $set = {};
  // Set when the sentiment did not complete: no verdict is written and the article is retried.
  let incomplete = null;

  if (text) {
    // ── Sentiment: identical path to mentions/alerts ──
    try {
      const result = await analyzeContent(text, {
        platform: 'rss',
        skipForensics: true,
        // The attack check asks "does the AUTHOR attack the client?". A news report's
        // author is the paper, which reports an attack rather than making one, so the
        // check turned "Opposition accuses <client> of a scam" into neutral. Coverage
        // that is negative about the client is negative for the client, whoever voiced it.
        skipAttackCheck: true,
        tenantContext,
        // Shared-Ollama scheduling: this is a continuous background backfill, so
        // it runs in the 'bulk' lane and can never sit in front of a user's live
        // request or routine mention/alert monitoring. Bucketed per tenant so one
        // tenant's news backlog cannot starve another's.
        tenantId,
        priority: 'bulk',
      });
      if (!isAnalysisComplete(result)) {
        incomplete = (result?.analysis_incomplete_reasons || []).join(',') || result?.explanation || 'incomplete';
      } else {
        $set.analysis_status = STATUS.COMPLETE;
        $set.analysis_error = null;
        $set.analysis_completed_at = new Date();
        $set['analysis.sentiment'] = result.sentiment || result.client_sentiment || 'neutral';
        $set['analysis.risk_level'] = result.risk_level || '';
        $set['analysis.risk_score'] = result.risk_score || 0;
        $set['analysis.category'] = result.category || '';
        $set['analysis.provider'] = result.provider || '';

        /**
         * The target-aware verdict. analyzeContent() has always returned all of this
         * for an RSS article too — only six fields were stored, so news could not be
         * read through lib/sentiment.js and never reached the review queue.
         *
         * `client_sentiment` is kept SEPARATE from `sentiment` above: one is the tone
         * of the article, the other is its effect on the client, and an article
         * attacking the opposition is negative in tone and positive for the client.
         */
        $set['analysis.stance'] = result.stance || '';
        $set['analysis.client_sentiment'] = result.client_sentiment || undefined;
        $set['analysis.generic_sentiment'] = result.generic_sentiment || undefined;
        $set['analysis.beneficiary'] = result.beneficiary || undefined;
        $set['analysis.target_entity_canonical'] = result.target_entity_canonical || '';
        $set['analysis.client_relevance'] = result.client_relevance || 0;
        $set['analysis.target'] = result.target || undefined;
        $set['analysis.target_party'] = result.target_party || '';
        // Left undefined when absent, never coerced to 'neutral'.
        $set['analysis.target_tone'] = result.target_tone || undefined;
        $set['analysis.validation_status'] = result.validation_status || 'passed';
        $set['analysis.needs_review'] = !!result.needs_review;
        $set['analysis.review_reason'] = result.review_reason || '';
        $set['analysis.stance_rationale'] = result.stance_rationale || '';
        $set['analysis.roster_version'] = result.roster_version || null;
        $set['analysis.stance_source'] = result.stance_source || null;

        // Mongo rejects an explicit `undefined` in $set, so drop those keys.
        Object.keys($set).forEach((k) => { if ($set[k] === undefined) delete $set[k]; });
      }
    } catch (err) {
      incomplete = `error: ${err.message}`;
      log(`sentiment failed for ${article._id}: ${err.message}`);
    }

    // ── Location: this tenant's own AC / village index ──
    try {
      if (locCfg && locCfg.hasConfig) {
        const detected = await detectConstituencyFromText(text, locCfg);
        if (detected) {
          $set.detected_location = {
            tenant_id: tenantId,
            location_found: true,
            constituency: detected.constituency || '',
            district: detected.district || locCfg.defaultDistrict || '',
            city: detected.city || detected.constituency || '',
            state: locCfg.stateName || '',
            keyword_matched: detected.keyword_matched || '',
            confidence: detected.confidence ?? 0.8,
            source: detected.source || 'tenant_match',
            lat: null,
            lng: null,
          };
        } else if (article.detected_location?.location_found) {
          // The tenant's own map is the authority. The news engine's district list
          // is a fixed Telangana one, so its guess is cleared rather than kept.
          $set.detected_location = {
            tenant_id: tenantId, location_found: false, constituency: '', district: '', city: '',
            state: locCfg.stateName || '', keyword_matched: '', confidence: 0, source: 'tenant_match', lat: null, lng: null,
          };
        }
      }
    } catch (err) {
      log(`location failed for ${article._id}: ${err.message}`);
    }
  }

  // Not stamped when incomplete, so the article stays in PENDING_FILTER for a retry.
  if (!incomplete) $set['analysis.analyzed_at'] = new Date();
  return { $set, incomplete };
};

/** Analyse pending articles for ONE tenant. Strictly tenant-scoped. */
const analyzePendingForTenant = async (tenantId, limit = BATCH) => {
  if (!tenantId) return { analyzed: 0 };

  const pending = await NewsArticle.find({ tenant_id: tenantId, ...PENDING_FILTER })
    .sort({ scraped_at: -1 })
    .limit(limit)
    .lean();
  if (!pending.length) return { analyzed: 0 };

  // Built once per tenant per batch (both are cached internally).
  const [tenantContext, locCfg] = await Promise.all([
    // The engine reads the CLIENT PROFILE (party, leader, camps), which is the
    // context's `aiContext`; the whole tenant record left news unaware of the client.
    tenantContextService.getContext(tenantId).then((c) => (c && c.aiContext) || null).catch(() => null),
    buildTenantLocationConfig(tenantId).catch(() => null),
  ]);

  let analyzed = 0;
  for (const article of pending) {
    try {
      const { $set, incomplete } = await buildAnalysisUpdate(article, tenantId, { tenantContext, locCfg });
      const update = { $set };
      if (incomplete) {
        const attempts = (Number(article.analysis_attempts) || 0) + 1;
        $set.analysis_status = attempts >= MAX_ANALYSIS_ATTEMPTS ? STATUS.FAILED : STATUS.PENDING;
        $set.analysis_error = String(incomplete).slice(0, 300);
        $set.analysis_last_attempt_at = new Date();
        update.$inc = { analysis_attempts: 1 };
      }
      // Scoped by _id AND tenant_id — can never touch another tenant's row.
      await NewsArticle.updateOne({ _id: article._id, tenant_id: tenantId }, update);
      analyzed += 1;
    } catch (err) {
      log(`article ${article._id} failed: ${err.message}`);
    }
  }
  if (analyzed) log(`tenant ${tenantId}: analysed ${analyzed} article(s)`);
  return { analyzed };
};

/**
 * One pass across every tenant that currently has unanalysed news. Enumerating
 * tenants is a worker-level operation (like any cron); the actual analysis and
 * every write below it are scoped to a single tenant.
 */
const tick = async () => {
  if (running) return;
  running = true;
  try {
    // Tenants come from the registry rather than from a distinct() over the
    // articles: with a database per tenant there is no collection spanning all
    // of them to ask, and the registry is the authority on who exists anyway.
    // Each tenant's pass then runs inside its own context, so every read and
    // write below lands in that tenant's database.
    const tenants = await getActiveTenants();
    await forEachTenant(tenants, async (tenant) => {
      const pending = await NewsArticle.countDocuments({ ...PENDING_FILTER, tenant_id: tenant.id });
      if (pending) await analyzePendingForTenant(tenant.id);
    });
  } catch (err) {
    log(`tick error: ${err.message}`);
  } finally {
    running = false;
  }
};

const start = () => {
  if (timer) return;
  log(`Started (poll every ${Math.floor(POLL_MS / 1000)}s, batch ${BATCH})`);
  tick();
  timer = setInterval(tick, POLL_MS);
};

const stop = () => {
  if (timer) { clearInterval(timer); timer = null; }
};

module.exports = { start, stop, tick, analyzePendingForTenant };
