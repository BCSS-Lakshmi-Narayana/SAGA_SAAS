const {
  clientFor, tenantHeaders, requireTenant, requireWriteAccess,
  canWrite, forwardError, pickParams, pickBody, SLOW_TIMEOUT_MS,
} = require('../services/unifiedApiService');
const RedditContent = require('../models/RedditContent');
const redditIngest = require('../services/unifiedIngest/redditIngest');
const { runIngestion, lastRun } = require('../services/unifiedIngest/ingestRunner');
const { paging, dateRange, contains, findPage } = require('../services/unifiedIngest/storeQuery');

// Reddit — the reddit_server service of the Unified Saga API, mounted upstream
// at /reddit. Two independent transports live behind it:
//
//   OAuth transport  (/api/reddit/post|comment|user|subreddit|search/*)
//       Needs Reddit app credentials upstream. GET /ready reports whether they
//       are configured; without them these routes fail at the upstream, which
//       is surfaced to the caller rather than hidden.
//
//   Public RSS transport  (/api/reddit/rss/*)
//       Needs no Reddit credentials at all and works even when OAuth is
//       unconfigured, but shares a hard ~1 request/minute global budget across
//       every caller of the upstream process.
//
// Everything here is read-only against Reddit — nothing posts, votes or
// comments — so these are reads for RBAC purposes, available to any
// authenticated user with a tenant.
const redditApi = clientFor('reddit');

// FastAPI reads repeated query keys (keywords=a&keywords=b) for list params.
// Axios's default bracket form (keywords[]=a) would be rejected as unknown, so
// list-valued params are serialized explicitly.
redditApi.defaults.paramsSerializer = (params) => {
  const search = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((v) => { if (v !== undefined && v !== null && v !== '') search.append(key, v); });
    } else {
      search.append(key, value);
    }
  });
  return search.toString();
};

const TAG = 'Reddit';

// The /rss/* routes are paced through a global gate upstream, which will hold a
// request for up to REDDIT_RSS_MAX_QUEUE_WAIT_SECONDS (55s by default) before
// giving up. The ordinary 30s timeout cuts that off mid-wait and reports a
// timeout for a request that was about to succeed, so those routes get longer.
const RSS_TIMEOUT_MS = SLOW_TIMEOUT_MS;

const read = (name, handler) => async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

// Ingestion writes to this tenant's database and spends the upstream's shared
// rate budget, so unlike the read-only proxies above it needs a write role.
const write = (name, handler) => async (req, res) => {
  if (!requireWriteAccess(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

/** Normalizes a repeatable query param that may arrive as one value or many. */
const asList = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  return Array.isArray(value) ? value : [value];
};

// ── Service status ────────────────────────────────────────────────────────────

// GET /api/reddit/health  ->  GET /reddit/health   (process liveness)
exports.getHealth = async (req, res) => {
  try {
    if (!requireTenant(req, res)) return;
    const { data } = await redditApi.get('/health', tenantHeaders(req));
    res.json({ ...data, can_manage: canWrite(req.user) });
  } catch (err) {
    console.error(`[${TAG}] getHealth error:`, err.message);
    res.status(503).json({ status: 'error', message: 'Reddit service is not reachable' });
  }
};

// GET /api/reddit/ready  ->  GET /reddit/ready   -> { status, reddit_configured }
// reddit_configured === false means OAuth credentials are missing upstream: the
// RSS routes still work, the OAuth routes will not.
exports.getReadiness = read('check readiness', async (req, res) => {
  const { data } = await redditApi.get('/ready', tenantHeaders(req));
  res.json(data);
});

// GET /api/reddit/status  ->  GET /reddit/api/reddit/status
// -> { connected, authorized, account }
exports.getStatus = read('fetch Reddit status', async (req, res) => {
  const { data } = await redditApi.get('/api/reddit/status', tenantHeaders(req));
  res.json(data);
});

// ── Content lookup (OAuth transport) ──────────────────────────────────────────

// POST /api/reddit/post  ->  POST /reddit/api/reddit/post   { post_id | url }
exports.getPost = read('fetch post', async (req, res) => {
  const body = pickBody(req.body, ['post_id', 'url']);
  if (!body.post_id && !body.url) {
    return res.status(400).json({ message: 'Either post_id or url is required' });
  }
  const { data } = await redditApi.post('/api/reddit/post', body, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/post/comments  ->  { post_id*, limit, cursor }
exports.getPostComments = read('fetch post comments', async (req, res) => {
  const body = pickBody(req.body, ['post_id', 'limit', 'cursor']);
  if (!body.post_id) return res.status(400).json({ message: 'post_id is required' });

  const { data } = await redditApi.post('/api/reddit/post/comments', body, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/comment  ->  { comment_id* }
exports.getComment = read('fetch comment', async (req, res) => {
  const comment_id = req.body?.comment_id;
  if (!comment_id) return res.status(400).json({ message: 'comment_id is required' });

  const { data } = await redditApi.post('/api/reddit/comment', { comment_id }, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/resolve  ->  { url* }  -> { kind, subreddit, post, comment }
exports.resolveUrl = read('resolve Reddit URL', async (req, res) => {
  const url = req.body?.url;
  if (!url) return res.status(400).json({ message: 'url is required' });

  const { data } = await redditApi.post('/api/reddit/resolve', { url }, tenantHeaders(req));
  res.json(data);
});

// ── Subreddits (OAuth transport) ──────────────────────────────────────────────

// POST /api/reddit/subreddit  ->  { name* }   subreddit metadata
exports.getSubreddit = read('fetch subreddit', async (req, res) => {
  const name = req.body?.name;
  if (!name) return res.status(400).json({ message: 'name is required' });

  const { data } = await redditApi.post('/api/reddit/subreddit', { name }, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/subreddit/access  ->  { subreddit* }  -> { accessible, state, detail }
exports.checkSubredditAccess = read('check subreddit access', async (req, res) => {
  const subreddit = req.body?.subreddit;
  if (!subreddit) return res.status(400).json({ message: 'subreddit is required' });

  const { data } = await redditApi.post(
    '/api/reddit/subreddit/access', { subreddit }, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/reddit/subreddit/posts  ->  { subreddit*, sort, limit, cursor }
// `subreddit` may combine several with '+' (e.g. "news+worldnews").
exports.getSubredditPosts = read('fetch subreddit posts', async (req, res) => {
  const body = pickBody(req.body, ['subreddit', 'sort', 'limit', 'cursor']);
  if (!body.subreddit) return res.status(400).json({ message: 'subreddit is required' });

  const { data } = await redditApi.post('/api/reddit/subreddit/posts', body, tenantHeaders(req));
  res.json(data);
});

// ── Users (OAuth transport) ───────────────────────────────────────────────────

// POST /api/reddit/user  ->  { username* }   profile + karma
exports.getUser = read('fetch user', async (req, res) => {
  const username = req.body?.username;
  if (!username) return res.status(400).json({ message: 'username is required' });

  const { data } = await redditApi.post('/api/reddit/user', { username }, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/user/posts  ->  { username*, limit, cursor }
exports.getUserPosts = read('fetch user posts', async (req, res) => {
  const body = pickBody(req.body, ['username', 'limit', 'cursor']);
  if (!body.username) return res.status(400).json({ message: 'username is required' });

  const { data } = await redditApi.post('/api/reddit/user/posts', body, tenantHeaders(req));
  res.json(data);
});

// POST /api/reddit/user/comments  ->  { username*, limit, cursor }
exports.getUserComments = read('fetch user comments', async (req, res) => {
  const body = pickBody(req.body, ['username', 'limit', 'cursor']);
  if (!body.username) return res.status(400).json({ message: 'username is required' });

  const { data } = await redditApi.post('/api/reddit/user/comments', body, tenantHeaders(req));
  res.json(data);
});

// ── Search (OAuth transport) ──────────────────────────────────────────────────

// GET /api/reddit/search  ->  unified abstraction, type=posts|subreddits
// Query: q, keywords[], type=posts, limit=25, cursor, subreddit, time=all
exports.search = read('run Reddit search', async (req, res) => {
  const params = pickParams(req.query, ['q', 'type', 'limit', 'cursor', 'subreddit', 'time']);
  const keywords = asList(req.query.keywords);
  if (keywords) params.keywords = keywords;
  if (!params.q && !keywords) {
    return res.status(400).json({ message: 'Either q or keywords is required' });
  }
  const { data } = await redditApi.get('/api/reddit/search', {
    params, ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/reddit/search/posts  ->  global public post discovery
// Query: q, keywords[], limit=25, cursor, sort=relevance, time=all, subreddit
exports.searchPosts = read('search posts', async (req, res) => {
  const params = pickParams(req.query, ['q', 'limit', 'cursor', 'sort', 'time', 'subreddit']);
  const keywords = asList(req.query.keywords);
  if (keywords) params.keywords = keywords;
  if (!params.q && !keywords) {
    return res.status(400).json({ message: 'Either q or keywords is required' });
  }
  const { data } = await redditApi.get('/api/reddit/search/posts', {
    params, ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/reddit/search/subreddits  ->  discover subreddits by keyword
// Query: q*, limit=25, cursor
exports.searchSubreddits = read('search subreddits', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await redditApi.get('/api/reddit/search/subreddits', {
    params: pickParams(req.query, ['q', 'limit', 'cursor']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// ── RSS monitoring (public transport — no Reddit credentials required) ────────
// Shares a hard ~1 req/min global budget upstream; a 429 from there is
// forwarded unchanged so the UI can tell the user to back off rather than
// silently retrying.

// GET /api/reddit/rss/search  ->  convenience GET form of /rss/monitor
// Query: q, keywords[], strong_keywords[], exclude[], match_field=full,
//        min_matches=1, subreddit, sort=new, time=day, from_date, to_date, limit=50
exports.rssSearch = read('run RSS search', async (req, res) => {
  const params = pickParams(req.query, [
    'q', 'match_field', 'min_matches', 'subreddit', 'sort', 'time',
    'from_date', 'to_date', 'limit',
  ]);
  ['keywords', 'strong_keywords', 'exclude'].forEach((key) => {
    const list = asList(req.query[key]);
    if (list) params[key] = list;
  });
  if (!params.q && !params.keywords) {
    return res.status(400).json({ message: 'Either q or keywords is required' });
  }

  const { data } = await redditApi.get('/api/reddit/rss/search', {
    params, ...tenantHeaders(req), timeout: RSS_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/reddit/rss/monitor  ->  keyword monitoring via public RSS
// Body: { query, keywords[], strong_keywords[], exclude[], match_field,
//         min_matches, subreddits[], sort, time_range, from_date, to_date, limit }
exports.rssMonitor = read('run RSS monitor', async (req, res) => {
  const body = pickBody(req.body, [
    'query', 'keywords', 'strong_keywords', 'exclude', 'match_field', 'min_matches',
    'subreddits', 'sort', 'time_range', 'from_date', 'to_date', 'limit',
  ]);
  if (!body.query && !(body.keywords || []).length) {
    return res.status(400).json({ message: 'Either query or keywords is required' });
  }

  const { data } = await redditApi.post('/api/reddit/rss/monitor', body, {
    ...tenantHeaders(req), timeout: RSS_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/reddit/rss/event  ->  fixed subreddit/keyword strategy + activity signal
// Body: { subreddits[], keywords[], strong_keywords[], exclude[], match_field,
//         min_matches, time_range, from_date, to_date, limit }
// Response carries an extra `event_signal` object the plain monitor does not.
exports.rssEvent = read('run RSS event check', async (req, res) => {
  const body = pickBody(req.body, [
    'subreddits', 'keywords', 'strong_keywords', 'exclude', 'match_field',
    'min_matches', 'time_range', 'from_date', 'to_date', 'limit',
  ]);
  const { data } = await redditApi.post('/api/reddit/rss/event', body, {
    ...tenantHeaders(req), timeout: RSS_TIMEOUT_MS,
  });
  res.json(data);
});

// ══ Ingestion ════════════════════════════════════════════════════════════════
// Reddit holds nothing of its own, so without these the fetched content would
// not outlive the response. Everything under /stored is served from here after.

// POST /api/reddit/ingest/search/posts   { q, keywords[], subreddit, sort, time, limit }
exports.ingestSearchPosts = write('ingest post search', async (req, res) => {
  const query = pickBody(req.body, ['q', 'keywords', 'subreddit', 'sort', 'time', 'limit', 'cursor']);
  if (!query.q && !(query.keywords || []).length) {
    return res.status(400).json({ message: 'Either q or keywords is required' });
  }

  const result = await runIngestion({
    req, service: 'reddit', operation: 'search_posts', params: query,
    fetch: () => redditIngest.ingestSearchPosts(req, query),
  });
  res.json(result);
});

// POST /api/reddit/ingest/search/subreddits   { q*, limit }
exports.ingestSearchSubreddits = write('ingest subreddit search', async (req, res) => {
  const query = pickBody(req.body, ['q', 'limit', 'cursor']);
  if (!query.q) return res.status(400).json({ message: 'q is required' });

  const result = await runIngestion({
    req, service: 'reddit', operation: 'search_subreddits', params: query,
    fetch: () => redditIngest.ingestSearchSubreddits(req, query),
  });
  res.json(result);
});

// POST /api/reddit/ingest/subreddit/posts   { subreddit*, sort, limit }
exports.ingestSubredditPosts = write('ingest subreddit posts', async (req, res) => {
  const body = pickBody(req.body, ['subreddit', 'sort', 'limit', 'cursor']);
  if (!body.subreddit) return res.status(400).json({ message: 'subreddit is required' });

  const result = await runIngestion({
    req, service: 'reddit', operation: 'subreddit_posts', params: body,
    fetch: () => redditIngest.ingestSubredditPosts(req, body),
  });
  res.json(result);
});

// POST /api/reddit/ingest/user   { username*, limit }
// Stores the profile plus that user's posts and comments together.
exports.ingestUserActivity = write('ingest user activity', async (req, res) => {
  const body = pickBody(req.body, ['username', 'limit', 'cursor']);
  if (!body.username) return res.status(400).json({ message: 'username is required' });

  const result = await runIngestion({
    req, service: 'reddit', operation: 'user_activity', params: body,
    fetch: () => redditIngest.ingestUserActivity(req, body),
  });
  res.json(result);
});

// POST /api/reddit/ingest/post   { post_id | url, limit }
// Stores the post and the comment thread beneath it.
exports.ingestPostThread = write('ingest post thread', async (req, res) => {
  const body = pickBody(req.body, ['post_id', 'url', 'limit', 'cursor']);
  if (!body.post_id && !body.url) {
    return res.status(400).json({ message: 'Either post_id or url is required' });
  }

  const result = await runIngestion({
    req, service: 'reddit', operation: 'post_thread', params: body,
    fetch: () => redditIngest.ingestPostThread(req, body),
  });
  res.json(result);
});

// POST /api/reddit/ingest/rss/monitor   (and /rss/event)
// The only ingestion that works when Reddit OAuth is unconfigured upstream.
exports.ingestRssMonitor = write('ingest RSS monitor', async (req, res) => {
  const body = pickBody(req.body, [
    'query', 'keywords', 'strong_keywords', 'exclude', 'subreddits',
    'match_field', 'min_matches', 'sort', 'time_range', 'from_date', 'to_date', 'limit',
  ]);
  const event = req.path.endsWith('/event');

  const result = await runIngestion({
    req, service: 'reddit', operation: event ? 'rss_event' : 'rss_monitor', params: body,
    fetch: () => redditIngest.ingestRssMonitor(req, body, { event }),
  });
  res.json(result);
});

// ══ Stored content (this tenant's MongoDB) ═══════════════════════════════════

// GET /api/reddit/stored/content
// Query: q, kind, subreddit, author, transport, keyword, date_from, date_to, limit, offset|page
exports.listStoredContent = read('list stored content', async (req, res) => {
  const filter = { tenant_id: req.tenantId };
  const { q, kind, subreddit, author, transport, keyword, date_from, date_to } = req.query;

  if (kind) filter.kind = kind;
  if (subreddit) filter.subreddit = contains(subreddit);
  if (author) filter['author.username'] = contains(author);
  if (transport) filter.transport = transport;
  if (keyword) filter['query_context.keywords'] = keyword;
  if (q) filter.$or = [{ title: contains(q) }, { text: contains(q) }];

  const created = dateRange(date_from, date_to);
  if (created) filter.created_at = created;

  const page = await findPage(RedditContent, filter, paging(req.query), {
    sort: { created_at: -1, fetched_at: -1 },
  });

  res.json({ ...page, can_manage: canWrite(req.user) });
});

// GET /api/reddit/stored/content/:kind/:contentId
exports.getStoredContent = read('fetch stored content', async (req, res) => {
  const item = await RedditContent.findOne({
    tenant_id: req.tenantId,
    kind: req.params.kind,
    content_id: req.params.contentId,
  }).lean();

  if (!item) return res.status(404).json({ message: 'Not found in stored content' });
  res.json(item);
});

// GET /api/reddit/stored/stats
exports.getStoredStats = read('fetch stored stats', async (req, res) => {
  const [total, byKind, bySubreddit, run] = await Promise.all([
    RedditContent.countDocuments({ tenant_id: req.tenantId }),
    RedditContent.aggregate([
      { $match: { tenant_id: req.tenantId } },
      { $group: { _id: '$kind', count: { $sum: 1 } } },
      { $project: { _id: 0, kind: '$_id', count: 1 } },
    ]),
    RedditContent.aggregate([
      { $match: { tenant_id: req.tenantId, subreddit: { $ne: null } } },
      { $group: { _id: '$subreddit', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 },
      { $project: { _id: 0, subreddit: '$_id', count: 1 } },
    ]),
    lastRun(req.tenantId, 'reddit'),
  ]);

  res.json({ total_items: total, by_kind: byKind, by_subreddit: bySubreddit, last_ingestion: run, can_manage: canWrite(req.user) });
});
