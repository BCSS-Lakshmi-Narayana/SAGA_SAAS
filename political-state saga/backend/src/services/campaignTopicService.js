/**
 * Stage A of AI Campaign generation — find the issues worth campaigning on.
 *
 * This is pure MongoDB. No LLM call happens here, and that is the whole point: a
 * 30-90 day window can hold 20,000+ posts, and counting them is a database job.
 * Ollama only ever sees the handful of topics this returns, and later the small
 * set of posts retrieved for each.
 *
 *   20,000 posts  →  [this service]  →  5-8 topics  →  RAG  →  Ollama
 *
 * Reads the classification already stamped on each post at ingest
 * (topic / grievance_type / political.stance), so the cost here is an indexed
 * aggregation, not re-analysis.
 */

const Content = require('../models/Content');
const Grievance = require('../models/Grievance');
const NewsArticle = require('../models/NewsArticle');
const { CAMPAIGN_TOPICS, normalizeCampaignTopic } = require('./llmService');

/**
 * Where the posts live.
 *
 * The same aggregation serves two collections because the platform has two, populated by
 * different paths: the monitoring pipeline writes Content, while the keyword/mentions
 * fetch writes Grievance — and today Grievance is the one with data (501 posts vs 0).
 * They carry the same information under different names, so rather than duplicate the
 * grouping (and let the copies drift, which is how the classification fields ended up
 * written on one path and dropped on the other) the field names are a parameter.
 *
 * Both now carry the 16-value campaign taxonomy — Content at `topic`, Grievance at
 * `analysis.topic`. Grievance additionally declares a `topicFallback`, because its
 * documents predate the field: until the backfill has covered enough of a window the
 * aggregation groups on the coarse `grievance_type` instead, rather than ranking
 * whichever posts the backfill happened to reach first.
 */
const SOURCES = {
  content: {
    model: () => Content,
    topic: 'topic',
    stance: 'political.stance',
    beneficiary: 'political.beneficiary',
    date: 'published_at',
    subtype: 'grievance_type',
    live: { is_deleted: { $ne: true } },
  },
  grievance: {
    model: () => Grievance,
    // The 16-value campaign taxonomy, not `grievance_type`. grievance_type's "Public
    // Complaint" merges water, power, roads, schools and pensions into one bucket, and
    // its "Normal" swallowed half the corpus — neither can produce the per-issue split
    // a campaign needs. `analysis.topic` is populated on ingest and by
    // scripts/backfill-grievance-topics.js.
    topic: 'analysis.topic',
    // Falls back to the coarse label for documents the topic backfill has not reached,
    // so a partially-classified corpus still aggregates instead of returning nothing.
    topicFallback: 'analysis.grievance_type',
    stance: 'analysis.stance',
    beneficiary: 'analysis.beneficiary',
    date: 'post_date',
    subtype: 'analysis.grievance_type',
    live: { is_active: { $ne: false } },
  },
  /**
   * RSS news. Grouped on its OWN `category` enum rather than the campaign taxonomy.
   *
   * NewsArticle carries analysis.stance (rssAnalysisService sets it) but has neither
   * `analysis.topic` nor an `embedding`, so it can join neither the 16-value taxonomy
   * nor the vector retrieval without a classification backfill. Its ingest-time
   * `category` — politics, development, agriculture, law_order… — is already populated
   * on every article, so it groups and ranks today with nothing to run first.
   */
  news: {
    model: () => NewsArticle,
    topic: 'category',
    stance: 'analysis.stance',
    beneficiary: 'analysis.beneficiary',
    date: 'published_date',
    subtype: 'source_name',
    live: {},
  },
};

const sourceFor = (name) => SOURCES[String(name || 'grievance').toLowerCase()] || SOURCES.grievance;

// Same sentinel tenantFilter uses. A missing tenant scopes the aggregation to a
// tenant_id that cannot exist, so it returns nothing rather than every tenant's
// posts. Cross-tenant leakage here would put one client's grievances into another
// client's campaign.
const NO_TENANT = '__NO_TENANT__';

// Stances worth building a campaign around. `unrelated` and a missing stance carry
// no signal about the client, and campaigning on them would be noise.
const CAMPAIGNABLE_STANCES = [
  'anti_client', 'anti_client_indirect', 'pro_client', 'pro_client_indirect',
];

const DEFAULT_DAYS = 30;
const DEFAULT_TOP_N = 8;
// Below this a "topic" is a handful of posts — a coincidence, not an issue. Ten is
// deliberately low enough for a small constituency and high enough that one angry
// thread does not become a campaign.
const DEFAULT_MIN_POSTS = 10;
// Below this share of classified posts, grouping on the campaign taxonomy would rank a
// biased sample — whichever posts the backfill happened to reach first.
const MIN_TOPIC_COVERAGE = Number(process.env.RAG_MIN_TOPIC_COVERAGE || 0.5);

const clampInt = (v, min, max, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

/**
 * Build the $match stage.
 *
 * Every filter the spec requires is applied here, before any grouping: tenant,
 * constituency, date window, and a classified-and-campaignable stance.
 */
const buildMatch = ({ tenantId, constituency, since, until, stances, source = 'grievance', topicField = null }) => {
  const S = sourceFor(source);
  const field = topicField || S.topic;
  const match = {
    // Fails closed — see NO_TENANT above.
    tenant_id: tenantId || NO_TENANT,
    [S.date]: { $gte: since, ...(until ? { $lte: until } : {}) },
    ...S.live,
    // Unclassified posts (topic null) are excluded rather than bucketed: they would
    // otherwise form a giant "null" group that looks like the biggest issue.
    [field]: { $nin: [null, ''] },
    [S.stance]: { $in: stances },
  };
  // Constituency is optional — a tenant-wide campaign is legitimate — but when it is
  // supplied it is mandatory, never a soft preference. Resolved location lives under
  // detected_location, the same shape Grievance and NewsArticle use; Content carries
  // no flat `constituency` field and matching on one would silently return nothing.
  if (constituency) match['detected_location.constituency'] = constituency;
  return match;
};

/**
 * The significant issues in a window, ranked.
 *
 * @param {object}   opts
 * @param {string}   opts.tenantId          REQUIRED — absent fails closed
 * @param {string}   [opts.constituency]    optional hard filter
 * @param {number}   [opts.days=30]         window size (7 / 30 / 90)
 * @param {Date}     [opts.until]           window end, defaults to now
 * @param {number}   [opts.topN=8]          how many topics to return
 * @param {number}   [opts.minPosts=10]     ignore topics thinner than this
 * @param {string[]} [opts.stances]         override the campaignable stance list
 * @returns {Promise<{window:object, totals:object, topics:object[]}>}
 */
const getSignificantTopics = async ({
  tenantId,
  constituency = null,
  days = DEFAULT_DAYS,
  until = null,
  topN = DEFAULT_TOP_N,
  minPosts = DEFAULT_MIN_POSTS,
  stances = CAMPAIGNABLE_STANCES,
  source = 'grievance',
} = {}) => {
  const S = sourceFor(source);
  const Model = S.model();
  if (!tenantId) {
    // Loud, because this is a wiring bug rather than an empty result — the
    // aggregation below would return nothing anyway, but silence would hide why.
    console.warn('[campaignTopics] called without tenantId — failing closed (no data)');
  }

  const windowDays = clampInt(days, 1, 365, DEFAULT_DAYS);
  const end = until ? new Date(until) : new Date();
  const since = new Date(end.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const limit = clampInt(topN, 1, 50, DEFAULT_TOP_N);
  const floor = clampInt(minPosts, 1, 10000, DEFAULT_MIN_POSTS);

  /**
   * Which field to group on.
   *
   * A partially-backfilled corpus must not mix taxonomies: grouping on
   * `$ifNull(topic, grievance_type)` would return "Elections & Politics" next to
   * "Normal", two different vocabularies in one ranked list, and the shares would be
   * meaningless. So the choice is all-or-nothing and made from measured coverage.
   *
   * Below the threshold the coarse label is still better than a list built from the
   * handful of posts that happen to have been classified so far.
   */
  const coverageFilter = {
    tenant_id: tenantId || NO_TENANT,
    [S.date]: { $gte: since, $lte: end },
    ...S.live,
  };
  const inWindow = await Model.countDocuments(coverageFilter);
  const withTopic = inWindow
    ? await Model.countDocuments({ ...coverageFilter, [S.topic]: { $nin: [null, ''] } })
    : 0;
  const coverage = inWindow ? withTopic / inWindow : 0;
  const useFallback = !!S.topicFallback && coverage < MIN_TOPIC_COVERAGE;
  const topicField = useFallback ? S.topicFallback : S.topic;
  if (useFallback) {
    console.warn(`[campaignTopics] only ${(coverage * 100).toFixed(0)}% of ${inWindow} posts have a campaign topic — grouping on ${S.topicFallback}. Run scripts/backfill-grievance-topics.js.`);
  }

  const match = buildMatch({ tenantId, constituency, since, until: end, stances, source, topicField });

  // Everything below runs in the database. Counts, stance splits and platform
  // splits are all $group work — the LLM is never asked to count anything.
  const rows = await Model.aggregate([
    { $match: match },
    {
      $group: {
        _id: `$${topicField}`,
        posts: { $sum: 1 },
        // The counter/amplify decision is made from these, not from raw sentiment:
        // "negative about us" and "positive about them" are different campaigns.
        anti: { $sum: { $cond: [{ $in: [`$${S.stance}`, ['anti_client', 'anti_client_indirect']] }, 1, 0] } },
        pro: { $sum: { $cond: [{ $in: [`$${S.stance}`, ['pro_client', 'pro_client_indirect']] }, 1, 0] } },
        opposition_benefit: { $sum: { $cond: [{ $eq: [`$${S.beneficiary}`, 'opposition'] }, 1, 0] } },
        platforms: { $addToSet: '$platform' },
        grievance_types: { $addToSet: `$${S.subtype}` },
        latest_at: { $max: `$${S.date}` },
        earliest_at: { $min: `$${S.date}` },
        // Kept so Stage B (RAG retrieval) and the final campaign can cite sources.
        // Capped hard — a 4,000-post topic must not drag 4,000 ids through memory.
        sample_ids: { $push: '$id' },
      },
    },
    { $match: { posts: { $gte: floor } } },
    { $sort: { posts: -1 } },
    { $limit: limit },
    {
      $project: {
        _id: 0,
        topic: '$_id',
        posts: 1, anti: 1, pro: 1, opposition_benefit: 1,
        platforms: 1, grievance_types: 1, latest_at: 1, earliest_at: 1,
        sample_ids: { $slice: ['$sample_ids', 50] },
      },
    },
  ]);

  // One extra count for the denominator, so the caller can say "4,000 of 20,000".
  const totalInWindow = await Model.countDocuments({
    tenant_id: tenantId || NO_TENANT,
    [S.date]: { $gte: since, $lte: end },
    ...S.live,
    ...(constituency ? { 'detected_location.constituency': constituency } : {}),
  });

  const topics = rows.map((r) => ({
    ...r,
    platforms: (r.platforms || []).filter(Boolean),
    grievance_types: (r.grievance_types || []).filter(Boolean),
    // The routing decision, computed from counts rather than asked of the model.
    // A topic where criticism outweighs praise needs answering; the reverse is
    // worth amplifying. Ties default to 'counter' — an unanswered criticism costs
    // more than a missed opportunity to boast.
    intent: r.anti >= r.pro ? 'counter' : 'amplify',
    // Share of the classified, campaignable posts in this window.
    share: totalInWindow ? Number((r.posts / totalInWindow).toFixed(4)) : 0,
  }));

  return {
    window: { days: windowDays, since, until: end, constituency: constituency || null },
    // What the grouping was actually built from, so a caller can say so rather than
    // implying campaign-taxonomy quality from a coarse fallback.
    grouping: {
      field: topicField,
      taxonomy: useFallback ? 'grievance_type (fallback)' : 'campaign topic',
      coverage: Number(coverage.toFixed(3)),
    },
    totals: {
      posts_in_window: totalInWindow,
      topics_found: topics.length,
      posts_in_topics: topics.reduce((n, t) => n + t.posts, 0),
    },
    topics,
  };
};

/**
 * Validate a caller-supplied topic against the taxonomy.
 *
 * Used by the retrieval stage so a topic arriving over HTTP cannot become an
 * arbitrary query value.
 */
const isKnownTopic = (t) => !!normalizeCampaignTopic(t);

module.exports = {
  getSignificantTopics,
  isKnownTopic,
  buildMatch,
  CAMPAIGNABLE_STANCES,
  CAMPAIGN_TOPICS,
  NO_TENANT,
  DEFAULT_DAYS,
  DEFAULT_TOP_N,
  DEFAULT_MIN_POSTS,
};
