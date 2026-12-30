/**
 * briefController — the principal's intelligence brief.
 * ─────────────────────────────────────────────────────────────────────────────────────
 * GET /api/brief?days=30            rolling window
 * GET /api/brief?from=&to=          explicit range, for an exported report
 *     &leader=<canonical name>      focus every figure on one leader
 *     &handle=<handle>              focus on one author handle
 *
 * ONE call that reduces every module to its outcome, then does the thing no single
 * module can do alone: cross-reads them.
 *
 * PORTED FROM: clone controllers/cmDashboardController.js (1,958 lines).
 *
 * ═══ WHAT CHANGED IN THE PORT ════════════════════════════════════════════════════════
 *
 * 1. DATA ACCESS. The clone did `mongoose.connection.db` then
 *    `scopedCollection(db, 'grievances')` — 11 call sites. Both halves are wrong here:
 *      · wrong DATABASE — we are database-per-tenant and every request already carries
 *        the tenant's connection; `mongoose.connection.db` is the default one;
 *      · wrong MECHANISM — the clone isolates by a `vertical` FIELD inside one shared
 *        database. `scopedCollection` adds a filter that means nothing to us.
 *    Here: plain models (which follow the tenant via AsyncLocalStorage) plus
 *    `withTenant(req, …)`, which fails CLOSED on a missing tenant.
 *
 * 2. VOICE. The clone built its own-voice handle sets at module scope from three JSON
 *    files and one client's `politicalData` — one client's accounts serving every tenant
 *    for the life of the process. See services/brief/voiceRegistry.js.
 *
 * 3. LABELS. Every verdict word comes from services/stance/labels.js. Nothing here
 *    re-derives a label from a stance string, and nothing reads `generic_sentiment` as a
 *    client verdict. The clone had its own PRO/ANTI sets inline, which is how a report
 *    ends up disagreeing with the screen that generated it.
 *
 * 4. PRINCIPAL. The clone is "the CM's command screen" and assumes the client holds
 *    office. Ours is a LEADER brief: the principal is whoever the tenant configured, and
 *    `client_in_power` decides whether an administration's channels exist at all.
 *
 * ═══ THE CORRECTIONS THAT MAKE THE NUMBERS HONEST ════════════════════════════════════
 * Carried over from the clone, which wrote each one after a real misreading:
 *
 *   1. OWN PUBLISHING IS NOT SENTIMENT. Headline figures count ORGANIC voices only.
 *   2. SMALL SAMPLES GET NO TRENDS. A topic needs volume in BOTH windows before a change
 *      is claimed, and the issue floor is proportional to volume rather than a hardcoded
 *      10 — which silently empties the panel for a low-volume tenant.
 *   3. UNUSED WORKFLOWS ARE REPORTED AS UNUSED, not presented as a backlog, and a module
 *      that does not exist here is reported as unavailable rather than as a zero.
 *   4. BASELINE HONESTY. When monitoring began part-way through the previous window, a
 *      period-on-period percentage reports when collection started, not what the public
 *      did. It is flagged instead of printed.
 *   5. GEOGRAPHY COMES FROM NEWS. A district is present on far more news rows than social
 *      ones, so the location panel leads with press coverage.
 */

const Grievance = require('../models/Grievance');
const NewsArticle = require('../models/NewsArticle');
const Alert = require('../models/Alert');
const Content = require('../models/Content');
const Event = require('../models/Event');
const CampaignSuggestion = require('../models/CampaignSuggestion');
const POI = require('../models/POI');
const Comment = require('../models/Comment');
const EngagerAnalysis = require('../models/EngagerAnalysis');

const { withTenant } = require('../utils/tenantFilter');
const { getEngine } = require('../services/stance/tenantEngineContext');
const { classifierFor, registryStats } = require('../services/brief/voiceRegistry');
const { ourPartyEntity, partyTagTest } = require('../services/brief/ourParty');
const { adviseAll, adviceStats, ENABLED: ADVICE_ENABLED } = require('../services/recommendationAdviceService');
const { buildRecommendations, tokenise } = require('../services/brief/recommendations');
const {
  getGrievanceStance, getNewsStance, getAlertStance, LABELS, isSided,
} = require('../services/stance/labels');

/* ════════════════════════════════════════════════════════════════════════════════════
 * Pure helpers. No tenant state, no module-level mutable anything — the leak class this
 * whole port exists to remove.
 * ════════════════════════════════════════════════════════════════════════════════════ */

/** IST offset. Evidence links carry a calendar day and the lists read it as IST. */
const IST_MS = 330 * 60000;

const MAX_DAYS = 365;
const DEFAULT_DAYS = 30;

/**
 * How many rows a figure needs before it is presented as a finding rather than noise.
 * Reported in the payload so the UI can say so instead of hiding the reason.
 */
const MIN_CONFIDENT = 40;

/** Engagement below this is not "spreading", it is one person and their friends. */
const ENGAGEMENT_FLOOR = 10;

/**
 * A previous window holding less than this share of the current one's volume means
 * collection was still ramping up, not that behaviour changed. Reported, never printed
 * as a percentage.
 */
const BASELINE_RATIO = 0.25;

/**
 * Posts carried per issue so a row can be expanded in place. Three is enough to see what
 * the issue actually is; more turns an expandable row into a second feed.
 */
const ISSUE_POSTS = 3;

/**
 * Quotes carried per issue in `issue_quotes` — the sharpest criticism, so a reader can
 * see WHAT is being said and not only that the number moved.
 */
const QUOTES_PER_ISSUE = 3;

/**
 * Issue tracking slices the window in half and compares the halves.
 *
 * MIN_PER_HALF counts rows that TOOK A SIDE in each half, not rows collected. A topic
 * with 200 posts of which 4 were scored has no measurable direction, and reporting one
 * from those 4 is how a brief invents a trend.
 */
const MIN_PER_HALF = 5;

/** Net movement at or beyond this many points is a direction; inside it is noise. */
const MOVEMENT_BAND = 10;

const parseDay = (v, endOfDay = false) => {
  if (!v) return null;
  const d = new Date(`${String(v).slice(0, 10)}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Resolve the reporting window.
 *
 * `to` is pushed to the END of its day. A report asked for "1 Oct to 1 Oct" otherwise
 * spans zero seconds and comes back empty, which reads as a quiet day rather than a bad
 * query — the likeliest way a day-by-day export goes silently wrong.
 *
 * The previous window is always the same LENGTH, immediately before, so a comparison is
 * like-for-like however the window was specified.
 */
const resolveWindow = (query = {}) => {
  const qFrom = parseDay(query.from);
  const qTo = parseDay(query.to, true);
  const now = new Date();

  let from; let to; let days; let custom = false;
  if (qFrom && qTo && qTo > qFrom) {
    from = qFrom; to = qTo; custom = true;
    days = Math.max(1, Math.round((to - from) / 86400000));
  } else {
    /**
     * A non-positive `days` is invalid input, not a request for a tiny window.
     *
     * `Math.max(1, -5)` would hand back a ONE-DAY window, so `?days=-5` quietly reports
     * today instead of the five days the caller meant — a narrower window reads as a
     * quiet period. Nonsense input takes the documented default, the same as `0` and a
     * non-numeric value.
     */
    const asked = parseInt(query.days, 10);
    days = Number.isFinite(asked) && asked > 0
      ? Math.min(MAX_DAYS, asked)
      : DEFAULT_DAYS;
    to = now;
    // Snap to the start of that day in IST, so a figure and the list it links to cover
    // the same calendar day.
    const d0 = new Date(now.getTime() - days * 86400000 + IST_MS);
    d0.setUTCHours(0, 0, 0, 0);
    from = new Date(d0.getTime() - IST_MS);
  }
  const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));
  return { from, to, prevFrom, days, custom };
};

const engagementOf = (e) => (
  (e?.likes || 0) + (e?.retweets || 0) + (e?.replies || 0) + (e?.quotes || 0)
);

const dayKey = (d) => {
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return null;
  // IST calendar day, matching the evidence links.
  return new Date(t.getTime() + IST_MS).toISOString().slice(0, 10);
};

/**
 * −100..+100 over the rows that TOOK A SIDE.
 *
 * Neutral and unrelated are excluded from the denominator on purpose: the brief reports
 * support against opposition, so a swing in the neutral pile must not move the figure.
 * Returns null — not 0 — when nobody took a side, because "no opinion expressed" and
 * "evenly split" are different facts and 0 would state the second.
 */
const netScore = (supportive, opposing) => {
  const base = supportive + opposing;
  return base ? Math.round(((supportive - opposing) / base) * 100) : null;
};

/** An empty label tally, so every tally in the payload has the same keys. */
const emptyTally = () => ({
  total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0, inferred: 0,
});

/**
 * Count rows by their resolved label.
 *
 * `reader` is one of labels.js's read-order functions, so the words here are the same
 * words the screen shows. `inferred` counts the rows whose label was guessed from a
 * client sentiment rather than reached by the pipeline — reported separately so a panel
 * can say how much of its own figure is actually measured (RULE 2).
 */
const tally = (rows, reader) => {
  const out = emptyTally();
  for (const r of rows) {
    const { label, inferred } = reader(r);
    out.total += 1;
    if (out[label] === undefined) out[label] = 0;
    out[label] += 1;
    if (inferred) out.inferred += 1;
  }
  out.net = netScore(out.supportive, out.opposing);
  out.took_side = out.supportive + out.opposing;
  out.measured = out.total - out.inferred;
  return out;
};

/**
 * Is a period-on-period comparison meaningful?
 *
 * Two separate reasons it would not be, kept separate because they need different words
 * on screen:
 *   · `low_volume`       — neither window has enough rows for a share to mean anything
 *   · `baseline_building` — the previous window is far thinner than the current one, so
 *                           the change measures when collection started
 */
const comparability = (curTotal, prevTotal, floor = 10) => {
  if (curTotal < floor && prevTotal < floor) {
    return { comparable: false, reason: 'low_volume', floor };
  }
  if (prevTotal > 0 && curTotal > 0 && prevTotal / curTotal < BASELINE_RATIO) {
    return { comparable: false, reason: 'baseline_building', floor };
  }
  if (prevTotal === 0) {
    return { comparable: false, reason: 'no_previous_data', floor };
  }
  return { comparable: true, reason: null, floor };
};

/** Percentage change, only when the comparison is meaningful. */
const changePct = (cur, prev, cmp) => (
  cmp.comparable && prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null
);

/** Top N of a Map<string, object>, by a numeric key. */
const topBy = (map, key, n) => (
  [...map.values()].sort((a, b) => (b[key] || 0) - (a[key] || 0)).slice(0, n)
);

/**
 * Count a collection, reporting "absent" distinctly from "zero".
 *
 * The clone charted a 0 for workflows nobody had configured, which reads as "nothing to
 * do" when the truth is "this was never switched on". A module with no rows AT ALL in any
 * window is reported `configured: false`; a module with history but none in this window
 * is a real zero.
 */
const countModule = async (model, req, label, dateField, window) => {
  if (!model) return { label, available: false, configured: false, total: 0, in_window: 0 };
  try {
    /**
     * TWO counts, and they must be different queries.
     *
     * `ever` is unbounded by date and answers "was this module ever used"; `in_window`
     * answers "was it used in this window". Only the pair can tell a module nobody has
     * switched on from one that is simply quiet this month, which is the distinction
     * correction 3 is about. `countDocuments`, never `estimatedDocumentCount` — the
     * latter reads collection metadata and ignores the tenant filter entirely.
     */
    const inWindowFilter = dateField && window
      ? withTenant(req, { [dateField]: { $gte: window.from, $lte: window.to } })
      : withTenant(req);

    const [inWindow, ever] = await Promise.all([
      model.countDocuments(inWindowFilter),
      model.countDocuments(withTenant(req)),
    ]);
    return {
      label,
      available: true,
      configured: ever > 0,
      total: ever,
      in_window: inWindow,
    };
  } catch (err) {
    // A module whose collection cannot be read is reported as unavailable rather than as
    // a zero — a failed count must never look like an empty one.
    return { label, available: false, configured: false, total: 0, in_window: 0, error: err.message };
  }
};

/* ════════════════════════════════════════════════════════════════════════════════════
 * The brief
 * ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Build the brief payload for one request.
 *
 * SEPARATED FROM THE HANDLER ON PURPOSE. The exported-report endpoints need exactly these
 * rollups, and the one thing they must not do is compute their own: a report that
 * disagrees with the screen it was generated from is the failure this subsystem keeps
 * having. They call this, so the two cannot drift.
 *
 * @param {object} req   an Express request — used for its tenant scope and `query`
 * @param {boolean} [opts.rowsOnly]  only the rows the figures are counted from, for services/brief/briefEvidence
 * @returns {Promise<object>} the payload GET /api/brief serves
 */
const buildBrief = async (req, { rowsOnly = false } = {}) => {
  {
    const { from, to, prevFrom, days, custom } = resolveWindow(req.query);

    /**
     * The tenant's roster. Throws when there is no tenant in scope rather than scoring
     * against a default — see tenantEngineContext's contract.
     */
    const engine = await getEngine();
    const voiceOf = classifierFor(engine);
    const voice_registry = registryStats(engine);

    /**
     * Generated advice is opt-in per request. The brief is complete without it, and the
     * model call is the only part of this endpoint that costs GPU time.
     */
    const wantAdvice = ['1', 'true', 'yes', 'on']
      .includes(String(req.query.advice || '').toLowerCase());

    /**
     * The tenant's own display configuration, read once. The engine deliberately carries
     * only the compiled scoring surface, so the party and title the advice prompt needs
     * come from the tenant document the middleware already resolved — nothing is fetched
     * and nothing about any particular client is written into this file.
     */
    const cfgForAdvice = (req.tenant && req.tenant.political_config) || {};

    const leaderFilter = String(req.query.leader || '').trim() || null;
    const handleFilter = String(req.query.handle || '').trim().replace(/^@+/, '') || null;

    /* ── fetch ──────────────────────────────────────────────────────────────────────
     * Mentions and news are read over BOTH windows in one query and split in memory:
     * two round-trips for the same documents would cost more than the split does, and
     * the previous window is needed for every trend below.
     *
     * Alerts are read for the current window only — they are a "what needs attention
     * now" surface and the brief makes no period-on-period claim about them.
     */
    const [mentionRows, newsRows, alertRows, earliestRow] = await Promise.all([
      Grievance.find(
        withTenant(req, { post_date: { $gte: prevFrom, $lte: to }, is_active: { $ne: false } }),
        {
          post_date: 1, platform: 1, tweet_url: 1, engagement: 1, workflow_status: 1,
          'posted_by.handle': 1, 'posted_by.display_name': 1, 'content.text': 1,
          'analysis.topic': 1, 'analysis.stance': 1, 'analysis.client_sentiment': 1,
          'analysis.generic_sentiment': 1, 'analysis.stance_source': 1,
          'analysis.needs_review': 1, 'analysis.analyzed_at': 1, 'analysis.risk_level': 1,
          'analysis.target_entity_canonical': 1, 'analysis.target_entity': 1,
          'detected_location.district': 1, 'detected_location.constituency': 1,
        },
      ).lean(),

      NewsArticle.find(
        withTenant(req, { published_date: { $gte: prevFrom, $lte: to } }),
        {
          published_date: 1, source_name: 1, source_domain: 1, source_url: 1,
          title: 1, title_english: 1,
          'analysis.stance': 1, 'analysis.client_sentiment': 1,
          'analysis.generic_sentiment': 1, 'analysis.category': 1,
          'analysis.analyzed_at': 1, 'analysis.stance_source': 1,
          'analysis.needs_review': 1, 'analysis.target_entity_canonical': 1,
          'detected_location.district': 1, 'detected_location.constituency': 1,
        },
      ).lean(),

      Alert.find(
        withTenant(req, { created_at: { $gte: from, $lte: to } }),
        {
          id: 1, created_at: 1, alert_type: 1, risk_level: 1, status: 1, title: 1,
          description: 1, content_id: 1, author_handle: 1,
          'threat_details.intent': 1, legal_sections: 1, violated_policies: 1,
          // An alert keeps its verdict under `political`, copied from its post.
          'political.stance': 1, 'political.client_sentiment': 1,
          'political.needs_review': 1, 'political.target_entity_canonical': 1,
        },
      ).lean(),

      /**
       * The oldest post this tenant holds at all.
       *
       * Without it, "no previous data" is indistinguishable from "collection started on
       * Tuesday" — and the second of those is not a fall in volume, it is the beginning
       * of the record. One indexed findOne, no documents loaded.
       */
      Grievance.findOne(withTenant(req, {}), { post_date: 1 })
        .sort({ post_date: 1 }).lean(),
    ]);

    /**
     * An alert's own title is "HIGH Risk: @account"; what was said is on the post it was raised
     * on. Read that text, and give the verdict the place every other row here has it. An alert
     * raised before its post was scored carries no copy of the verdict, so the post's is used.
     */
    const alertPosts = new Map((alertRows.length ? await Content.find(
      withTenant(req, { id: { $in: alertRows.map((a) => a.content_id).filter(Boolean) } }),
      {
        id: 1, text: 1, 'political.stance': 1, 'political.client_sentiment': 1,
        'political.needs_review': 1, 'political.target_entity_canonical': 1,
      },
    ).lean() : []).map((c) => [c.id, c]));
    for (const a of alertRows) {
      const post = alertPosts.get(a.content_id);
      a.analysis = (a.political?.stance ? a.political : post?.political) || {};
      a._text = post?.text || '';
    }

    /* ── voice, window split, and the focus filters ─────────────────────────────── */

    const voiceCounts = { ours: 0, opposition: 0, news: 0, organic: 0 };

    // Every leader the caller COULD pick, built from the unfiltered window. Building it
    // after the filter would offer exactly one name — the one already chosen — and the
    // export dialog would look broken.
    const leaderSeen = new Map();
    const handleSeen = new Map();

    const curMentionsAll = [];
    const prevMentionsAll = [];

    for (const m of mentionRows) {
      const v = voiceOf(m.posted_by?.handle, m.posted_by?.display_name);
      m._voice = v.voice;
      m._authorEntity = v.entity;

      /**
       * The resolved label, stamped ONCE from labels.js and carried on the row.
       *
       * Everything downstream — the tallies, the themes, the quotes, the recommendation
       * scanners — reads this rather than looking at the analysis fields again. That is
       * RULE D: a label is decided in exactly one place, and a second reader that reaches
       * for `client_sentiment` or `stance` itself is how two panels on one screen end up
       * disagreeing about the same post.
       */
      m._label = getGrievanceStance(m).label;

      const h = String(m.posted_by?.handle || '').replace(/^@+/, '').toLowerCase();
      if (h) {
        const e = handleSeen.get(h) || {
          handle: h, name: m.posted_by?.display_name || null, platform: m.platform, total: 0, voice: v.voice,
        };
        e.total += 1;
        handleSeen.set(h, e);
      }

      // The entity the verdict was scored on — the same field the cards show, so a leader
      // rollup credits whoever the stance is actually about.
      const target = m.analysis?.target_entity_canonical || m.analysis?.target_entity;
      if (target) {
        const e = leaderSeen.get(target) || { name: target, mentions: 0 };
        e.mentions += 1;
        leaderSeen.set(target, e);
      }

      const t = new Date(m.post_date);
      // The upper bound matters for a custom range: without it every post after `from`
      // counts and a one-day export silently becomes open-ended.
      if (t >= from && t <= to) curMentionsAll.push(m);
      else if (t < from) prevMentionsAll.push(m);
    }

    for (const a of newsRows) {
      const target = a.analysis?.target_entity_canonical;
      if (target) {
        const e = leaderSeen.get(target) || { name: target, mentions: 0 };
        e.mentions += 1;
        leaderSeen.set(target, e);
      }
    }

    /* ── PRINCIPAL SCOPE (the page's default) ──────────────────────────────────────
     *
     * The Intelligence Brief is the principal's: it covers posts, articles and alerts
     * that NAME him — by handle, canonical name or alias — or that are about his
     * constituency or home district. Nothing else.
     *
     * Without it the brief was the tenant's whole feed. Statewide chatter filled its
     * cards, and "See the evidence" opened rows that had nothing to do with him.
     *
     * Four ways in, in order of how much they prove:
     *   1. the stance pipeline already attributed the row to him
     *   2. it was posted by one of his own accounts
     *   3. his name or an alias appears in the text (the tenant's own alias index,
     *      with its short-alias guard — not a regex written here)
     *   4. it is located in his seat or his home district
     *
     * Falls back to statewide when the roster names no principal, and `?scope=state`
     * asks for statewide explicitly. A leader or handle filter replaces it, because
     * the user has then said who they want instead.
     */
    const principalKey = engine.primaryTargetKey;
    const principalEntity = principalKey ? engine.entities[principalKey] : null;
    const wantStateScope = String(req.query.scope || '').toLowerCase() === 'state';
    const principalScoped = !!principalEntity && !leaderFilter && !handleFilter && !wantStateScope;

    const normPlace = (v) => String(v || '').trim().toLowerCase();
    const PRINCIPAL_PLACES = new Set(
      [principalEntity?.constituency, principalEntity?.district].filter(Boolean).map(normPlace),
    );

    /** Does this text name the principal, by the tenant's own alias index? */
    const namesPrincipal = (text) => {
      if (!text) return false;
      return engine.aliasMatches(text).some((m) => m.entityKeys.includes(principalKey));
    };

    const inPrincipalScope = (row, { text, ac, district, handle }) => {
      if (!principalScoped) return true;
      const attributed = row.analysis?.target_entity_canonical || row.analysis?.target_entity;
      if (attributed && engine.resolveEntityKey(attributed) === principalKey) return true;
      if (handle && engine.entityForHandle(handle)?.key === principalKey) return true;
      if (namesPrincipal(text)) return true;
      if (PRINCIPAL_PLACES.size
        && (PRINCIPAL_PLACES.has(normPlace(ac)) || PRINCIPAL_PLACES.has(normPlace(district)))) return true;
      return false;
    };

    const mentionInScope = (m) => inPrincipalScope(m, {
      text: m.content?.text,
      ac: m.detected_location?.constituency,
      district: m.detected_location?.district,
      handle: m.posted_by?.handle,
    });
    const newsInScope = (a) => inPrincipalScope(a, {
      text: `${a.title || ''} ${a.title_english || ''}`,
      ac: a.detected_location?.constituency,
      district: a.detected_location?.district,
    });
    const alertInScope = (a) => inPrincipalScope(a, {
      text: `${a.title || ''} ${a.description || ''} ${a._text}`,
      handle: a.author_handle,
    });

    const matchesLeader = (row) => {
      if (!leaderFilter) return true;
      const t = row.analysis?.target_entity_canonical || row.analysis?.target_entity || '';
      return String(t).toLowerCase() === leaderFilter.toLowerCase();
    };
    const matchesHandle = (row) => {
      if (!handleFilter) return true;
      return String(row.posted_by?.handle || '').replace(/^@+/, '').toLowerCase() === handleFilter;
    };

    const curMentions = curMentionsAll.filter(
      (m) => mentionInScope(m) && matchesLeader(m) && matchesHandle(m));
    const prevMentions = prevMentionsAll.filter(
      (m) => mentionInScope(m) && matchesLeader(m) && matchesHandle(m));

    /**
     * Voices are counted over the CURRENT window, after the filters — the same rows the
     * headline is built from.
     *
     * This used to tally every row the query returned, which spans the previous window
     * too, so the "who was talking" panel reported more public posts than the headline
     * said existed, for what the page labels as one window. Two numbers for the same
     * thing on one screen is not a rounding difference; a reader has to decide which of
     * them is lying.
     *
     * `leaderSeen` and `handleSeen` above deliberately stay unfiltered: they populate the
     * selectors, which must offer every option rather than only the one already chosen.
     */
    for (const m of curMentions) {
      voiceCounts[m._voice] = (voiceCounts[m._voice] || 0) + 1;
    }

    /** One account was chosen: a news article has no account, and an alert has its author's. */
    const articleMatchesHandle = () => !handleFilter;
    const alertMatchesHandle = (a) => !handleFilter
      || String(a.author_handle || '').replace(/^@+/, '').toLowerCase() === handleFilter;

    const curNews = newsRows.filter((a) => {
      const t = new Date(a.published_date);
      return t >= from && t <= to && newsInScope(a) && matchesLeader(a) && articleMatchesHandle();
    });
    const prevNews = newsRows.filter((a) => {
      const t = new Date(a.published_date);
      return t < from && newsInScope(a) && matchesLeader(a) && articleMatchesHandle();
    });
    const curAlerts = alertRows.filter((a) => alertInScope(a) && matchesLeader(a) && alertMatchesHandle(a));

    if (rowsOnly) return { mentions: curMentions, articles: curNews, alerts: curAlerts };

    /**
     * ORGANIC ONLY — correction 1, and the single most important line in this file.
     *
     * Headline sentiment counts the public. Our own handles, the opposition's, and the
     * press are each reported separately but never folded into the public figure.
     *
     * When the roster carries too few handles to tell them apart, `voice_registry.usable`
     * is false and the UI says so — rather than presenting a figure that quietly includes
     * the comms team.
     */
    const organic = curMentions.filter((m) => m._voice === 'organic');
    const organicPrev = prevMentions.filter((m) => m._voice === 'organic');

    /* ── headline + trend ───────────────────────────────────────────────────────── */

    const pub = tally(organic, getGrievanceStance);
    const pubPrev = tally(organicPrev, getGrievanceStance);
    const press = tally(curNews, getNewsStance);
    const pressPrev = tally(prevNews, getNewsStance);
    const alertTally = tally(curAlerts, getAlertStance);

    const volumeCmp = comparability(pub.total, pubPrev.total);
    const netCmp = comparability(pub.took_side, pubPrev.took_side);

    const headline = {
      total_items: curMentions.length + curNews.length + curAlerts.length,
      mentions: curMentions.length,
      articles: curNews.length,
      alerts: curAlerts.length,
      // The public figure, and what it is drawn from.
      public: pub,
      press,
      // How much of the window was analysed at all. An unanalysed post is `inferred`, and
      // a panel that does not say so is claiming a verdict it never reached.
      analysed_share: pub.total ? Math.round((pub.measured / pub.total) * 100) : null,
      confident: pub.total >= MIN_CONFIDENT,
      min_confident: MIN_CONFIDENT,
    };

    const trend = {
      net: {
        current: pub.net,
        previous: pubPrev.net,
        delta: pub.net !== null && pubPrev.net !== null ? pub.net - pubPrev.net : null,
        ...netCmp,
      },
      volume: {
        current: pub.total,
        previous: pubPrev.total,
        change_pct: changePct(pub.total, pubPrev.total, volumeCmp),
        ...volumeCmp,
      },
      press: {
        current: press.net,
        previous: pressPrev.net,
        delta: press.net !== null && pressPrev.net !== null ? press.net - pressPrev.net : null,
        ...comparability(press.took_side, pressPrev.took_side),
      },
    };

    /* ── timeline ───────────────────────────────────────────────────────────────── */

    const timelineMap = new Map();
    for (const m of organic) {
      const k = dayKey(m.post_date);
      if (!k) continue;
      const row = timelineMap.get(k) || {
        day: k, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
      };
      row.total += 1;
      row[getGrievanceStance(m).label] += 1;
      timelineMap.set(k, row);
    }
    const timeline = [...timelineMap.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((r) => ({ ...r, net: netScore(r.supportive, r.opposing) }));

    /* ── issues ─────────────────────────────────────────────────────────────────── */

    /**
     * Correction 2: the floor is PROPORTIONAL.
     *
     * The clone's page hardcoded 10, which is sensible at a large state's volume and
     * silently empties the panel at a small one. A low-volume tenant should see its real
     * top issues rather than nothing.
     */
    const issue_min = Math.max(3, Math.min(10, Math.round(organic.length / 40)));

    const issueMap = new Map();
    const bumpIssue = (topic, row, bucket) => {
      if (!topic) return;
      const e = issueMap.get(topic) || {
        topic, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        prev_total: 0, took_side: 0,
      };
      if (bucket === 'prev') e.prev_total += 1;
      else {
        const { label } = getGrievanceStance(row);
        e.total += 1;
        e[label] += 1;
        // Needed by the findings below, which must not call a topic a problem on the
        // strength of rows where nobody took a side.
        if (isSided(label)) e.took_side += 1;
      }
      issueMap.set(topic, e);
    };
    for (const m of organic) bumpIssue(m.analysis?.topic, m, 'cur');
    for (const m of organicPrev) bumpIssue(m.analysis?.topic, m, 'prev');

    /**
     * SHARE OF VOICE per issue — who is actually talking about it.
     *
     * Counted over `curMentions`, NOT over `organic`: this is the one figure in the brief
     * that is deliberately about our own and the opposition's publishing, which is exactly
     * what the organic filter removes everywhere else. It answers a different question
     * from sentiment — "is this subject ours or theirs?" — and an issue the public is
     * neutral on that the opposition owns three-to-one is a finding sentiment cannot see.
     */
    const sovByTopic = new Map();
    for (const m of curMentions) {
      const t = m.analysis?.topic;
      if (!t) continue;
      const e = sovByTopic.get(t) || { ours: 0, opposition: 0 };
      if (m._voice === 'ours') e.ours += 1;
      else if (m._voice === 'opposition') e.opposition += 1;
      sovByTopic.set(t, e);
    }

    /**
     * Previous-window net per topic, so an issue row can say which way it moved rather
     * than only where it stands.
     */
    const prevNetByTopic = new Map();
    {
      const acc = new Map();
      for (const m of organicPrev) {
        const t = m.analysis?.topic;
        if (!t) continue;
        const e = acc.get(t) || { supportive: 0, opposing: 0 };
        const { label } = getGrievanceStance(m);
        if (label === LABELS.SUPPORTIVE) e.supportive += 1;
        else if (label === LABELS.OPPOSING) e.opposing += 1;
        acc.set(t, e);
      }
      for (const [t, e] of acc) {
        prevNetByTopic.set(t, {
          net: netScore(e.supportive, e.opposing),
          took_side: e.supportive + e.opposing,
        });
      }
    }

    /**
     * The posts behind each issue, so an issue row can be OPENED rather than only read.
     *
     * Taken from the rows already in memory — no second query. Ranked by engagement, not
     * recency: three posts chosen by reach are the ones that shaped the issue, whereas the
     * three most recent are an accident of when the brief was loaded.
     */
    const postsByTopic = new Map();
    for (const m of organic) {
      const topic = m.analysis?.topic;
      if (!topic) continue;
      const list = postsByTopic.get(topic) || [];
      list.push({
        url: m.tweet_url || null,
        platform: m.platform,
        handle: m.posted_by?.handle || null,
        text: String(m.content?.text || '').slice(0, 280),
        label: getGrievanceStance(m).label,
        inferred: getGrievanceStance(m).inferred,
        engagement: engagementOf(m.engagement),
        district: m.detected_location?.district || null,
        posted_at: m.post_date,
      });
      postsByTopic.set(topic, list);
    }

    const issues = [...issueMap.values()]
      .filter((i) => i.total >= issue_min)
      .map((i) => {
        const cmp = comparability(i.total, i.prev_total, issue_min);
        const net = netScore(i.supportive, i.opposing);
        const prev = prevNetByTopic.get(i.topic) || { net: null, took_side: 0 };
        const sov = sovByTopic.get(i.topic) || { ours: 0, opposition: 0 };
        return {
          ...i,
          net,
          prev_net: prev.net,
          /**
           * A delta is only offered when BOTH windows actually scored enough rows. The
           * clone gated this on total volume, which lets 200 collected-but-unscored posts
           * license a movement claim drawn from four verdicts.
           */
          delta: net !== null && prev.net !== null ? net - prev.net : null,
          delta_confident: i.took_side >= MIN_PER_HALF && prev.took_side >= MIN_PER_HALF,
          change_pct: changePct(i.total, i.prev_total, cmp),
          ...cmp,
          our_posts: sov.ours,
          opposition_posts: sov.opposition,
          top_posts: (postsByTopic.get(i.topic) || [])
            .sort((a, b) => b.engagement - a.engagement)
            .slice(0, ISSUE_POSTS),
        };
      })
      .sort((a, b) => b.total - a.total);

    /**
     * ISSUE TRACKING — did it move, and were we part of why?
     *
     * The window is halved and the halves compared. Two things are reported per topic:
     * the direction public opinion moved, and the share of voice in each half. Those
     * together are the closest this data comes to answering "is our response working" —
     * a topic that improved while we out-posted the opposition is evidence; a topic that
     * improved while we said nothing is weather.
     *
     * Direction is withheld unless both halves scored MIN_PER_HALF sided rows.
     */
    const midpoint = new Date((from.getTime() + to.getTime()) / 2);
    const issue_tracking = issues.map((i) => {
      const posts = (organic.filter((m) => m.analysis?.topic === i.topic));
      const half = (rows) => {
        const t = { supportive: 0, opposing: 0 };
        for (const m of rows) {
          const { label } = getGrievanceStance(m);
          if (label === LABELS.SUPPORTIVE) t.supportive += 1;
          else if (label === LABELS.OPPOSING) t.opposing += 1;
        }
        return { ...t, took_side: t.supportive + t.opposing, net: netScore(t.supportive, t.opposing) };
      };
      const early = half(posts.filter((m) => new Date(m.post_date) < midpoint));
      const late = half(posts.filter((m) => new Date(m.post_date) >= midpoint));

      const sideOf = (rows, voice) => rows.filter((m) => m._voice === voice).length;
      const topicAll = curMentions.filter((m) => m.analysis?.topic === i.topic);
      const earlyAll = topicAll.filter((m) => new Date(m.post_date) < midpoint);
      const lateAll = topicAll.filter((m) => new Date(m.post_date) >= midpoint);

      const measurable = early.took_side >= MIN_PER_HALF && late.took_side >= MIN_PER_HALF;
      const movement = measurable && early.net !== null && late.net !== null
        ? late.net - early.net : null;

      return {
        topic: i.topic,
        total: i.total,
        early_net: early.net,
        late_net: late.net,
        early_scored: early.took_side,
        late_scored: late.took_side,
        movement,
        measurable,
        direction: movement === null ? 'unknown'
          : movement >= MOVEMENT_BAND ? 'improving'
            : movement <= -MOVEMENT_BAND ? 'worsening' : 'stable',
        our_posts_early: sideOf(earlyAll, 'ours'),
        our_posts_late: sideOf(lateAll, 'ours'),
        opposition_posts_early: sideOf(earlyAll, 'opposition'),
        opposition_posts_late: sideOf(lateAll, 'opposition'),
        min_per_half: MIN_PER_HALF,
      };
    });

    /**
     * ISSUE QUOTES — the sharpest criticism per topic, in the public's own words.
     *
     * Deliberately OPPOSING only, and ranked by engagement. `issues[].top_posts` above
     * carries whatever travelled furthest whatever its label; this carries the complaint.
     * A reader who has to act on an issue needs the latter.
     */
    const issue_quotes = {};
    for (const i of issues) {
      const rows = (postsByTopic.get(i.topic) || [])
        .filter((p) => p.label === LABELS.OPPOSING)
        .sort((a, b) => b.engagement - a.engagement)
        .slice(0, QUOTES_PER_ISSUE);
      if (rows.length) issue_quotes[i.topic] = rows;
    }

    /**
     * Per-topic day series, so the page can draw ONE issue's line rather than only the
     * window total. Built only for the issues that cleared the floor — a series per
     * stray topic would be most of the payload and none of the signal.
     */
    const topic_timeline = {};
    for (const i of issues) {
      const byDay = new Map();
      for (const m of organic) {
        if (m.analysis?.topic !== i.topic) continue;
        const k = dayKey(m.post_date);
        if (!k) continue;
        const row = byDay.get(k) || {
          day: k, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        };
        row.total += 1;
        row[getGrievanceStance(m).label] += 1;
        byDay.set(k, row);
      }
      topic_timeline[i.topic] = [...byDay.values()]
        .sort((a, b) => a.day.localeCompare(b.day))
        .map((r) => ({ ...r, net: netScore(r.supportive, r.opposing) }));
    }

    /* ── districts — correction 5: geography comes from NEWS ────────────────────── */

    const districtMap = new Map();
    const bumpDistrict = (name, kind, label) => {
      const d = String(name || '').trim();
      if (!d) return;
      const e = districtMap.get(d) || {
        district: d, news: 0, social: 0, news_adverse: 0, social_adverse: 0,
        news_scored: 0, social_scored: 0,
      };
      e[kind] += 1;
      if (label === LABELS.OPPOSING) e[`${kind}_adverse`] += 1;
      // What a share can honestly be taken over: the rows where someone took a side.
      if (isSided(label)) e[`${kind}_scored`] += 1;
      districtMap.set(d, e);
    };
    for (const a of curNews) bumpDistrict(a.detected_location?.district, 'news', getNewsStance(a).label);
    for (const m of organic) bumpDistrict(m.detected_location?.district, 'social', getGrievanceStance(m).label);

    const districts = topBy(districtMap, 'news', 15).map((d) => {
      const adverse = d.news_adverse + d.social_adverse;
      const scored = d.news_scored + d.social_scored;
      return {
        ...d,
        total: d.news + d.social,
        adverse,
        /**
         * PRESSURE is adverse as a share of what was SCORED, not of what was collected.
         *
         * Over the collected total, a district with 100 unanalysed rows and 5 adverse
         * ones reads as 5% — calm — when the truth is that five of the five verdicts
         * reached there were adverse. The denominator is the honest one (RULE 2).
         */
        scored,
        pressure: scored ? Math.round((adverse / scored) * 100) : null,
      };
    });

    /**
     * Where geography actually comes from, stated rather than assumed.
     *
     * The clone measured 82% of news rows carrying a district against 33% of social, and
     * built the map from news on that basis. That ratio is a property of the DATA, not of
     * the design, so it is measured per tenant per window and reported — a tenant whose
     * social rows are well-tagged should not be told its map is press-led when it is not.
     */
    const geo_coverage = {
      news_with_district: curNews.filter((a) => a.detected_location?.district).length,
      news_total: curNews.length,
      social_with_district: organic.filter((m) => m.detected_location?.district).length,
      social_total: organic.length,
    };
    geo_coverage.news_pct = geo_coverage.news_total
      ? Math.round((geo_coverage.news_with_district / geo_coverage.news_total) * 100) : null;
    geo_coverage.social_pct = geo_coverage.social_total
      ? Math.round((geo_coverage.social_with_district / geo_coverage.social_total) * 100) : null;
    geo_coverage.leads = (geo_coverage.news_pct || 0) >= (geo_coverage.social_pct || 0) ? 'news' : 'social';

    /* ── media ──────────────────────────────────────────────────────────────────── */

    const outletMap = new Map();
    const categoryMap = new Map();
    for (const a of curNews) {
      const label = getNewsStance(a).label;

      const outlet = String(a.source_name || a.source_domain || '').trim();
      if (outlet) {
        const e = outletMap.get(outlet) || {
          outlet, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        };
        e.total += 1; e[label] += 1;
        outletMap.set(outlet, e);
      }

      const cat = String(a.analysis?.category || '').trim();
      if (cat) {
        const e = categoryMap.get(cat) || {
          category: cat, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        };
        e.total += 1; e[label] += 1;
        categoryMap.set(cat, e);
      }
    }
    const media = {
      net: press.net,
      outlets: topBy(outletMap, 'total', 12).map((o) => ({ ...o, net: netScore(o.supportive, o.opposing) })),
      categories: topBy(categoryMap, 'total', 10).map((c) => ({ ...c, net: netScore(c.supportive, c.opposing) })),
      tally: press,
    };

    /* ── alerts panel ───────────────────────────────────────────────────────────── */

    const byRisk = {
      critical: 0, high: 0, medium: 0, low: 0, neutral: 0, unset: 0,
    };
    const byType = new Map();
    const byIntent = new Map();
    let openAlerts = 0;
    let hostile = 0;
    let legalReady = 0;
    let policyReady = 0;
    let untriaged = 0;

    for (const a of curAlerts) {
      const lvl = String(a.risk_level || '').toLowerCase();
      if (byRisk[lvl] === undefined) byRisk.unset += 1; else byRisk[lvl] += 1;

      const t = String(a.alert_type || 'other');
      byType.set(t, (byType.get(t) || 0) + 1);

      const status = String(a.status || '').toLowerCase();
      if (status && !['resolved', 'closed', 'dismissed'].includes(status)) openAlerts += 1;
      // No status at all is not the same as an open one: it has never been looked at.
      if (!status || status === 'new' || status === 'open') untriaged += 1;

      /**
       * HOSTILE is the alert carrying a stated intent, not the alert with a high risk
       * level. Risk is a severity estimate; intent is a finding about the content, and
       * the two disagree often enough that collapsing them loses the actionable half.
       */
      const intent = String(a.threat_details?.intent || '').trim();
      if (intent) {
        hostile += 1;
        byIntent.set(intent, (byIntent.get(intent) || 0) + 1);
      }

      /**
       * A route to act on it. These two counts are the only ones on this panel that
       * imply a next step, which is why they are reported separately from the volume.
       */
      if (Array.isArray(a.legal_sections) && a.legal_sections.length) legalReady += 1;
      if (Array.isArray(a.violated_policies) && a.violated_policies.length) policyReady += 1;
    }

    const by_intent = [...byIntent.entries()]
      .map(([intent, total]) => ({ intent, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8);

    const alerts_panel = {
      total: curAlerts.length,
      open: openAlerts,
      by_risk: byRisk,
      by_type: [...byType.entries()].map(([type, total]) => ({ type, total }))
        .sort((a, b) => b.total - a.total),
      stance: alertTally,
      needs_review: curAlerts.filter((a) => a.analysis?.needs_review).length,
    };

    /**
     * The same alerts read as a threat picture rather than as a queue: how much of it is
     * hostile, how much has a route to act on, and how much nobody has looked at.
     */
    const threats = {
      total: curAlerts.length,
      hostile,
      high_risk: byRisk.critical + byRisk.high,
      legal_ready: legalReady,
      policy_ready: policyReady,
      untriaged,
      by_risk: byRisk,
      by_intent,
    };

    /* ── leaders ────────────────────────────────────────────────────────────────── */

    const leaderMap = new Map();
    const bumpLeader = (row, reader) => {
      const name = row.analysis?.target_entity_canonical || row.analysis?.target_entity;
      if (!name) return;
      const key = engine.resolveEntityKey(name);
      const ent = key ? engine.entities[key] : null;
      const e = leaderMap.get(name) || {
        name,
        entity_key: key || null,
        alignment: ent ? ent.alignment : null,
        role: ent ? ent.role : null,
        rostered: !!ent,
        total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
      };
      e.total += 1;
      e[reader(row).label] += 1;
      leaderMap.set(name, e);
    };
    for (const m of organic) bumpLeader(m, getGrievanceStance);
    for (const a of curNews) bumpLeader(a, getNewsStance);

    /**
     * The previous window's leader tallies, built the same way, so a leader row can say
     * which way they moved. Kept separate from `leaderMap` rather than adding a bucket
     * to it: the current-window map feeds the panel and must not carry rows the panel
     * would then have to subtract out.
     */
    const prevLeaderMap = new Map();
    {
      const bump = (row, reader) => {
        const name = row.analysis?.target_entity_canonical || row.analysis?.target_entity;
        if (!name) return;
        const e = prevLeaderMap.get(name)
          || { total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0 };
        e.total += 1;
        e[reader(row).label] += 1;
        prevLeaderMap.set(name, e);
      };
      for (const m of organicPrev) bump(m, getGrievanceStance);
      for (const a of prevNews) bump(a, getNewsStance);
    }

    /**
     * ROSTER ROLLUPS — our side, their side, and the party, as the roster defines them.
     *
     * Alignment is read from the engine and never inferred from a party name. The clone
     * could hardcode a Chief Minister and a ruling party because it served one state;
     * here every one of these names comes from the tenant's own roster, and a tenant in
     * opposition gets its own leader as the principal rather than whoever holds office
     * (user decision 2026-12-08).
     */
    const finishLeader = (l, prevMap = prevLeaderMap) => {
      const ent = l.entity_key ? engine.entities[l.entity_key] : null;
      const prev = prevMap.get(l.name) || { total: 0, supportive: 0, opposing: 0 };
      const prevNetL = netScore(prev.supportive, prev.opposing);
      const net = netScore(l.supportive, l.opposing);
      const took = l.supportive + l.opposing;
      const prevTook = prev.supportive + prev.opposing;
      return {
        ...l,
        /**
         * A party is not a person, and the two must not be averaged into one table: the
         * leader rollups below are about individuals, and a party row sitting among them
         * reads as a minister nobody can name. The parties are reported in their own
         * block.
         */
        entity_type: ent ? ent.type : null,
        is_party: !!ent && ent.type === 'party',
        net,
        took_side: took,
        prev_total: prev.total,
        prev_net: prevNetL,
        /**
         * Offered only when BOTH windows scored enough to compare. Without that gate a
         * leader mentioned twice last window and forty times this one shows a dramatic
         * swing that is entirely an artefact of volume.
         */
        net_change: net !== null && prevNetL !== null && took >= MIN_PER_HALF
          && prevTook >= MIN_PER_HALF ? net - prevNetL : null,
        confident: l.total >= issue_min,
      };
    };

    const allLeaderRows = [...leaderMap.values()].map((l) => finishLeader(l));

    /**
     * The whole entity table, most-mentioned first — parties included, each row flagged
     * so the page can separate them rather than listing a party as a colleague.
     */
    const leaders = [...allLeaderRows]
      .sort((a, b) => b.total - a.total)
      .slice(0, 20);
    const primaryName = engine.primaryTargetKey
      ? engine.entities[engine.primaryTargetKey]?.canonical : null;

    /** Our own leaders, worst-scoring first — the ones needing attention lead. */
    const ministers = allLeaderRows
      .filter((l) => l.alignment === 'ally' && !l.is_party && l.name !== primaryName)
      .sort((a, b) => (a.net ?? 999) - (b.net ?? 999))
      .slice(0, 10);

    /** Theirs, best-scoring first — the ones gaining ground lead. */
    const opposition_leaders = allLeaderRows
      .filter((l) => l.alignment === 'opposition' && !l.is_party)
      .sort((a, b) => (b.net ?? -999) - (a.net ?? -999))
      .slice(0, 8);

    /**
     * The principal's own sentiment block — the one name the brief is written for.
     *
     * `found: false` is reported explicitly when the roster names a principal that this
     * window never mentioned. A zeroed block would read as "nobody said anything bad",
     * which is a different claim from "we have no data" (RULE 2).
     */
    const principalRow = primaryName
      ? allLeaderRows.find((l) => l.name === primaryName) : null;
    const principal_sentiment = {
      name: primaryName || cfgForAdvice.politician_name || null,
      found: !!principalRow,
      ...(principalRow || {
        total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        net: null, took_side: 0, prev_total: 0, prev_net: null, net_change: null,
        confident: false,
      }),
      /** What they are being talked about FOR, worst first. */
      topics: (() => {
        if (!primaryName) return [];
        const acc = new Map();
        for (const m of organic) {
          const t = m.analysis?.topic;
          const tgt = m.analysis?.target_entity_canonical || m.analysis?.target_entity;
          if (!t || String(tgt || '').toLowerCase() !== primaryName.toLowerCase()) continue;
          const e = acc.get(t) || { topic: t, total: 0, supportive: 0, opposing: 0 };
          e.total += 1;
          const { label } = getGrievanceStance(m);
          if (label === LABELS.SUPPORTIVE) e.supportive += 1;
          else if (label === LABELS.OPPOSING) e.opposing += 1;
          acc.set(t, e);
        }
        return [...acc.values()]
          .map((e) => ({ ...e, net: netScore(e.supportive, e.opposing) }))
          .sort((a, b) => (a.net ?? 999) - (b.net ?? 999))
          .slice(0, 6);
      })(),
    };

    /**
     * The party block, and the rival parties it is being measured against.
     *
     * Party-level rows are the roster entities of type `party`, so a tenant that has not
     * entered its rivals gets an empty rival list rather than a guess.
     */
    const ourParty = ourPartyEntity(engine);
    const partyEntities = (engine.entityList || []).filter((e) => e.type === 'party');
    const partyTags = partyEntities.map((e) => [e.key, partyTagTest(e)]);

    /**
     * Counted by NAME, over the whole window. A post is about one main subject, usually the
     * leader, so counting by subject alone loses most posts that name the party; and the page's
     * leader scope would drop every post that names the party without him.
     */
    const partyTally = (mentions, articles) => {
      const map = new Map(partyEntities.map((e) => [e.key, {
        name: e.canonical, entity_key: e.key, alignment: e.alignment, role: e.role || null,
        rostered: true, total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
      }]));
      const bump = (row, text, reader) => {
        const subject = row.analysis?.target_entity_canonical || row.analysis?.target_entity;
        const keys = new Set(engine.aliasMatches(text || '').flatMap((m) => m.entityKeys));
        if (subject) keys.add(engine.resolveEntityKey(subject));
        for (const [key, tagged] of partyTags) if (tagged(text)) keys.add(key);
        const { label } = reader(row);
        for (const key of keys) {
          const e = map.get(key);
          if (e) { e.total += 1; e[label] += 1; }
        }
      };
      for (const m of mentions) bump(m, m.content?.text, getGrievanceStance);
      for (const a of articles) bump(a, `${a.title || ''} ${a.title_english || ''}`, getNewsStance);
      return map;
    };
    const publicMentions = (rows) => rows.filter(
      (m) => m._voice === 'organic' && matchesLeader(m) && matchesHandle(m));
    const articlesIn = (inWindow) => newsRows.filter(
      (a) => inWindow(new Date(a.published_date)) && matchesLeader(a));
    const partyPrev = new Map([...partyTally(publicMentions(prevMentionsAll), articlesIn((t) => t < from)).values()]
      .map((e) => [e.name, e]));
    const partyRows = [...partyTally(publicMentions(curMentionsAll), articlesIn((t) => t >= from && t <= to)).values()]
      .filter((e) => e.total > 0).map((e) => finishLeader(e, partyPrev));
    const ourPartyRow = ourParty ? partyRows.find((p) => p.entity_key === ourParty.key) : null;
    const party = {
      name: ourParty?.canonical || cfgForAdvice.party_name || null,
      found: !!ourPartyRow,
      ...(ourPartyRow || {
        total: 0, supportive: 0, opposing: 0, neutral: 0, unrelated: 0,
        net: null, took_side: 0, confident: false,
      }),
      rivals: partyRows
        .filter((p) => p.alignment === 'opposition')
        .sort((a, b) => b.total - a.total)
        .slice(0, 4),
    };

    /**
     * When one leader is in focus, who they are according to the roster — so the page can
     * title the view with a role rather than only a name.
     */
    const leader_profile = (() => {
      if (!leaderFilter) return null;
      const key = engine.resolveEntityKey(leaderFilter);
      const ent = key ? engine.entities[key] : null;
      const row = allLeaderRows.find(
        (l) => l.name.toLowerCase() === leaderFilter.toLowerCase(),
      ) || null;
      return {
        name: ent ? ent.canonical : leaderFilter,
        rostered: !!ent,
        role: ent?.role || null,
        party: ent?.party || null,
        alignment: ent?.alignment || null,
        constituency: ent?.constituency || null,
        district: ent?.district || null,
        sentiment: row,
      };
    })();

    /* ── spreading: the posts actually travelling ───────────────────────────────── */

    const spreading = organic
      .filter((m) => engagementOf(m.engagement) >= ENGAGEMENT_FLOOR)
      .map((m) => ({
        url: m.tweet_url || null,
        platform: m.platform,
        handle: m.posted_by?.handle || null,
        text: String(m.content?.text || '').slice(0, 280),
        engagement: engagementOf(m.engagement),
        label: getGrievanceStance(m).label,
        topic: m.analysis?.topic || null,
        posted_at: m.post_date,
      }))
      .sort((a, b) => b.engagement - a.engagement)
      .slice(0, 10);

    /* ── counts: volume, window on window ───────────────────────────────────────── */

    /**
     * Every volume figure in one place, each with its previous-window pair, and ONE
     * comparability verdict covering the lot.
     *
     * `public` is the organic count; `public_total` is every mention including our own
     * and the opposition's publishing. Both are carried because they answer different
     * questions, and a page that shows only the second while calling it public opinion
     * is the error this whole module was rebuilt to remove.
     */
    const counts = {
      public: organic.length,
      prev_public: organicPrev.length,
      public_total: curMentions.length,
      prev_public_total: prevMentions.length,
      press: curNews.length,
      prev_press: prevNews.length,
      alerts: curAlerts.length,
      earliest_seen: earliestRow?.post_date || null,
      ...comparability(organic.length, organicPrev.length),
    };
    /**
     * Collection began inside the previous window, so there is no baseline to compare
     * against — stated as its own reason rather than reported as a fall.
     */
    if (counts.earliest_seen && new Date(counts.earliest_seen) > prevFrom) {
      counts.comparable = false;
      counts.reason = 'collection_started_mid_baseline';
    }

    /* ── combined + by_source: the three streams, same scale ────────────────────── */

    /**
     * All three streams added together.
     *
     * Carried because a reader asks "how does it look overall", and refusing to answer
     * sends them to add the three panels up themselves — which they will do without the
     * caveats. `analysed` and `decisive` travel with it so the figure cannot be quoted
     * without its denominator.
     *
     * It is NOT the headline. The headline is organic public opinion alone; this is a
     * roll-up across streams that are not the same kind of thing, and it is labelled as
     * such on the page.
     */
    const combined = {
      supportive: pub.supportive + press.supportive + alertTally.supportive,
      opposing: pub.opposing + press.opposing + alertTally.opposing,
      neutral: pub.neutral + press.neutral + alertTally.neutral,
      unrelated: pub.unrelated + press.unrelated + alertTally.unrelated,
      inferred: pub.inferred + press.inferred + alertTally.inferred,
    };
    combined.total = combined.supportive + combined.opposing
      + combined.neutral + combined.unrelated;
    combined.took_side = combined.supportive + combined.opposing;
    combined.measured = combined.total - combined.inferred;
    combined.net = netScore(combined.supportive, combined.opposing);
    combined.analysed_share = combined.total
      ? Math.round((combined.measured / combined.total) * 100) : null;

    const sourceRow = (label, t, extra = {}) => ({
      label,
      total: t.total,
      supportive: t.supportive,
      opposing: t.opposing,
      neutral: t.neutral,
      unrelated: t.unrelated,
      inferred: t.inferred,
      measured: t.measured,
      took_side: t.took_side,
      net: t.net,
      analysed_share: t.total ? Math.round((t.measured / t.total) * 100) : null,
      ...extra,
    });

    /** The same three streams side by side, so one can be compared against another. */
    const by_source = {
      public: sourceRow('Public posts', pub, { organic_only: true }),
      press: sourceRow('News articles', press),
      alerts: sourceRow('Alerts', alertTally, {
        risk: byRisk, hostile, untriaged,
      }),
    };

    /* ── coverage: how much of this window was actually analysed ────────────────── */

    /**
     * The brief's own self-report. Every panel above is only as good as these four
     * numbers, and a reader who cannot see them has no way to weigh anything else.
     */
    const coverage = {
      mentions: curMentions.length,
      articles: curNews.length,
      alerts: curAlerts.length,
      public_analysed_pct: pub.total
        ? Math.round((pub.measured / pub.total) * 100) : null,
      press_analysed_pct: press.total
        ? Math.round((press.measured / press.total) * 100) : null,
      topic_pct: organic.length
        ? Math.round((organic.filter((m) => m.analysis?.topic).length / organic.length) * 100)
        : null,
      social_district_pct: geo_coverage.social_pct,
      news_district_pct: geo_coverage.news_pct,
      needs_review: curMentions.filter((m) => m.analysis?.needs_review).length
        + curNews.filter((a) => a.analysis?.needs_review).length,
    };

    /* ── narrative: press against public ────────────────────────────────────────── */

    /**
     * The press and the public on one scale, plus what each side of the press is made
     * of. The gap between the two nets is the finding: coverage running ahead of the
     * public is where a story sets before opinion follows, and coverage running behind
     * it means favourable placement is not reaching anybody.
     *
     * `gap` is withheld unless both sides scored enough to compare — a 40-point gap
     * drawn from three articles is arithmetic, not a narrative.
     */
    const narrativeComparable = pub.took_side >= MIN_PER_HALF * 2
      && press.took_side >= MIN_PER_HALF;
    const narrative = {
      press: by_source.press,
      public: by_source.public,
      gap: narrativeComparable && pub.net !== null && press.net !== null
        ? press.net - pub.net : null,
      comparable: narrativeComparable,
      /** Which way the gap runs, in words, so the page does not have to re-derive it. */
      direction: !narrativeComparable || pub.net === null || press.net === null ? 'unknown'
        : press.net - pub.net >= MOVEMENT_BAND ? 'press_kinder'
          : press.net - pub.net <= -MOVEMENT_BAND ? 'press_harder' : 'aligned',
      outlets: media.outlets,
      categories: media.categories,
    };

    /* ── findings: the cross-module reads ───────────────────────────────────────── */

    /**
     * SCANNED, not switched on.
     *
     * Every issue, district, leader, outlet, threat cluster and travelling post is scored
     * and the results ranked against each other, so the brief surfaces whatever is
     * actually worst in this window rather than whichever rule happened to be written
     * first. See services/brief/recommendations.js for why that distinction matters.
     *
     * The shape it returns is the one the advice service already reads, so nothing sits
     * between the two translating field names — the earlier adapter in this file was a
     * place for evidence to go missing and is gone.
     */
    const findings = buildRecommendations({
      issues,
      issueTracking: issue_tracking,
      districts,
      ourLeaders: ministers,
      oppositionLeaders: opposition_leaders,
      outlets: media.outlets,
      threats,
      spreading,
      organic,
      pub,
      press,
      voiceRegistry: voice_registry,
      geoCoverage: geo_coverage,
      clientInPower: !!engine.clientInPower,
      minConfident: MIN_CONFIDENT,
      // Our own names are in every post about us, so they say nothing about what a complaint is about.
      ownNames: tokenise((engine.entityList || []).filter((e) => e.alignment === 'ally')
        .flatMap((e) => [e.canonical, ...(e.aliases || [])]).join(' ')),
    });

    /**
     * Generated actions, opt-in per request.
     *
     * `?advice=1` because generation costs GPU time the rest of the brief does not need,
     * and the page is useful without it — the same convention politicalImpactController
     * uses, so the two reachable surfaces for this service behave alike.
     *
     * The finding is adapted to the advice service's own field names (`headline`,
     * `evidence.anti`, `themes[].term`, `quotes`) rather than the service being changed
     * to read ours: it is already tested against that shape, and it is shared.
     *
     * Quotes come from `organic`, which is already in memory — the impact controller runs
     * a second query for this; here there is no reason to.
     */
    let advice = { requested: false, enabled: ADVICE_ENABLED, generated: 0 };
    if (wantAdvice) {
      /**
       * The rows go to the service AS THEY ARE.
       *
       * They already carry `headline`, `detail`, `themes[].term`, `quotes[]` and the
       * evidence under both naming conventions, so there is nothing to translate. The
       * service mutates `action` and `action_source` in place and is allowed to change
       * nothing else — every measured figure on the row is the one this file computed.
       *
       * Caveats are excluded: their fix is a known configuration step, and there is no
       * public evidence for a model to reason from.
       */
      const eligible = findings.filter((f) => f.action_generatable);

      await adviseAll(eligible, {
        tenantId: req.tenantId,
        principal_title: cfgForAdvice.position_title || cfgForAdvice.politician_name || '',
        state: engine.stateName || cfgForAdvice.state || '',
        party: cfgForAdvice.party_name || '',
        days,
        districts: districts.slice(0, 3).map((d) => d.district).join(', '),
      });

      advice = {
        requested: true,
        enabled: ADVICE_ENABLED,
        ...adviceStats(),
        generated: findings.filter((f) => f.action_source === 'model').length,
        eligible: eligible.length,
      };
    }

    /* ── module tiles — correction 3 ────────────────────────────────────────────── */

    const moduleDefs = [
      [Event, 'Events', 'created_at'],
      [CampaignSuggestion, 'Campaign suggestions', 'created_at'],
      [POI, 'Points of interest', 'created_at'],
      [Comment, 'Comments', 'created_at'],
      [EngagerAnalysis, 'Engager analyses', 'created_at'],
    ];
    const moduleCounts = await Promise.all(
      moduleDefs.map(([m, l, field]) => countModule(m, req, l, field, { from, to })),
    );
    /**
     * Constituency master is NOT BUILT in this application.
     *
     * Reported as unavailable rather than as a zero, because a 0 here would read as "no
     * constituencies configured" — a data problem the operator would go looking for —
     * when the truth is that the module does not exist yet.
     */
    moduleCounts.push({
      label: 'Constituency master', available: false, configured: false, total: 0, in_window: 0,
      note: 'module not implemented in this application',
    });

    /* ── recent ─────────────────────────────────────────────────────────────────── */

    const recent_mentions = [...curMentions]
      .sort((a, b) => new Date(b.post_date) - new Date(a.post_date))
      .slice(0, 20)
      .map((m) => ({
        url: m.tweet_url || null,
        platform: m.platform,
        handle: m.posted_by?.handle || null,
        display_name: m.posted_by?.display_name || null,
        voice: m._voice,
        text: String(m.content?.text || '').slice(0, 280),
        label: getGrievanceStance(m).label,
        inferred: getGrievanceStance(m).inferred,
        needs_review: !!m.analysis?.needs_review,
        topic: m.analysis?.topic || null,
        district: m.detected_location?.district || null,
        engagement: engagementOf(m.engagement),
        posted_at: m.post_date,
      }));

    const recent_news = [...curNews]
      .sort((a, b) => new Date(b.published_date) - new Date(a.published_date))
      .slice(0, 20)
      .map((a) => ({
        url: a.source_url || null,
        title: a.title_english || a.title,
        outlet: a.source_name || a.source_domain || null,
        label: getNewsStance(a).label,
        inferred: getNewsStance(a).inferred,
        needs_review: !!a.analysis?.needs_review,
        category: a.analysis?.category || null,
        district: a.detected_location?.district || null,
        published_at: a.published_date,
      }));

    /* ── principal ──────────────────────────────────────────────────────────────── */

    const primary = engine.primaryTargetKey ? engine.entities[engine.primaryTargetKey] : null;
    /**
     * The engine deliberately does NOT carry the raw tenant config — it exposes only the
     * compiled scoring surface. The display fields (title, party name) come from the
     * tenant document the middleware already resolved, so nothing new is fetched.
     */
    const cfg = cfgForAdvice;

    return {
      window: { days, from, to, custom },

      /**
       * Who the brief is about. The clone hardcoded a Chief Minister; this is whoever the
       * tenant configured, with `in_power` deciding whether an administration's channels
       * are part of the picture at all (user decision 2026-12-08).
       */
      principal: {
        name: primary ? primary.canonical : (cfg.politician_name || null),
        title: cfg.position_title || (primary ? primary.role : null) || null,
        party: cfg.party_name || null,
        state: engine.stateName || cfg.state || null,
        in_power: !!engine.clientInPower,
        entity_key: engine.primaryTargetKey || null,
      },

      /**
       * Which set every figure above was computed over.
       *
       * `in_scope`/`of_total` are carried because the principal scope can be severe:
       * a tenant whose posts are mostly statewide chatter will see a small fraction
       * kept. Printed on the page, "20 of 128" reads as a filter doing its job;
       * without it the same screen reads as missing data.
       */
      scope: leaderFilter
        ? { kind: 'leader', leader: leaderFilter, handle: handleFilter }
        : handleFilter
          ? { kind: 'account', handle: handleFilter }
        : principalScoped
          ? {
            kind: 'principal',
            leader: principalEntity.canonical,
            seat: principalEntity.constituency || null,
            district: principalEntity.district || null,
            in_scope: curMentions.length,
            of_total: curMentionsAll.length,
          }
          : {
            kind: 'state',
            reason: principalEntity ? 'requested' : 'no_principal_in_roster',
          },
      leader: leaderFilter,
      handle: handleFilter,
      available_leaders: [...leaderSeen.values()]
        .sort((a, b) => b.mentions - a.mentions).slice(0, 60),
      available_handles: [...handleSeen.values()]
        .sort((a, b) => b.total - a.total).slice(0, 60),

      /**
       * Who was talking, and whether we can tell.
       *
       * `registry.usable` false means the roster carries too few handles to separate our
       * own publicity from public opinion. The UI must say so rather than present the
       * public figure as clean.
       */
      voice: {
        counts: voiceCounts,
        organic_share: curMentions.length
          ? Math.round((organic.length / curMentions.length) * 100) : null,
        registry: voice_registry,
      },

      /** Who the roster says the principal is, read as a sentiment block. */
      principal_sentiment,
      /** Our side and theirs, as the roster defines them — never inferred from a party. */
      ministers,
      opposition_leaders,
      party,
      /** Set only when one leader is in focus. */
      leader_profile,

      headline,
      trend,
      counts,
      combined,
      by_source,
      coverage,
      timeline,
      issues,
      issue_min,
      /** Did each issue move across the window, and were we part of why. */
      issue_tracking,
      /** The sharpest criticism per issue, in the public's own words. */
      issue_quotes,
      /** One day-series per issue, so a single issue's line can be drawn. */
      topic_timeline,
      districts,
      geo_coverage,
      media,
      narrative,
      alerts_panel,
      threats,
      leaders,
      spreading,
      findings,
      /**
       * Says plainly how many action lines on this page a model wrote. A page that shows
       * generated text without saying so is presenting a model's sentence as a system
       * conclusion.
       */
      advice,
      modules: moduleCounts,
      recent_mentions,
      recent_news,
      min_confident: MIN_CONFIDENT,
    };
  }
};

/**
 * GET /api/brief
 * Thin handler. All of the work is in buildBrief, which the report endpoints share.
 */
const getBrief = async (req, res) => {
  try {
    res.json(await buildBrief(req));
  } catch (err) {
    console.error('[brief]', err);
    res.status(500).json({ message: err.message });
  }
};

module.exports = {
  getBrief,
  buildBrief,
  // exported for tests — pure, no DB
  resolveWindow,
  netScore,
  comparability,
  changePct,
  tally,
  engagementOf,
  dayKey,
  MIN_CONFIDENT,
  BASELINE_RATIO,
};
