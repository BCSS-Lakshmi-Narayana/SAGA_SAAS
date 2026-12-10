/**
 * leaderPopularityController
 * ─────────────────────────────────────────────────────────────────────────────
 * "Constituency Leader Popularity" — per assembly seat, who is being discussed
 * and whether that discussion helps or hurts them. Spans Mentions, Alerts and
 * News in one view. The Constituency War Room controller next door covers
 * Grievances only, and scores the seat on its own merits rather than breaking
 * it down per person.
 *
 * PORTED FROM the Karnataka clone (tracker T2.6). Three things changed on the
 * way in, and each one is a correctness change, not a style change:
 *
 *   1. THE ROSTER IS PER-TENANT DATA. The clone built one global name index at
 *      module load from config/politicalEntities. One global roster is the
 *      single thing that made that app un-tenantable, and check-stance-writers
 *      RULE C now fails the build on it. The index here is built per tenant
 *      from getEngine() and memoised against the engine OBJECT, so a roster
 *      re-import hands back a new engine and the stale index goes with it.
 *
 *   2. FIELD NAMES ARE MT's (tracker D1). `client_sentiment`, not
 *      `target_sentiment`; `target_entity_canonical`, not `sentiment_target`.
 *      Alerts and News carry ONLY the canonical field in this schema, so the
 *      clone's two-field fallback applies to Grievances alone.
 *
 *   3. EVERY READ IS TENANT-SCOPED, INCLUDING INSIDE $unionWith. A $unionWith
 *      sub-pipeline does NOT inherit the outer $match — without its own
 *      tenant_id it would pull every tenant's alerts and news into one
 *      tenant's leaderboard. The cache key carries the tenant for the same
 *      reason: this response is tenant data, and a shared key would serve it
 *      to the next tenant that asked.
 *
 * THE CRITICAL STEP — align sentiment to the PERSON, not the client
 * ───────────────────────────────────────────────────────────────
 * Every stored verdict is CLIENT-relative: positive means good for this
 * tenant's client, not "flattering to whoever is named" — THE ONE RULE. A post
 * attacking an opposition leader is CLIENT-positive. Rendered as-is under that
 * leader's name it would show as "positive sentiment for them", inverting the
 * meaning of every opposition row. `alignToPerson` (services/stance/labels.js,
 * where RULE 1 keeps it) flips client-relative onto person-relative for anyone
 * the roster marks `alignment: 'opposition'` before it is ever displayed.
 *
 * ENTITY RESOLUTION — one text field, three shapes
 * ─────────────────────────────────────────────────
 * `target_entity` is written by the stance pipeline but is not one consistent
 * shape across collections or across time: usually a canonical name, sometimes
 * a roster key, sometimes a placeholder meaning "no target". `resolveEntity`
 * tries the engine's own key resolver, then a normalised name+alias index,
 * then keeps the leftover as off-roster free text — displayed, but with no
 * alignment to flip and no roster priority, so it can never outrank a
 * recognised leader.
 *
 * TWO GUARDS, BOTH FROM RUNNING AGAINST REAL DATA
 * ───────────────────────────────────────────────
 *   1. Placeholder names. The pipeline's own fallback is the literal string
 *      "none" when no target was found; PLACEHOLDER_RE also rejects "n/a",
 *      "unknown", "null", and HAS_LETTER_RE rejects digit/symbol-only strings,
 *      so junk can never rank as a "leader".
 *   2. Highlight floor. "Most negative in this seat" needs more evidence than
 *      a bare listing — 3 mentions at 100% negative should not outrank 264 at
 *      39%. The highlight floor gates the best/worst chips separately from the
 *      listing floor (which gates the list, and is the UI's "min mentions").
 *      If nobody clears it in a quiet seat it falls back to the listed set, so
 *      the seat shows something rather than blanks.
 *
 * ROUTE ORDERING: mounted in constituencyIntelligenceRoutes.js BEFORE the
 * generic `/:constituency` route, or "leader-popularity" is captured as a
 * constituency name and this handler is never reached.
 */

const Grievance = require('../models/Grievance');
const Alert = require('../models/Alert');
const NewsArticle = require('../models/NewsArticle');
const cacheService = require('../services/cacheService');
const { withTenant } = require('../utils/tenantFilter');
const { getEngine } = require('../services/stance/tenantEngineContext');
const { alignToPerson, normalizeSentiment } = require('../services/stance/labels');

const CACHE_TTL = 60;
const LISTING_FLOOR_DEFAULT = Number(process.env.LEADER_POPULARITY_LISTING_FLOOR || 3);
const HIGHLIGHT_FLOOR_DEFAULT = Number(process.env.LEADER_POPULARITY_HIGHLIGHT_FLOOR || 10);
const HIGH_NEG_PCT = Number(process.env.LEADER_POPULARITY_HIGH_NEG_PCT || 50);

/** Stored sentiments worth counting. 'moderate' is the retired 'neutral' (D1b) — read, never written. */
const COUNTED_SENTIMENTS = ['positive', 'negative', 'neutral', 'moderate'];
const VALID_SENTIMENT_PARAMS = new Set(COUNTED_SENTIMENTS);
/** A stored 'neutral' may be either spelling, so a neutral filter must match both. */
const sentimentValue = (s) => (s === 'neutral' ? { $in: ['neutral', 'moderate'] } : s);

/* ─── entity resolution, per tenant ────────────────────────────────────── */

const PLACEHOLDER_RE = /^(none|n\/?a|unknown|null|undefined|-|—|other)$/i;
// Any script's letters count, so a Telugu- or Devanagari-only name is not rejected as "no letters".
const HAS_LETTER_RE = /\p{L}/u;

/**
 * "Dr. Raman Singh", "dr raman singh" and "Dr Raman Singh" are one string three
 * ways. Stripping periods and collapsing whitespace before indexing AND before
 * lookup means a roster only has to carry one punctuation variant per name.
 */
const normalizeNameForLookup = (v) =>
  String(v || '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();

/**
 * Exact-match index over canonical name AND every registered alias — not
 * canonical alone. `target_entity` holds whichever form the pipeline resolved,
 * and in the clone indexing canonical only split one leader's numbers across
 * two rows the first time it ran against real data.
 *
 * Memoised against the engine object, not the tenant id: engines are rebuilt on
 * a roster change (5-min TTL), and keying on the object means a rebuilt roster
 * cannot be read through a stale index. A WeakMap lets the old index be
 * collected with the old engine.
 */
const nameIndexCache = new WeakMap();

const nameIndexFor = (engine) => {
  const cached = nameIndexCache.get(engine);
  if (cached) return cached;
  const index = new Map();
  for (const ent of engine.entityList || []) {
    if (!ent) continue;
    if (ent.canonical) index.set(normalizeNameForLookup(ent.canonical), ent.key);
    for (const alias of ent.aliases || []) {
      const norm = normalizeNameForLookup(alias);
      // First writer wins: a canonical name must not be shadowed by someone else's alias.
      if (norm && !index.has(norm)) index.set(norm, ent.key);
    }
  }
  nameIndexCache.set(engine, index);
  return index;
};

const asDisplay = (engine, key) => {
  const ent = engine.entities[key] || {};
  return {
    key,
    name: ent.canonical || key,
    alignment: ent.alignment || 'unknown',
    priority: Number.isFinite(ent.priority) ? ent.priority : 0,
    type: ent.type || 'unknown',
  };
};

/**
 * One raw `target_entity` value → a display entity, or null if it is a
 * placeholder, empty, or has no letters. Off-roster text is never dropped: it
 * comes back `key: null, alignment: 'unknown'` so it can still be shown, just
 * without a flip and without ranking above a recognised leader.
 */
const resolveEntity = (engine, raw) => {
  const val = String(raw || '').trim();
  if (!val || PLACEHOLDER_RE.test(val) || !HAS_LETTER_RE.test(val)) return null;

  // A stored value may be a key already ("bjp"), a key-shaped name, or a name.
  const key = engine.resolveEntityKey(val)
    || engine.resolveEntityKey(val.toLowerCase().replace(/\s+/g, '-'));
  if (key && engine.entities[key]) return asDisplay(engine, key);

  const byName = nameIndexFor(engine).get(normalizeNameForLookup(val));
  if (byName && engine.entities[byName]) return asDisplay(engine, byName);

  return { key: null, name: val, alignment: 'unknown', priority: 0, type: 'unknown' };
};

/**
 * Every raw string a stored record might carry for one resolved roster key —
 * the key, its canonical name and every registered alias (the same list
 * nameIndexFor indexes). Used to find the records behind a leaderboard number.
 */
const rawAliasesForKey = (engine, key) => {
  const ent = engine.entities[key];
  if (!ent) return [key];
  return [...new Set([key, ent.canonical, ...(ent.aliases || [])].filter(Boolean))];
};

/* ─── query helpers ────────────────────────────────────────────────────── */

const dateRange = ({ days, from, to } = {}) => {
  if (from && to) {
    const toDate = new Date(to);
    toDate.setHours(23, 59, 59, 999);
    return { $gte: new Date(from), $lte: toDate };
  }
  const windowDays = Number(days);
  if (Number.isFinite(windowDays) && windowDays > 0) {
    return { $gte: new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000) };
  }
  return null;
};

const sanitizeSentiment = (v) => (VALID_SENTIMENT_PARAMS.has(v) ? normalizeSentiment(v) : undefined);
const escapeRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactRe = (v) => new RegExp(`^${escapeRe(v)}$`, 'i');

/**
 * Mentions, Alerts and News unioned into one {constituency, entity_raw,
 * sentiment} shape, grouped to counts. Cheap — the cardinality is small even
 * over a whole corpus, because it groups before anything leaves the database.
 *
 * Each sub-pipeline repeats the tenant filter: $unionWith does NOT inherit the
 * outer $match, so leaving it off would union another tenant's rows in.
 */
const rawCounts = async (req, range) => {
  const dc = (field) => (range ? { [field]: range } : {});

  return Grievance.aggregate([
    {
      $match: withTenant(req, {
        is_active: true,
        'detected_location.constituency': { $nin: [null, ''] },
        'analysis.client_sentiment': { $in: COUNTED_SENTIMENTS },
        ...dc('post_date'),
      }),
    },
    {
      $project: {
        constituency: '$detected_location.constituency',
        entity_raw: { $ifNull: ['$analysis.target_entity_canonical', '$analysis.target_entity'] },
        sentiment: '$analysis.client_sentiment',
      },
    },
    {
      $unionWith: {
        coll: 'alerts',
        pipeline: [
          {
            $match: withTenant(req, {
              'detected_location.constituency': { $nin: [null, ''] },
              'llm_analysis.client_sentiment': { $in: COUNTED_SENTIMENTS },
              ...dc('published_at'),
            }),
          },
          {
            $project: {
              constituency: '$detected_location.constituency',
              entity_raw: '$llm_analysis.target_entity_canonical',
              sentiment: '$llm_analysis.client_sentiment',
            },
          },
        ],
      },
    },
    {
      $unionWith: {
        coll: 'newsarticles',
        pipeline: [
          {
            $match: withTenant(req, {
              'detected_location.constituency': { $nin: [null, ''] },
              client_sentiment: { $in: COUNTED_SENTIMENTS },
              ...dc('scraped_at'),
            }),
          },
          {
            $project: {
              constituency: '$detected_location.constituency',
              entity_raw: '$target_entity_canonical',
              sentiment: '$client_sentiment',
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: { constituency: '$constituency', entity_raw: '$entity_raw', sentiment: '$sentiment' },
        count: { $sum: 1 },
      },
    },
  ]).allowDiskUse(true);
};

/** Resolve, flip to person-relative, then re-aggregate into per-seat, per-leader stats. */
const buildLeaderboard = (engine, rows) => {
  const byConstituency = new Map();

  for (const row of rows) {
    const { constituency, entity_raw: entityRaw, sentiment } = row._id;
    const count = row.count;
    const resolved = resolveEntity(engine, entityRaw);
    if (!resolved) continue;

    const aligned = alignToPerson(sentiment, resolved.alignment);
    // Off-roster names group on their own text; two spellings stay two rows, which
    // is honest — nothing on the roster says they are the same person.
    const groupKey = resolved.key || `free:${resolved.name.toLowerCase()}`;

    if (!byConstituency.has(constituency)) byConstituency.set(constituency, new Map());
    const leaders = byConstituency.get(constituency);
    if (!leaders.has(groupKey)) {
      leaders.set(groupKey, {
        key: resolved.key,
        name: resolved.name,
        alignment: resolved.alignment,
        priority: resolved.priority,
        type: resolved.type,
        total: 0, pos: 0, neg: 0, neu: 0,
      });
    }
    const l = leaders.get(groupKey);
    l.total += count;
    if (aligned === 'positive') l.pos += count;
    else if (aligned === 'negative') l.neg += count;
    else l.neu += count;
  }

  return byConstituency;
};

const withNegPct = (l) => ({ ...l, neg_pct: l.total > 0 ? Math.round((l.neg / l.total) * 1000) / 10 : 0 });

/* ─── GET /constituency-intel/leader-popularity ────────────────────────── */

const getLeaderPopularity = async (req, res) => {
  try {
    const { constituency, search, sort = 'most_discussed', days, from, to } = req.query;
    const minMentions = Math.max(0, parseInt(req.query.min_mentions, 10) || LISTING_FLOOR_DEFAULT);
    const range = dateRange({ days, from, to });

    // The roster decides who is opposition, so it decides which way sentiment
    // reads. getEngine() throws without a tenant in scope rather than guessing.
    const engine = await getEngine();

    const scopeKey = req.scope?.canSeeAll
      ? 'all'
      : [...(req.scope?.constituencyKeys || [])].sort().join(',');
    // tenant= first: this is tenant data, and a key without it would serve one
    // tenant's leaderboard to the next tenant that asked for the same window.
    const cacheKey = `leader-popularity:v1:tenant=${req.tenantId}:${JSON.stringify({
      constituency: constituency || '',
      search: search || '',
      sort,
      minMentions,
      range: range ? [range.$gte, range.$lte] : null,
      scope: scopeKey,
    })}`;
    const cached = await cacheService.get(cacheKey);
    if (cached) return res.status(200).json(cached);

    const rows = await rawCounts(req, range);
    const byConstituency = buildLeaderboard(engine, rows);

    let seats = [...byConstituency.entries()].map(([seatName, leaders]) => ({ seatName, leaders }));

    // RBAC scope — a constituency-scoped MLA/MP sees only their own seat(s).
    if (req.scope && !req.scope.canSeeAll) {
      const { normalizeConstituencyKey } = require('../services/mlaReferenceService');
      const allowed = req.scope.constituencyKeys || new Set();
      seats = seats.filter((s) => allowed.has(normalizeConstituencyKey(s.seatName)));
    }

    if (constituency && constituency !== 'all') {
      const needle = String(constituency).toLowerCase();
      seats = seats.filter((s) => s.seatName.toLowerCase() === needle);
    }
    if (search && search.trim()) {
      const needle = search.trim().toLowerCase();
      seats = seats.filter((s) =>
        s.seatName.toLowerCase().includes(needle)
        || [...s.leaders.values()].some((l) => l.name.toLowerCase().includes(needle)));
    }

    const payload = seats.map(({ seatName, leaders }) => {
      const listed = [...leaders.values()]
        .filter((l) => l.total >= minMentions)
        .map(withNegPct)
        .sort((a, b) => b.total - a.total || b.priority - a.priority);

      const totalMentions = [...leaders.values()].reduce((s, l) => s + l.total, 0);

      // Best/worst need more evidence than a bare listing; fall back to the
      // listed set so a quiet seat shows something instead of blanks.
      const highlightPool = listed.filter((l) => l.total >= HIGHLIGHT_FLOOR_DEFAULT);
      const forHighlight = highlightPool.length ? highlightPool : listed;

      const top = listed[0] || null;
      const best = forHighlight.length ? forHighlight.reduce((a, b) => (b.neg_pct < a.neg_pct ? b : a)) : null;
      const worst = forHighlight.length ? forHighlight.reduce((a, b) => (b.neg_pct > a.neg_pct ? b : a)) : null;

      return {
        constituency: seatName,
        total_mentions: totalMentions,
        leader_count: leaders.size,
        top: top && { name: top.name, total: top.total },
        best: best && { name: best.name, neg_pct: best.neg_pct },
        worst: worst && { name: worst.name, neg_pct: worst.neg_pct },
        leaders: listed.map((l) => ({
          key: l.key,
          name: l.name,
          alignment: l.alignment,
          type: l.type,
          total: l.total,
          positive: l.pos,
          negative: l.neg,
          neutral: l.neu,
          neg_pct: l.neg_pct,
          high_neg: l.neg_pct >= HIGH_NEG_PCT,
        })),
      };
    });

    const sorters = {
      most_discussed: (a, b) => b.total_mentions - a.total_mentions,
      most_negative: (a, b) => (b.worst?.neg_pct || 0) - (a.worst?.neg_pct || 0),
      alphabetical: (a, b) => a.constituency.localeCompare(b.constituency),
    };
    payload.sort(sorters[sort] || sorters.most_discussed);

    const response = {
      sentiment_basis: 'aligned_to_person',
      listing_floor: minMentions,
      highlight_floor: HIGHLIGHT_FLOOR_DEFAULT,
      total_placed_mentions: payload.reduce((s, c) => s + c.total_mentions, 0),
      constituency_count: payload.length,
      constituencies: payload,
    };

    await cacheService.set(cacheKey, response, CACHE_TTL);
    return res.status(200).json(response);
  } catch (error) {
    console.error('[leaderPopularityController] getLeaderPopularity failed:', error);
    return res.status(500).json({ message: 'Failed to load constituency leader popularity', detail: error.message });
  }
};

/* ─── GET /constituency-intel/leader-popularity/posts — drill-down ─────── */

const getLeaderPopularityPosts = async (req, res) => {
  try {
    const { constituency, entity_key: entityKey, entity_name: entityName, days, from, to } = req.query;
    const sentiment = sanitizeSentiment(req.query.sentiment);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    // The same window the card was computed under, or clicking a "last 30 days"
    // number would show all-time records underneath it.
    const range = dateRange({ days, from, to });

    if (!constituency) return res.status(400).json({ message: 'constituency is required' });
    if (!entityKey && !entityName) return res.status(400).json({ message: 'entity_key or entity_name is required' });

    const engine = await getEngine();

    if (req.scope && !req.scope.canSeeAll) {
      const { normalizeConstituencyKey } = require('../services/mlaReferenceService');
      const allowed = req.scope.constituencyKeys || new Set();
      if (!allowed.has(normalizeConstituencyKey(constituency))) {
        return res.status(403).json({ message: 'This constituency is outside your assigned scope' });
      }
    }

    // Every raw string a record for this entity could carry. Off-roster
    // entities (no key) match on their display name alone.
    const aliases = entityKey ? rawAliasesForKey(engine, entityKey) : [String(entityName)];
    const aliasRegexes = aliases.map(exactRe);
    const constituencyRe = exactRe(constituency);

    // The card shows PERSON-aligned sentiment. `sentiment` on this request is
    // that aligned value — for an opposition figure it must be turned back into
    // the stored client-relative value before it can filter the database, or
    // "negative about an opposition leader" would query stored negative and
    // return records that are in fact positive for them. alignToPerson is its
    // own inverse, so the same call does both directions. Each returned record
    // is aligned forward again below, so the drill-down always agrees with the
    // card that opened it.
    const alignment = entityKey
      ? (engine.entities[entityKey] || {}).alignment || 'unknown'
      : (resolveEntity(engine, entityName) || {}).alignment || 'unknown';
    const rawSentimentFilter = sentiment ? alignToPerson(sentiment, alignment) : undefined;

    // Mirrors rawCounts' $ifNull EXACTLY: prefer the canonical field, and only
    // consult the fallback when canonical is absent. A plain $or across both
    // fields independently over-matched by 38 rows in the clone — records whose
    // canonical resolved to someone else but whose fallback text happened to
    // carry an alias of the leader being counted.
    const gMatch = withTenant(req, {
      is_active: true,
      'detected_location.constituency': constituencyRe,
      $or: [
        { 'analysis.target_entity_canonical': { $in: aliasRegexes } },
        {
          'analysis.target_entity_canonical': { $in: [null, ''] },
          'analysis.target_entity': { $in: aliasRegexes },
        },
      ],
      ...(rawSentimentFilter ? { 'analysis.client_sentiment': sentimentValue(rawSentimentFilter) } : {}),
      ...(range ? { post_date: range } : {}),
    });
    const aMatch = withTenant(req, {
      'detected_location.constituency': constituencyRe,
      'llm_analysis.target_entity_canonical': { $in: aliasRegexes },
      ...(rawSentimentFilter ? { 'llm_analysis.client_sentiment': sentimentValue(rawSentimentFilter) } : {}),
      ...(range ? { published_at: range } : {}),
    });
    const nMatch = withTenant(req, {
      'detected_location.constituency': constituencyRe,
      target_entity_canonical: { $in: aliasRegexes },
      ...(rawSentimentFilter ? { client_sentiment: sentimentValue(rawSentimentFilter) } : {}),
      ...(range ? { scraped_at: range } : {}),
    });

    // FETCH_CAP bounds how many rows per surface are pulled into the in-memory
    // merge below. A principal in his own seat runs past 5,000 mentions, and
    // merging a full result set across three collections in Node on every click
    // would not scale. `total` is a real count, not this cap, so the UI can say
    // "5,047" honestly even though paging stops once FETCH_CAP*3 are browsed.
    const FETCH_CAP = 300;

    const [gTotal, aTotal, nTotal, gRows, aRows, nRows] = await Promise.all([
      Grievance.countDocuments(gMatch),
      Alert.countDocuments(aMatch),
      NewsArticle.countDocuments(nMatch),
      Grievance.find(gMatch)
        .select('id content.text platform post_date analysis.client_sentiment posted_by.handle tweet_url')
        .sort({ post_date: -1 }).limit(FETCH_CAP).lean(),
      Alert.find(aMatch)
        .select('id title description platform published_at llm_analysis.client_sentiment author content_url')
        .sort({ published_at: -1 }).limit(FETCH_CAP).lean(),
      NewsArticle.find(nMatch)
        .select('title title_english summary source_name source_url scraped_at client_sentiment')
        .sort({ scraped_at: -1 }).limit(FETCH_CAP).lean(),
    ]);
    const total = gTotal + aTotal + nTotal;
    const fetched = gRows.length + aRows.length + nRows.length;

    const merged = [
      ...gRows.map((g) => ({
        surface: 'mention', id: g.id, text: g.content?.text || '', platform: g.platform,
        date: g.post_date, sentiment: alignToPerson(g.analysis?.client_sentiment, alignment),
        url: g.tweet_url || null, author: g.posted_by?.handle || null,
      })),
      ...aRows.map((a) => ({
        surface: 'alert', id: a.id, text: a.title || a.description || '', platform: a.platform,
        date: a.published_at, sentiment: alignToPerson(a.llm_analysis?.client_sentiment, alignment),
        url: a.content_url || null, author: a.author || null,
      })),
      ...nRows.map((n) => ({
        surface: 'news', id: String(n._id), text: n.title_english || n.title || '', platform: n.source_name,
        date: n.scraped_at, sentiment: alignToPerson(n.client_sentiment, alignment),
        url: n.source_url || null, author: n.source_name || null,
      })),
    ].sort((x, y) => new Date(y.date) - new Date(x.date));

    const start = (page - 1) * limit;
    const pagePosts = merged.slice(start, start + limit);

    return res.status(200).json({
      constituency,
      entity_key: entityKey || null,
      entity_name: entityName || null,
      sentiment_basis: 'aligned_to_person',
      total,
      browsable: fetched < total ? fetched : total,
      page,
      limit,
      has_more: start + limit < Math.min(fetched, total),
      posts: pagePosts,
    });
  } catch (error) {
    console.error('[leaderPopularityController] getLeaderPopularityPosts failed:', error);
    return res.status(500).json({ message: 'Failed to load posts for this leader', detail: error.message });
  }
};

module.exports = {
  getLeaderPopularity,
  getLeaderPopularityPosts,
  // exported for tests
  resolveEntity,
  rawAliasesForKey,
  buildLeaderboard,
  nameIndexFor,
  dateRange,
};
