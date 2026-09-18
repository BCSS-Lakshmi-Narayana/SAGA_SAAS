const { clientFor, tenantHeaders, SLOW_TIMEOUT_MS } = require('../unifiedApiService');
const RedditContent = require('../../models/RedditContent');
const { upsertMany, mergeSummaries } = require('./ingestRunner');

// Pulls Reddit content through the Unified API into this tenant's database.
//
// The Reddit service is a stateless gateway with no store of its own, so this
// is the only thing that makes fetched Reddit content durable. Every read in
// the tool comes back from RedditContent.
const api = () => clientFor('reddit');

const KEY = ['kind', 'content_id'];

// FastAPI reads repeated query keys for list params; axios's bracket form would
// be rejected as unknown.
const serializeParams = (params) => {
  const search = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) value.forEach((v) => v !== '' && search.append(key, v));
    else search.append(key, value);
  });
  return search.toString();
};

const asDate = (value) => {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const author = (a) => (typeof a === 'string'
  ? { username: a }
  : { username: a?.username || a?.name, id: a?.id });

function normalizePost(post, context, transport, fetchedBy) {
  return {
    kind: 'post',
    content_id: post.id,
    transport,
    subreddit: post.subreddit,
    title: post.title,
    text: post.text ?? post.selftext ?? post.summary,
    author: author(post.author),
    url: post.url ?? post.link,
    permalink: post.permalink,
    created_at: asDate(post.created_at ?? post.published ?? post.created_utc),
    score: post.score,
    upvote_ratio: post.upvote_ratio,
    num_comments: post.num_comments,
    media: Array.isArray(post.media) ? post.media : undefined,
    query_context: context,
    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

function normalizeComment(comment, context, fetchedBy) {
  return {
    kind: 'comment',
    content_id: comment.id,
    transport: 'oauth',
    text: comment.text,
    author: author(comment.author),
    url: comment.url,
    created_at: asDate(comment.created_at),
    score: comment.score,
    post_id: comment.post_id,
    parent_id: comment.parent_id,
    query_context: context,
    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

function normalizeSubreddit(sub, context, fetchedBy) {
  return {
    kind: 'subreddit',
    content_id: sub.name || sub.display_name || sub.id,
    transport: 'oauth',
    subreddit: sub.display_name || sub.name,
    title: sub.title,
    text: sub.description,
    url: sub.url,
    subscribers: sub.subscribers,
    over18: sub.over18,
    query_context: context,
    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

function normalizeUser(user, context, fetchedBy) {
  return {
    kind: 'user',
    content_id: user.username || user.id,
    transport: 'oauth',
    author: { username: user.username, id: user.id },
    created_at: asDate(user.created_at),
    link_karma: user.link_karma,
    comment_karma: user.comment_karma,
    query_context: context,
    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

const store = (req, records) => upsertMany(RedditContent, req.tenantId, records, KEY);
const who = (req) => req.user?.email || req.user?.id;

/** Global post search (OAuth). Query: q / keywords, subreddit, sort, time, limit. */
async function ingestSearchPosts(req, query = {}) {
  const params = {
    q: query.q,
    keywords: query.keywords,
    subreddit: query.subreddit,
    sort: query.sort,
    time: query.time,
    limit: query.limit,
    cursor: query.cursor,
  };

  const { data } = await api().get('/api/reddit/search/posts', {
    params, paramsSerializer: serializeParams, ...tenantHeaders(req),
  });

  const context = { query: query.q, keywords: query.keywords, operation: 'search_posts' };
  const items = data?.items || [];
  const summary = await store(req, items.map((p) => normalizePost(p, context, 'oauth', who(req))));
  summary.cursor = data?.cursor;
  return summary;
}

/** Subreddit discovery (OAuth). */
async function ingestSearchSubreddits(req, query = {}) {
  const { data } = await api().get('/api/reddit/search/subreddits', {
    params: { q: query.q, limit: query.limit, cursor: query.cursor },
    ...tenantHeaders(req),
  });

  const context = { query: query.q, operation: 'search_subreddits' };
  const items = data?.items || [];
  const summary = await store(req, items.map((s) => normalizeSubreddit(s, context, who(req))));
  summary.cursor = data?.cursor;
  return summary;
}

/** Posts from one subreddit, or several combined with '+'. */
async function ingestSubredditPosts(req, body = {}) {
  const { data } = await api().post('/api/reddit/subreddit/posts', {
    subreddit: body.subreddit,
    sort: body.sort,
    limit: body.limit,
    cursor: body.cursor,
  }, tenantHeaders(req));

  const context = { query: body.subreddit, operation: 'subreddit_posts' };
  const items = data?.items || [];
  const summary = await store(req, items.map((p) => normalizePost(p, context, 'oauth', who(req))));
  summary.cursor = data?.cursor;
  return summary;
}

/** Everything one user has posted and commented, stored together. */
async function ingestUserActivity(req, body = {}) {
  const { username, limit, cursor } = body;
  const context = { query: username, operation: 'user_activity' };

  const [profile, posts, comments] = await Promise.all([
    api().post('/api/reddit/user', { username }, tenantHeaders(req))
      .then((r) => r.data).catch(() => null),
    api().post('/api/reddit/user/posts', { username, limit, cursor }, tenantHeaders(req))
      .then((r) => r.data).catch(() => ({ items: [] })),
    api().post('/api/reddit/user/comments', { username, limit, cursor }, tenantHeaders(req))
      .then((r) => r.data).catch(() => ({ items: [] })),
  ]);

  const records = [
    ...(profile ? [normalizeUser(profile, context, who(req))] : []),
    ...(posts?.items || []).map((p) => normalizePost(p, context, 'oauth', who(req))),
    ...(comments?.items || []).map((c) => normalizeComment(c, context, who(req))),
  ];

  return store(req, records);
}

/** A post and the comments beneath it. */
async function ingestPostThread(req, body = {}) {
  const { post_id, url, limit, cursor } = body;
  const context = { query: post_id || url, operation: 'post_thread' };

  const { data: post } = await api().post('/api/reddit/post',
    post_id ? { post_id } : { url }, tenantHeaders(req));

  const resolvedId = post?.id || post_id;
  const { data: comments } = await api().post('/api/reddit/post/comments',
    { post_id: resolvedId, limit, cursor }, tenantHeaders(req))
    .catch(() => ({ data: { items: [] } }));

  const records = [
    ...(post ? [normalizePost(post, context, 'oauth', who(req))] : []),
    ...((comments?.items) || []).map((c) => normalizeComment(c, context, who(req))),
  ];

  return store(req, records);
}

/**
 * Keyword monitoring over Reddit's public RSS.
 *
 * Needs no Reddit credentials, which makes it the only ingestion that works
 * when OAuth is unconfigured upstream — but it shares a hard ~1 request/minute
 * budget across every caller of that service, so a 429 here is expected under
 * load and is surfaced rather than retried.
 */
async function ingestRssMonitor(req, body = {}, { event = false } = {}) {
  const path = event ? '/api/reddit/rss/event' : '/api/reddit/rss/monitor';
  const payload = {
    query: body.query,
    keywords: body.keywords,
    strong_keywords: body.strong_keywords,
    exclude: body.exclude,
    subreddits: body.subreddits,
    match_field: body.match_field,
    min_matches: body.min_matches,
    sort: body.sort,
    time_range: body.time_range,
    from_date: body.from_date,
    to_date: body.to_date,
    limit: body.limit,
  };

  // The upstream paces every outbound RSS request through a global gate and
  // will hold a request in its queue for up to REDDIT_RSS_MAX_QUEUE_WAIT_SECONDS
  // (55s by default) before giving up. The ordinary 30s timeout cuts that off
  // mid-wait and reports a timeout for a request that was about to succeed.
  const { data } = await api().post(path, payload, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });

  const context = {
    query: body.query,
    keywords: body.keywords,
    operation: event ? 'rss_event' : 'rss_monitor',
  };

  const records = (data?.posts || []).map((p) => {
    const record = normalizePost(p, context, 'rss', who(req));
    // RSS posts have no Reddit id of their own; the permalink is what uniquely
    // identifies them, so it doubles as the key.
    if (!record.content_id) record.content_id = p.link || p.url || p.id;
    if (event && data.event_signal) record.event_signal = data.event_signal;
    return record;
  });

  const summary = await store(req, records);
  summary.event_signal = data?.event_signal;
  summary.authenticated = data?.authenticated;
  return summary;
}

module.exports = {
  ingestSearchPosts,
  ingestSearchSubreddits,
  ingestSubredditPosts,
  ingestUserActivity,
  ingestPostThread,
  ingestRssMonitor,
  mergeSummaries,
};
