import React, { useState, useEffect } from 'react';
import {
  MessagesSquare, Search, Users, Hash, Rss, Server, Info,
  Database, DownloadCloud,
} from 'lucide-react';
import {
  ToolHeader, TabBar, OperationGroup, useServiceHealth, useStoredStats, StoredNotice,
} from './unified/UnifiedToolKit';

// Reddit Intelligence — the reddit_server service of the Unified Saga API
// (upstream /reddit/*), proxied by this application's backend at /api/reddit.
//
// Everything here reads Reddit. Nothing posts, votes or comments.
//
// Two transports sit behind these operations and are kept visible rather than
// merged, because they fail independently:
//   · OAuth  — needs Reddit app credentials configured upstream
//   · RSS    — needs no credentials, but shares a hard ~1 request/minute budget

const ACCENT = 'orange';

// ── Stored content (this tenant's MongoDB) ────────────────────────────────────
// The Reddit service keeps nothing of its own, so this collection is the only
// durable record of anything fetched from Reddit.
const STORED_OPS = [
  {
    id: 'stored-content',
    method: 'GET',
    path: '/reddit/stored/content',
    upstream: 'MongoDB · reddit_content',
    label: 'Search stored Reddit content',
    description:
      'Posts, comments, subreddits and users this tenant has fetched. Filter by kind to see '
      + 'just one of them.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'keyword in title or body' },
      { name: 'kind', in: 'query', type: 'select', options: ['post', 'comment', 'subreddit', 'user'] },
      { name: 'subreddit', in: 'query', type: 'text', placeholder: 'news' },
      { name: 'author', in: 'query', type: 'text' },
      { name: 'transport', in: 'query', type: 'select', options: ['oauth', 'rss'] },
      { name: 'keyword', in: 'query', type: 'text', placeholder: 'a monitored keyword' },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'page', in: 'query', type: 'number', default: 1 },
    ],
  },
  {
    id: 'stored-item',
    method: 'GET',
    path: '/reddit/stored/content/:kind/:contentId',
    upstream: 'MongoDB · reddit_content',
    label: 'Read one stored item',
    fields: [
      { name: 'kind', in: 'path', type: 'select', required: true, options: ['post', 'comment', 'subreddit', 'user'] },
      { name: 'contentId', in: 'path', type: 'text', required: true, label: 'content_id' },
    ],
  },
  {
    id: 'stored-stats',
    method: 'GET',
    path: '/reddit/stored/stats',
    upstream: 'MongoDB · reddit_content',
    label: 'What this tenant holds',
    description: 'Totals by kind and by subreddit, and when content was last pulled in.',
    fields: [],
  },
];

// ── Ingestion ─────────────────────────────────────────────────────────────────
const INGEST_OPS = [
  {
    id: 'ingest-rss',
    method: 'POST',
    path: '/reddit/ingest/rss/monitor',
    upstream: 'Reddit RSS → MongoDB',
    label: 'Keyword monitor (no credentials needed)',
    description:
      'The only ingestion that works when Reddit OAuth is unconfigured. Shares a hard '
      + '~1 request/minute budget upstream, so a 429 here means someone else just used it.',
    writes: true,
    fields: [
      { name: 'query', in: 'body', type: 'text', placeholder: 'search terms' },
      { name: 'keywords', in: 'body', type: 'list', placeholder: 'protest, rally' },
      { name: 'strong_keywords', in: 'body', type: 'list' },
      { name: 'exclude', in: 'body', type: 'list' },
      { name: 'subreddits', in: 'body', type: 'list', placeholder: 'news, india' },
      { name: 'match_field', in: 'body', type: 'select', options: ['full', 'title'] },
      { name: 'min_matches', in: 'body', type: 'number' },
      { name: 'time_range', in: 'body', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'] },
      { name: 'limit', in: 'body', type: 'number', default: 50 },
    ],
  },
  {
    id: 'ingest-rss-event',
    method: 'POST',
    path: '/reddit/ingest/rss/event',
    upstream: 'Reddit RSS event → MongoDB',
    label: 'Event monitor (no credentials needed)',
    description: 'As above, and stores the event_signal telling you whether activity is spiking.',
    writes: true,
    fields: [
      { name: 'subreddits', in: 'body', type: 'list', placeholder: 'news, india' },
      { name: 'keywords', in: 'body', type: 'list' },
      { name: 'strong_keywords', in: 'body', type: 'list' },
      { name: 'exclude', in: 'body', type: 'list' },
      { name: 'match_field', in: 'body', type: 'select', options: ['full', 'title'] },
      { name: 'min_matches', in: 'body', type: 'number' },
      { name: 'time_range', in: 'body', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'] },
      { name: 'limit', in: 'body', type: 'number', default: 50 },
    ],
  },
  {
    id: 'ingest-search-posts',
    method: 'POST',
    path: '/reddit/ingest/search/posts',
    upstream: 'Reddit search → MongoDB',
    label: 'Search posts and store them',
    description: 'Needs Reddit OAuth configured upstream.',
    writes: true,
    fields: [
      { name: 'q', in: 'body', type: 'text', placeholder: 'search terms' },
      { name: 'keywords', in: 'body', type: 'list' },
      { name: 'subreddit', in: 'body', type: 'text' },
      { name: 'sort', in: 'body', type: 'select', options: ['relevance', 'hot', 'top', 'new', 'comments'] },
      { name: 'time', in: 'body', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'] },
      { name: 'limit', in: 'body', type: 'number', default: 25 },
    ],
  },
  {
    id: 'ingest-subreddit',
    method: 'POST',
    path: '/reddit/ingest/subreddit/posts',
    upstream: 'Reddit subreddit → MongoDB',
    label: 'Store a subreddit’s posts',
    description: 'Combine several with "+", e.g. news+worldnews.',
    writes: true,
    fields: [
      { name: 'subreddit', in: 'body', type: 'text', required: true, placeholder: 'news+worldnews' },
      { name: 'sort', in: 'body', type: 'select', options: ['hot', 'new', 'top', 'rising'] },
      { name: 'limit', in: 'body', type: 'number', default: 25 },
    ],
  },
  {
    id: 'ingest-subreddit-search',
    method: 'POST',
    path: '/reddit/ingest/search/subreddits',
    upstream: 'Reddit discovery → MongoDB',
    label: 'Discover subreddits and store them',
    writes: true,
    fields: [
      { name: 'q', in: 'body', type: 'text', required: true, placeholder: 'topic' },
      { name: 'limit', in: 'body', type: 'number', default: 25 },
    ],
  },
  {
    id: 'ingest-user',
    method: 'POST',
    path: '/reddit/ingest/user',
    upstream: 'Reddit user → MongoDB',
    label: 'Store a user’s profile and activity',
    description: 'Stores the profile plus that user’s posts and comments in one go.',
    writes: true,
    fields: [
      { name: 'username', in: 'body', type: 'text', required: true, placeholder: 'spez' },
      { name: 'limit', in: 'body', type: 'number', default: 25 },
    ],
  },
  {
    id: 'ingest-post',
    method: 'POST',
    path: '/reddit/ingest/post',
    upstream: 'Reddit post → MongoDB',
    label: 'Store a post and its comment thread',
    writes: true,
    fields: [
      { name: 'post_id', in: 'body', type: 'text', placeholder: 't3_abc123' },
      { name: 'url', in: 'body', type: 'text', placeholder: 'https://reddit.com/r/…' },
      { name: 'limit', in: 'body', type: 'number', default: 25 },
    ],
  },
];

// ── Search (OAuth transport) ──────────────────────────────────────────────────
const SEARCH_OPS = [
  {
    id: 'search',
    method: 'GET',
    path: '/reddit/search',
    upstream: 'GET /reddit/api/reddit/search',
    label: 'Unified search',
    description: 'One entry point for both kinds of result; switch with type.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'search terms' },
      { name: 'keywords', in: 'query', type: 'list', placeholder: 'comma separated' },
      { name: 'type', in: 'query', type: 'select', options: ['posts', 'subreddits'], default: 'posts' },
      { name: 'subreddit', in: 'query', type: 'text', placeholder: 'news' },
      { name: 'time', in: 'query', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'], default: 'all' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'cursor', in: 'query', type: 'text' },
    ],
  },
  {
    id: 'search-posts',
    method: 'GET',
    path: '/reddit/search/posts',
    upstream: 'GET /reddit/api/reddit/search/posts',
    label: 'Search posts',
    description: 'Global public post discovery across Reddit.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'search terms' },
      { name: 'keywords', in: 'query', type: 'list' },
      { name: 'subreddit', in: 'query', type: 'text' },
      { name: 'sort', in: 'query', type: 'select', options: ['relevance', 'hot', 'top', 'new', 'comments'], default: 'relevance' },
      { name: 'time', in: 'query', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'], default: 'all' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'cursor', in: 'query', type: 'text' },
    ],
  },
  {
    id: 'search-subreddits',
    method: 'GET',
    path: '/reddit/search/subreddits',
    upstream: 'GET /reddit/api/reddit/search/subreddits',
    label: 'Discover subreddits',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true, placeholder: 'topic' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'cursor', in: 'query', type: 'text' },
    ],
  },
];

// ── Content lookup (OAuth transport) ──────────────────────────────────────────
const CONTENT_OPS = [
  {
    id: 'get-post',
    method: 'POST',
    path: '/reddit/post',
    upstream: 'POST /reddit/api/reddit/post',
    label: 'Get post',
    description: 'By post_id or by full Reddit URL — supply either one.',
    fields: [
      { name: 'post_id', in: 'body', type: 'text', placeholder: 't3_abc123' },
      { name: 'url', in: 'body', type: 'text', placeholder: 'https://reddit.com/r/…' },
    ],
  },
  {
    id: 'post-comments',
    method: 'POST',
    path: '/reddit/post/comments',
    upstream: 'POST /reddit/api/reddit/post/comments',
    label: 'Get post comments',
    fields: [
      { name: 'post_id', in: 'body', type: 'text', required: true, placeholder: 't3_abc123' },
      { name: 'limit', in: 'body', type: 'number', placeholder: '25' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'get-comment',
    method: 'POST',
    path: '/reddit/comment',
    upstream: 'POST /reddit/api/reddit/comment',
    label: 'Get comment',
    fields: [{ name: 'comment_id', in: 'body', type: 'text', required: true, placeholder: 't1_abc123' }],
  },
  {
    id: 'resolve',
    method: 'POST',
    path: '/reddit/resolve',
    upstream: 'POST /reddit/api/reddit/resolve',
    label: 'Resolve a Reddit URL',
    description: 'Classifies the link and returns whichever of subreddit / post / comment it points at.',
    fields: [{ name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://reddit.com/r/…' }],
  },
];

// ── Subreddits (OAuth transport) ──────────────────────────────────────────────
const SUBREDDIT_OPS = [
  {
    id: 'get-subreddit',
    method: 'POST',
    path: '/reddit/subreddit',
    upstream: 'POST /reddit/api/reddit/subreddit',
    label: 'Subreddit metadata',
    fields: [{ name: 'name', in: 'body', type: 'text', required: true, placeholder: 'news' }],
  },
  {
    id: 'subreddit-access',
    method: 'POST',
    path: '/reddit/subreddit/access',
    upstream: 'POST /reddit/api/reddit/subreddit/access',
    label: 'Check subreddit is readable',
    description: 'Distinguishes private, quarantined and banned from simply missing.',
    fields: [{ name: 'subreddit', in: 'body', type: 'text', required: true, placeholder: 'news' }],
  },
  {
    id: 'subreddit-posts',
    method: 'POST',
    path: '/reddit/subreddit/posts',
    upstream: 'POST /reddit/api/reddit/subreddit/posts',
    label: 'Posts from a subreddit',
    description: 'Combine several in one call with "+", e.g. news+worldnews.',
    fields: [
      { name: 'subreddit', in: 'body', type: 'text', required: true, placeholder: 'news+worldnews' },
      { name: 'sort', in: 'body', type: 'select', options: ['hot', 'new', 'top', 'rising'] },
      { name: 'limit', in: 'body', type: 'number', placeholder: '25' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
];

// ── Users (OAuth transport) ───────────────────────────────────────────────────
const USER_OPS = [
  {
    id: 'get-user',
    method: 'POST',
    path: '/reddit/user',
    upstream: 'POST /reddit/api/reddit/user',
    label: 'User profile',
    description: 'Account age and karma totals.',
    fields: [{ name: 'username', in: 'body', type: 'text', required: true, placeholder: 'spez' }],
  },
  {
    id: 'user-posts',
    method: 'POST',
    path: '/reddit/user/posts',
    upstream: 'POST /reddit/api/reddit/user/posts',
    label: 'Posts by a user',
    fields: [
      { name: 'username', in: 'body', type: 'text', required: true },
      { name: 'limit', in: 'body', type: 'number', placeholder: '25' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'user-comments',
    method: 'POST',
    path: '/reddit/user/comments',
    upstream: 'POST /reddit/api/reddit/user/comments',
    label: 'Comments by a user',
    fields: [
      { name: 'username', in: 'body', type: 'text', required: true },
      { name: 'limit', in: 'body', type: 'number', placeholder: '25' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
];

// ── RSS monitoring (no Reddit credentials required) ───────────────────────────
const RSS_OPS = [
  {
    id: 'rss-search',
    method: 'GET',
    path: '/reddit/rss/search',
    upstream: 'GET /reddit/api/reddit/rss/search',
    label: 'RSS keyword search',
    description: 'Convenience GET form of the monitor below. Works without Reddit credentials.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'search terms' },
      { name: 'keywords', in: 'query', type: 'list', placeholder: 'protest, rally' },
      { name: 'strong_keywords', in: 'query', type: 'list' },
      { name: 'exclude', in: 'query', type: 'list' },
      { name: 'subreddit', in: 'query', type: 'text' },
      { name: 'match_field', in: 'query', type: 'select', options: ['full', 'title'], default: 'full' },
      { name: 'min_matches', in: 'query', type: 'number', default: 1 },
      { name: 'sort', in: 'query', type: 'select', options: ['new', 'hot', 'top', 'relevance'], default: 'new' },
      { name: 'time', in: 'query', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'], default: 'day' },
      { name: 'from_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 50 },
    ],
  },
  {
    id: 'rss-monitor',
    method: 'POST',
    path: '/reddit/rss/monitor',
    upstream: 'POST /reddit/api/reddit/rss/monitor',
    label: 'RSS keyword monitor',
    description: 'Body form, for longer keyword lists and multiple subreddits at once.',
    fields: [
      { name: 'query', in: 'body', type: 'text' },
      { name: 'keywords', in: 'body', type: 'list' },
      { name: 'strong_keywords', in: 'body', type: 'list' },
      { name: 'exclude', in: 'body', type: 'list' },
      { name: 'subreddits', in: 'body', type: 'list', placeholder: 'news, india' },
      { name: 'match_field', in: 'body', type: 'select', options: ['full', 'title'] },
      { name: 'min_matches', in: 'body', type: 'number' },
      { name: 'sort', in: 'body', type: 'select', options: ['new', 'hot', 'top', 'relevance'] },
      { name: 'time_range', in: 'body', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'] },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number' },
    ],
  },
  {
    id: 'rss-event',
    method: 'POST',
    path: '/reddit/rss/event',
    upstream: 'POST /reddit/api/reddit/rss/event',
    label: 'RSS event signal',
    description:
      'Same matching as the monitor, plus an event_signal object summarising whether activity '
      + 'is spiking against the configured threshold.',
    fields: [
      { name: 'subreddits', in: 'body', type: 'list', placeholder: 'news, india' },
      { name: 'keywords', in: 'body', type: 'list' },
      { name: 'strong_keywords', in: 'body', type: 'list' },
      { name: 'exclude', in: 'body', type: 'list' },
      { name: 'match_field', in: 'body', type: 'select', options: ['full', 'title'] },
      { name: 'min_matches', in: 'body', type: 'number' },
      { name: 'time_range', in: 'body', type: 'select', options: ['hour', 'day', 'week', 'month', 'year', 'all'] },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number' },
    ],
  },
];

// ── Service status ────────────────────────────────────────────────────────────
const SERVICE_OPS = [
  {
    id: 'health',
    method: 'GET',
    path: '/reddit/health',
    upstream: 'GET /reddit/health',
    label: 'Process liveness',
    fields: [],
  },
  {
    id: 'ready',
    method: 'GET',
    path: '/reddit/ready',
    upstream: 'GET /reddit/ready',
    label: 'Provider configuration check',
    description:
      'reddit_configured: false means Reddit OAuth credentials are missing upstream — '
      + 'the RSS operations still work, the OAuth ones will not.',
    fields: [],
  },
  {
    id: 'status',
    method: 'GET',
    path: '/reddit/status',
    upstream: 'GET /reddit/api/reddit/status',
    label: 'Connection and auth status',
    description: 'Whether the service is authorised, and against which account if any.',
    fields: [],
  },
];

const TABS = [
  { id: 'stored', label: 'Stored Content', icon: Database, groups: [
    { title: 'Stored content', description: 'Served from this tenant’s database. No call leaves this backend.', operations: STORED_OPS },
  ] },
  { id: 'fetch', label: 'Fetch', icon: DownloadCloud, groups: [
    { title: 'Fetch and store', description: 'Calls Reddit, then writes what comes back into the collection above.', operations: INGEST_OPS },
  ] },
  { id: 'search', label: 'Search', icon: Search, groups: [
    { title: 'Search', description: 'Discover posts and subreddits (requires Reddit OAuth upstream).', operations: SEARCH_OPS },
  ] },
  { id: 'content', label: 'Content', icon: MessagesSquare, groups: [
    { title: 'Posts and comments', description: 'Fetch specific content by id or URL.', operations: CONTENT_OPS },
  ] },
  { id: 'subreddits', label: 'Subreddits', icon: Hash, groups: [
    { title: 'Subreddits', description: 'Metadata, readability and post listings.', operations: SUBREDDIT_OPS },
  ] },
  { id: 'users', label: 'Users', icon: Users, groups: [
    { title: 'Users', description: 'Profiles and a user’s own posts and comments.', operations: USER_OPS },
  ] },
  { id: 'rss', label: 'RSS Monitoring', icon: Rss, groups: [
    { title: 'RSS monitoring', description: 'Keyword and event monitoring over Reddit’s public feeds — no credentials needed.', operations: RSS_OPS },
  ] },
  { id: 'service', label: 'Service', icon: Server, groups: [
    { title: 'Service status', description: 'Which transport is currently usable.', operations: SERVICE_OPS },
  ] },
];

export default function RedditIntelligence() {
  const [activeTab, setActiveTab] = useState('stored');
  const [health, checkHealth] = useServiceHealth('/reddit/health');
  // Permissions and stored totals come from this backend's own database, so
  // they stay correct when the external service is unreachable.
  const stored = useStoredStats('/reddit/stored/stats');

  useEffect(() => { checkHealth(); }, [checkHealth]);

  const tab = TABS.find((t) => t.id === activeTab) || TABS[0];

  return (
    <div className="p-4 space-y-4 min-h-screen bg-slate-50">
      <ToolHeader
        icon={MessagesSquare}
        title="Reddit Intelligence"
        subtitle="Read-only Reddit monitoring — posts, comments, subreddits, users, and credential-free RSS keyword/event watching."
        accent={ACCENT}
        status={health}
      />

      <StoredNotice
        service="Reddit"
        stats={stored.stats}
        failed={stored.failed}
        countKey="total_items"
        noun="items"
      />

      <div className="flex items-start gap-2 text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg p-2.5 max-w-4xl">
        <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
        <span>
          Two independent transports. The <b>RSS Monitoring</b> tab needs no Reddit credentials but
          shares a hard rate budget upstream; every other tab needs Reddit OAuth configured.
          Check <b>Service → Provider configuration</b> to see which is currently available.
        </span>
      </div>

      <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} accent={ACCENT} />

      <div className="space-y-5 max-w-4xl">
        {tab.groups.map((group) => (
          <OperationGroup key={group.title} {...group} canWrite={stored.canWrite} />
        ))}
      </div>
    </div>
  );
}
