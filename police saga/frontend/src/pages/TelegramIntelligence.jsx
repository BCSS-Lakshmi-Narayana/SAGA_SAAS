import React, { useState, useEffect } from 'react';
import {
  Send, Radio, MessageSquare, Search, Compass, Bell, Plug, Server,
  KeyRound, Info, Database, DownloadCloud,
} from 'lucide-react';
import {
  ToolHeader, TabBar, OperationGroup, useServiceHealth, useStoredStats, StoredNotice,
} from './unified/UnifiedToolKit';

// Telegram Intelligence — the telegram_poc service of the Unified Saga API
// (upstream /telegram/*), proxied by this application's backend at
// /api/telegram.
//
// The upstream owns a single already-authenticated Telegram account; this
// application never handles Telegram credentials or sessions itself.
//
// Operations fall into three families that behave very differently:
//   Stored    database reads — fast, no Telegram traffic
//   Live      real MTProto calls — slow, rate-limited, sometimes quota-metered
//   Operator  account login — platform administrators only

const ACCENT = 'sky';

// ── Stored messages (this tenant's MongoDB) ───────────────────────────────────
// The upstream collects into one SQLite shared by every tenant; this collection
// is what makes a tenant's view its own.
const STORED_OPS = [
  {
    id: 'stored-messages',
    method: 'GET',
    path: '/telegram/stored/messages',
    upstream: 'MongoDB · telegram_messages',
    label: 'Search stored messages',
    description: 'Every message this tenant has ingested, whatever route brought it in.',
    fields: [
      { name: 'q', in: 'query', type: 'text', placeholder: 'keyword in message text' },
      { name: 'channel', in: 'query', type: 'text', placeholder: 'channel name or username' },
      { name: 'channel_id', in: 'query', type: 'text' },
      { name: 'source_id', in: 'query', type: 'number' },
      { name: 'sender_username', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'origin', in: 'query', type: 'select', options: ['monitor', 'live_search', 'provider'] },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 25 },
      { name: 'page', in: 'query', type: 'number', default: 1 },
    ],
  },
  {
    id: 'stored-message',
    method: 'GET',
    path: '/telegram/stored/messages/:channelId/:messageId',
    upstream: 'MongoDB · telegram_messages',
    label: 'Read one stored message',
    description: 'Keyed by channel and Telegram’s own message number, which restarts per channel.',
    fields: [
      { name: 'channelId', in: 'path', type: 'text', required: true, label: 'channel_id' },
      { name: 'messageId', in: 'path', type: 'number', required: true, label: 'telegram_message_id' },
    ],
  },
  {
    id: 'stored-channels',
    method: 'GET',
    path: '/telegram/stored/channels',
    upstream: 'MongoDB · aggregated from telegram_messages',
    label: 'Channels held by this tenant',
    description: 'Derived from the stored messages, with counts and the date range covered.',
    fields: [{ name: 'limit', in: 'query', type: 'number', default: 100 }],
  },
  {
    id: 'stored-stats',
    method: 'GET',
    path: '/telegram/stored/stats',
    upstream: 'MongoDB · telegram_messages',
    label: 'What this tenant holds',
    fields: [],
  },
];

// ── Ingestion ─────────────────────────────────────────────────────────────────
const INGEST_OPS = [
  {
    id: 'ingest-messages',
    method: 'POST',
    path: '/telegram/ingest/messages',
    upstream: 'Telegram collected messages → MongoDB',
    label: 'Import collected messages',
    description:
      'Copies across what the upstream has already collected on its schedule, from every '
      + 'source at once. Filter it down if you only want part of that.',
    writes: true,
    fields: [
      { name: 'limit', in: 'body', type: 'number', default: 200 },
      { name: 'source_id', in: 'body', type: 'number' },
      { name: 'keyword', in: 'body', type: 'text' },
      { name: 'sender_username', in: 'body', type: 'text' },
      { name: 'media_type', in: 'body', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'date_from', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
    ],
  },
  {
    id: 'ingest-source',
    method: 'POST',
    path: '/telegram/ingest/sources/:sourceId',
    upstream: 'Telegram source messages → MongoDB',
    label: 'Import one source’s messages',
    description:
      'A source only has messages to import once it has been registered AND monitoring has '
      + 'run at least once — check Sources → Monitoring status if this returns nothing.',
    writes: true,
    fields: [
      { name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' },
      { name: 'limit', in: 'body', type: 'number', default: 200 },
      { name: 'keyword', in: 'body', type: 'text' },
      { name: 'date_from', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
    ],
  },
  {
    id: 'ingest-global-search',
    method: 'POST',
    path: '/telegram/ingest/search/global',
    upstream: 'Telegram-wide search → MongoDB',
    label: 'Search Telegram and store the hits',
    description:
      'Live search across Telegram, not just registered sources. Metered against a shared '
      + 'daily quota — the remaining allowance comes back with the result.',
    writes: true,
    fields: [
      { name: 'q', in: 'body', type: 'text', required: true, placeholder: 'keyword' },
      { name: 'channel_username', in: 'body', type: 'text' },
      { name: 'channel_id', in: 'body', type: 'text' },
      { name: 'media_type', in: 'body', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number', default: 20 },
    ],
  },
  {
    id: 'ingest-channel-search',
    method: 'POST',
    path: '/telegram/ingest/channels/:channelId/search',
    upstream: 'Telegram channel search → MongoDB',
    label: 'Search one channel and store the hits',
    description: 'Works whether or not the channel is registered as a source.',
    writes: true,
    fields: [
      { name: 'channelId', in: 'path', type: 'text', required: true, label: 'channel_id' },
      { name: 'q', in: 'body', type: 'text', required: true },
      { name: 'sender_username', in: 'body', type: 'text' },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number', default: 20 },
    ],
  },
  {
    id: 'ingest-sources-search',
    method: 'POST',
    path: '/telegram/ingest/search/sources',
    upstream: 'Telegram multi-source search → MongoDB',
    label: 'Search selected sources and store the hits',
    description: 'Leave source_ids empty to search every monitoring-enabled source.',
    writes: true,
    fields: [
      { name: 'q', in: 'body', type: 'text', required: true },
      { name: 'source_ids', in: 'body', type: 'list', placeholder: '1, 2, 3' },
      { name: 'media_type', in: 'body', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number', default: 20 },
    ],
  },
  {
    id: 'ingest-channel-messages',
    method: 'POST',
    path: '/telegram/ingest/channel/messages',
    upstream: 'Telegram provider fetch → MongoDB',
    label: 'Import a channel’s recent messages',
    description:
      'A live listing rather than a search, and the one import that needs no registered '
      + 'source and no prior collection upstream.',
    writes: true,
    fields: [
      { name: 'username', in: 'body', type: 'text', placeholder: 'somechannel' },
      { name: 'channel_id', in: 'body', type: 'text' },
      { name: 'limit', in: 'body', type: 'number', default: 20 },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
];

// ── Sources ───────────────────────────────────────────────────────────────────
const SOURCE_OPS = [
  {
    id: 'list-sources',
    method: 'GET',
    path: '/telegram/sources',
    upstream: 'GET /telegram/api/sources',
    label: 'List sources',
    description: 'Registered channels, groups, bots and users. Database read.',
    fields: [
      { name: 'limit', in: 'query', type: 'number', default: 100 },
      { name: 'offset', in: 'query', type: 'number', default: 0 },
    ],
  },
  {
    id: 'create-source',
    method: 'POST',
    path: '/telegram/sources',
    upstream: 'POST /telegram/api/sources',
    label: 'Register a source',
    description:
      'Resolves the identifier against live Telegram and probes accessibility, so it takes '
      + 'a few seconds. Accepts a username, a t.me link or a numeric channel id.',
    writes: true,
    fields: [
      { name: 'identifier', in: 'body', type: 'text', required: true, placeholder: 'somechannel' },
      { name: 'source_type', in: 'body', type: 'select', options: ['channel', 'group', 'user', 'bot'] },
      { name: 'monitoring_enabled', in: 'body', type: 'boolean' },
    ],
  },
  {
    id: 'get-source',
    method: 'GET',
    path: '/telegram/sources/:sourceId',
    upstream: 'GET /telegram/api/sources/{source_id}',
    label: 'Get source',
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'update-source',
    method: 'PATCH',
    path: '/telegram/sources/:sourceId',
    upstream: 'PATCH /telegram/api/sources/{source_id}',
    label: 'Update source',
    description: 'Re-fetch with Get source afterwards to confirm — persistence is unreliable upstream.',
    writes: true,
    fields: [
      { name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' },
      { name: 'monitoring_enabled', in: 'body', type: 'boolean' },
      { name: 'title', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'delete-source',
    method: 'DELETE',
    path: '/telegram/sources/:sourceId',
    upstream: 'DELETE /telegram/api/sources/{source_id}',
    label: 'Delete source',
    description: 'Irreversible, and cascades to the source’s stored messages and media.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
];

const ACCESS_OPS = [
  {
    id: 'access-status',
    method: 'GET',
    path: '/telegram/sources/:sourceId/access-status',
    upstream: 'GET /telegram/api/sources/{source_id}/access-status',
    label: 'Stored access status',
    description: 'Database read — no Telegram call.',
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'check-access',
    method: 'POST',
    path: '/telegram/sources/:sourceId/check-access',
    upstream: 'POST /telegram/api/sources/{source_id}/check-access',
    label: 'Re-probe access now',
    description: 'Live Telegram call; refreshes the stored status.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'request-access',
    method: 'POST',
    path: '/telegram/sources/:sourceId/request-access',
    upstream: 'POST /telegram/api/sources/{source_id}/request-access',
    label: 'Request access to a private source',
    description: 'Sends a real join request from the backing account. Idempotent upstream.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
];

const MONITORING_OPS = [
  {
    id: 'monitoring-status',
    method: 'GET',
    path: '/telegram/sources/:sourceId/monitoring-status',
    upstream: 'GET /telegram/api/sources/{source_id}/monitoring-status',
    label: 'Monitoring status',
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'start-monitoring',
    method: 'POST',
    path: '/telegram/sources/:sourceId/monitoring/start',
    upstream: 'POST /telegram/api/sources/{source_id}/monitoring/start',
    label: 'Start monitoring',
    description: 'Enables background collection and runs one immediate pass.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'stop-monitoring',
    method: 'POST',
    path: '/telegram/sources/:sourceId/monitoring/stop',
    upstream: 'POST /telegram/api/sources/{source_id}/monitoring/stop',
    label: 'Stop monitoring',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
];

const BACKFILL_OPS = [
  {
    id: 'start-backfill',
    method: 'POST',
    path: '/telegram/sources/:sourceId/backfill',
    upstream: 'POST /telegram/api/sources/{source_id}/backfill',
    label: 'Start historical backfill',
    description:
      'Queues a job that walks backward through the source’s history. Not restart-safe '
      + 'upstream — a job left RUNNING when the service restarts stays that way, so check its '
      + 'status rather than assuming progress.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'list-backfill',
    method: 'GET',
    path: '/telegram/sources/:sourceId/backfill',
    upstream: 'GET /telegram/api/sources/{source_id}/backfill',
    label: 'List backfill jobs',
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
  {
    id: 'get-backfill',
    method: 'GET',
    path: '/telegram/sources/:sourceId/backfill/:jobId',
    upstream: 'GET /telegram/api/sources/{source_id}/backfill/{job_id}',
    label: 'Poll one backfill job',
    fields: [
      { name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' },
      { name: 'jobId', in: 'path', type: 'number', required: true, label: 'job_id' },
    ],
  },
];

// ── Stored messages ───────────────────────────────────────────────────────────
const MESSAGE_OPS = [
  {
    id: 'list-messages',
    method: 'GET',
    path: '/telegram/messages',
    upstream: 'GET /telegram/api/messages',
    label: 'Search stored messages (all sources)',
    description: 'Database read across everything collected so far. Never calls Telegram.',
    fields: [
      { name: 'keyword', in: 'query', type: 'text' },
      { name: 'source_id', in: 'query', type: 'number' },
      { name: 'sender_username', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 50 },
      { name: 'offset', in: 'query', type: 'number', default: 0 },
    ],
  },
  {
    id: 'source-messages',
    method: 'GET',
    path: '/telegram/sources/:sourceId/messages',
    upstream: 'GET /telegram/api/sources/{source_id}/messages',
    label: 'Stored messages for one source',
    fields: [
      { name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' },
      { name: 'keyword', in: 'query', type: 'text' },
      { name: 'sender_username', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'date_from', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'date_to', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 50 },
      { name: 'offset', in: 'query', type: 'number', default: 0 },
    ],
  },
  {
    id: 'get-message',
    method: 'GET',
    path: '/telegram/messages/:messageId',
    upstream: 'GET /telegram/api/messages/{message_id}',
    label: 'Get one stored message',
    description: 'By local row id — not Telegram’s own message number.',
    fields: [{ name: 'messageId', in: 'path', type: 'number', required: true, label: 'message_id' }],
  },
];

// ── Live search ───────────────────────────────────────────────────────────────
const SEARCH_OPS = [
  {
    id: 'search-global',
    method: 'GET',
    path: '/telegram/search/global',
    upstream: 'GET /telegram/api/telegram/search/global',
    label: 'Telegram-wide search',
    description:
      'Searches across Telegram, not just registered sources. The underlying method is metered '
      + 'against a shared daily quota — watch the quota field in the response.',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true, placeholder: 'keyword' },
      { name: 'channel_username', in: 'query', type: 'text' },
      { name: 'channel_id', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'sort', in: 'query', type: 'select', options: ['date_desc', 'date_asc'], default: 'date_desc' },
      { name: 'from_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
      { name: 'cursor', in: 'query', type: 'text' },
      { name: 'include_raw', in: 'query', type: 'boolean' },
    ],
  },
  {
    id: 'search-source',
    method: 'GET',
    path: '/telegram/sources/:sourceId/search',
    upstream: 'GET /telegram/api/sources/{source_id}/search',
    label: 'Live search inside a registered source',
    fields: [
      { name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' },
      { name: 'q', in: 'query', type: 'text', required: true },
      { name: 'sender_username', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'from_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
      { name: 'cursor', in: 'query', type: 'text' },
      { name: 'include_raw', in: 'query', type: 'boolean' },
    ],
  },
  {
    id: 'search-channel',
    method: 'GET',
    path: '/telegram/channels/:channelId/search',
    upstream: 'GET /telegram/api/telegram/channels/{channel_id}/search',
    label: 'Live search inside any channel',
    description: 'Works whether or not the channel is registered as a source.',
    fields: [
      { name: 'channelId', in: 'path', type: 'text', required: true, label: 'channel_id' },
      { name: 'q', in: 'query', type: 'text', required: true },
      { name: 'sender_username', in: 'query', type: 'text' },
      { name: 'media_type', in: 'query', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'from_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'query', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
      { name: 'cursor', in: 'query', type: 'text' },
      { name: 'include_raw', in: 'query', type: 'boolean' },
    ],
  },
  {
    id: 'search-sources',
    method: 'POST',
    path: '/telegram/search/sources',
    upstream: 'POST /telegram/api/telegram/search/sources',
    label: 'Search across selected sources',
    description:
      'Leave source_ids empty to search every monitoring-enabled source. Runs sequentially '
      + 'upstream, so response time scales with how many are searched.',
    fields: [
      { name: 'q', in: 'body', type: 'text', required: true },
      { name: 'source_ids', in: 'body', type: 'list', placeholder: '1, 2, 3' },
      { name: 'sender_username', in: 'body', type: 'text' },
      { name: 'media_type', in: 'body', type: 'select', options: ['photo', 'document', 'video', 'audio', 'voice'] },
      { name: 'from_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'to_date', in: 'body', type: 'text', placeholder: 'YYYY-MM-DD' },
      { name: 'limit', in: 'body', type: 'number' },
      { name: 'cursor', in: 'body', type: 'text' },
      { name: 'include_raw', in: 'body', type: 'boolean' },
    ],
  },
  {
    id: 'save-result',
    method: 'POST',
    path: '/telegram/search/results/save',
    upstream: 'POST /telegram/api/telegram/search/results/save',
    label: 'Save a search result',
    description:
      'The only operation that persists a live search hit — ordinary searches store nothing. '
      + 'Idempotent: inserted: false means it was already saved.',
    writes: true,
    fields: [
      { name: 'identifier', in: 'body', type: 'text', required: true, placeholder: 'somechannel' },
      { name: 'telegram_message_id', in: 'body', type: 'number', required: true },
      { name: 'collection_method', in: 'body', type: 'text', placeholder: 'manual' },
      { name: 'monitoring_enabled', in: 'body', type: 'boolean' },
    ],
  },
];

// ── Discovery ─────────────────────────────────────────────────────────────────
const DISCOVERY_OPS = [
  {
    id: 'discover-channels',
    method: 'GET',
    path: '/telegram/channels/search',
    upstream: 'GET /telegram/api/telegram/channels/search',
    label: 'Discover channels and groups',
    description: 'Finds channels by keyword. This searches names, not message content.',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true, placeholder: 'news' },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
    ],
  },
  {
    id: 'register-channel',
    method: 'POST',
    path: '/telegram/channels/:telegramId/register',
    upstream: 'POST /telegram/api/telegram/channels/{telegram_id}/register',
    label: 'Register a discovered channel',
    description: 'Turns a discovery hit straight into a registered source.',
    writes: true,
    fields: [
      { name: 'telegramId', in: 'path', type: 'text', required: true, label: 'telegram_id' },
      { name: 'monitoring_enabled', in: 'query', type: 'boolean', default: true },
    ],
  },
  {
    id: 'extract-links',
    method: 'POST',
    path: '/telegram/discovery/extract-links',
    upstream: 'POST /telegram/api/telegram/discovery/extract-links',
    label: 'Extract Telegram links from text',
    description: 'Pure text parsing — no network calls, safe to run freely.',
    fields: [{ name: 'text', in: 'body', type: 'textarea', required: true, placeholder: 'Paste text containing t.me links…' }],
  },
  {
    id: 'join-invite',
    method: 'POST',
    path: '/telegram/invites/join',
    upstream: 'POST /telegram/api/telegram/invites/join',
    label: 'Join by invite link',
    description: 'Joins (or requests to join) and registers the result as a source.',
    writes: true,
    fields: [{ name: 'identifier', in: 'body', type: 'text', required: true, placeholder: 'https://t.me/+abc123' }],
  },
];

// ── Notifications and bots ────────────────────────────────────────────────────
const NOTIFICATION_OPS = [
  {
    id: 'list-notifications',
    method: 'GET',
    path: '/telegram/notifications',
    upstream: 'GET /telegram/api/notifications',
    label: 'List notifications',
    description: 'System events such as a source’s access status changing.',
    fields: [
      { name: 'unread_only', in: 'query', type: 'boolean' },
      { name: 'limit', in: 'query', type: 'number', default: 50 },
      { name: 'offset', in: 'query', type: 'number', default: 0 },
    ],
  },
  {
    id: 'mark-read',
    method: 'POST',
    path: '/telegram/notifications/:notificationId/read',
    upstream: 'POST /telegram/api/notifications/{notification_id}/read',
    label: 'Mark notification read',
    description: 'Re-list afterwards to confirm — persistence is unreliable upstream.',
    writes: true,
    fields: [{ name: 'notificationId', in: 'path', type: 'number', required: true, label: 'notification_id' }],
  },
];

const BOT_OPS = [
  {
    id: 'start-bot',
    method: 'POST',
    path: '/telegram/bots/:sourceId/start',
    upstream: 'POST /telegram/api/telegram/bots/{source_id}/start',
    label: 'Start a registered bot',
    description:
      'Sends a real /start to the bot from the backing account and returns its reply, buttons '
      + 'and any links it revealed. The source must already be registered as a bot.',
    writes: true,
    fields: [{ name: 'sourceId', in: 'path', type: 'number', required: true, label: 'source_id' }],
  },
];

// ── Provider API (live, never touches local storage) ──────────────────────────
const PROVIDER_OPS = [
  {
    id: 'provider-channel',
    method: 'POST',
    path: '/telegram/provider/channel',
    upstream: 'POST /telegram/api/telegram/channel',
    label: 'Resolve channel metadata',
    description: 'Supply any one of username, url or channel_id.',
    fields: [
      { name: 'username', in: 'body', type: 'text', placeholder: 'somechannel' },
      { name: 'url', in: 'body', type: 'text', placeholder: 'https://t.me/somechannel' },
      { name: 'channel_id', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'provider-access',
    method: 'POST',
    path: '/telegram/provider/channel/access',
    upstream: 'POST /telegram/api/telegram/channel/access',
    label: 'Can this account read the channel?',
    fields: [
      { name: 'username', in: 'body', type: 'text' },
      { name: 'url', in: 'body', type: 'text' },
      { name: 'channel_id', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'provider-messages',
    method: 'POST',
    path: '/telegram/provider/channel/messages',
    upstream: 'POST /telegram/api/telegram/channel/messages',
    label: 'Recent channel messages',
    description: 'A live listing, not a keyword search. Page back with the returned cursor.',
    fields: [
      { name: 'username', in: 'body', type: 'text' },
      { name: 'channel_id', in: 'body', type: 'text' },
      { name: 'limit', in: 'body', type: 'number', placeholder: '20' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'provider-message',
    method: 'POST',
    path: '/telegram/provider/message',
    upstream: 'POST /telegram/api/telegram/message',
    label: 'Single message',
    description: 'By url, or by channel_id plus message_id.',
    fields: [
      { name: 'url', in: 'body', type: 'text', placeholder: 'https://t.me/somechannel/4821' },
      { name: 'channel_id', in: 'body', type: 'text' },
      { name: 'message_id', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'provider-replies',
    method: 'POST',
    path: '/telegram/provider/message/replies',
    upstream: 'POST /telegram/api/telegram/message/replies',
    label: 'Replies under a message',
    description: 'Only yields results when the channel has a linked discussion group.',
    fields: [
      { name: 'channel_id', in: 'body', type: 'text', required: true },
      { name: 'message_id', in: 'body', type: 'text', required: true },
      { name: 'limit', in: 'body', type: 'number', placeholder: '20' },
      { name: 'cursor', in: 'body', type: 'text' },
    ],
  },
  {
    id: 'provider-resolve',
    method: 'POST',
    path: '/telegram/provider/resolve',
    upstream: 'POST /telegram/api/telegram/resolve',
    label: 'Resolve any t.me link',
    description: 'Classifies the link as a channel, a message or an invite.',
    fields: [{ name: 'url', in: 'body', type: 'text', required: true, placeholder: 'https://t.me/…' }],
  },
  {
    id: 'provider-join',
    method: 'POST',
    path: '/telegram/provider/invite/join',
    upstream: 'POST /telegram/api/telegram/invite/join',
    label: 'Join via invite (provider)',
    description: 'Joins and returns the channel, but does NOT register a source — use Discovery for that.',
    writes: true,
    fields: [{ name: 'invite', in: 'body', type: 'text', required: true, placeholder: 'https://t.me/+abc123' }],
  },
  {
    id: 'provider-search-channels',
    method: 'GET',
    path: '/telegram/provider/search/channels',
    upstream: 'GET /telegram/api/telegram/search/channels',
    label: 'Discover channels (provider)',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
    ],
  },
  {
    id: 'provider-search-messages',
    method: 'GET',
    path: '/telegram/provider/search/messages',
    upstream: 'GET /telegram/api/telegram/search/messages',
    label: 'Keyword search across messages (provider)',
    fields: [
      { name: 'q', in: 'query', type: 'text', required: true },
      { name: 'limit', in: 'query', type: 'number', default: 20 },
      { name: 'cursor', in: 'query', type: 'text' },
    ],
  },
];

const MEDIA_OPS = [
  {
    id: 'channel-photo',
    method: 'GET',
    path: '/telegram/channels/:channelId/photo',
    upstream: 'GET /telegram/api/telegram/channels/{channel_id}/photo',
    label: 'Channel profile photo',
    description: 'Returns image bytes rather than JSON — open the URL directly to view it.',
    fields: [{ name: 'channelId', in: 'path', type: 'text', required: true, label: 'channel_id' }],
  },
  {
    id: 'message-media',
    method: 'GET',
    path: '/telegram/channels/:channelId/messages/:messageId/media',
    upstream: 'GET /telegram/api/telegram/channels/{channel_id}/messages/{message_id}/media',
    label: 'Message attachment',
    description: 'Fetches a message’s photo, video or document on demand. Returns raw bytes.',
    fields: [
      { name: 'channelId', in: 'path', type: 'text', required: true, label: 'channel_id' },
      { name: 'messageId', in: 'path', type: 'text', required: true, label: 'message_id' },
    ],
  },
];

// ── Account and service ───────────────────────────────────────────────────────
const AUTH_OPS = [
  {
    id: 'send-code',
    method: 'POST',
    path: '/telegram/auth/send-code',
    upstream: 'POST /telegram/api/telegram/auth/send-code',
    label: 'Send login code',
    description:
      'Triggers a real SMS from Telegram to the backing account. Calling this repeatedly can get '
      + 'the account rate-limited by Telegram itself — use it only during setup or after the '
      + 'session is reported invalid.',
    writes: true,
    fields: [{ name: 'phone', in: 'body', type: 'text', required: true, placeholder: '+919876543210' }],
  },
  {
    id: 'verify-code',
    method: 'POST',
    path: '/telegram/auth/verify-code',
    upstream: 'POST /telegram/api/telegram/auth/verify-code',
    label: 'Verify login code',
    description: 'If the response says requires_password, complete the step below.',
    writes: true,
    fields: [
      { name: 'phone', in: 'body', type: 'text', required: true, placeholder: '+919876543210' },
      { name: 'code', in: 'body', type: 'text', required: true, placeholder: '12345' },
    ],
  },
  {
    id: 'verify-password',
    method: 'POST',
    path: '/telegram/auth/verify-password',
    upstream: 'POST /telegram/api/telegram/auth/verify-password',
    label: 'Verify 2FA password',
    description: 'Only needed when the account has two-factor authentication enabled.',
    writes: true,
    fields: [{ name: 'password', in: 'body', type: 'text', required: true }],
  },
];

const SERVICE_OPS = [
  {
    id: 'status',
    method: 'GET',
    path: '/telegram/status',
    upstream: 'GET /telegram/api/telegram/status',
    label: 'Connection and account status',
    description:
      'session_invalid: true means the backing account must be logged in again — no tenant-level '
      + 'action can fix it.',
    fields: [],
  },
  {
    id: 'health',
    method: 'GET',
    path: '/telegram/health',
    upstream: 'GET /telegram/health',
    label: 'Service health',
    fields: [],
  },
  {
    id: 'ready',
    method: 'GET',
    path: '/telegram/ready',
    upstream: 'GET /telegram/ready',
    label: 'Readiness probe',
    fields: [],
  },
];

const TABS = [
  { id: 'stored', label: 'Stored Messages', icon: Database, groups: [
    { title: 'Stored messages', description: 'Served from this tenant’s database. No call leaves this backend.', operations: STORED_OPS },
  ] },
  { id: 'fetch', label: 'Fetch', icon: DownloadCloud, groups: [
    { title: 'Fetch and store', description: 'Calls Telegram through the upstream, then writes the messages into the collection above.', operations: INGEST_OPS },
  ] },
  { id: 'sources', label: 'Sources', icon: Radio, groups: [
    { title: 'Sources', description: 'Channels, groups, bots and users this service tracks.', operations: SOURCE_OPS },
    { title: 'Access', description: 'Whether the backing account can read a source.', operations: ACCESS_OPS },
    { title: 'Monitoring', description: 'Background collection for a source.', operations: MONITORING_OPS },
    { title: 'Backfill', description: 'Collect history older than monitoring has reached.', operations: BACKFILL_OPS },
  ] },
  { id: 'messages', label: 'Messages', icon: MessageSquare, groups: [
    { title: 'Stored messages', description: 'Database reads over already-collected messages.', operations: MESSAGE_OPS },
  ] },
  { id: 'search', label: 'Live Search', icon: Search, groups: [
    { title: 'Live search', description: 'Real MTProto searches — slower than the stored reads above.', operations: SEARCH_OPS },
  ] },
  { id: 'discovery', label: 'Discovery', icon: Compass, groups: [
    { title: 'Discovery', description: 'Find new channels and bring them under monitoring.', operations: DISCOVERY_OPS },
  ] },
  { id: 'notifications', label: 'Notifications', icon: Bell, groups: [
    { title: 'Notifications', description: 'System-generated events.', operations: NOTIFICATION_OPS },
    { title: 'Bots', description: 'Interact with a registered bot.', operations: BOT_OPS },
  ] },
  { id: 'provider', label: 'Provider API', icon: Plug, groups: [
    { title: 'Provider API', description: 'Live lookups that never read or write local storage.', operations: PROVIDER_OPS },
    { title: 'Media', description: 'On-demand binary fetches.', operations: MEDIA_OPS },
  ] },
  { id: 'account', label: 'Account', icon: KeyRound, groups: [
    { title: 'Account authentication', description: 'Platform administrators only. Setup-time actions against the shared Telegram account.', operations: AUTH_OPS },
  ] },
  { id: 'service', label: 'Service', icon: Server, groups: [
    { title: 'Service status', description: 'Upstream connectivity and session validity.', operations: SERVICE_OPS },
  ] },
];

export default function TelegramIntelligence() {
  const [activeTab, setActiveTab] = useState('stored');
  const [health, checkHealth] = useServiceHealth('/telegram/health');
  // Permissions and stored totals come from this backend's own database, so
  // they stay correct when the external service is unreachable.
  const stored = useStoredStats('/telegram/stored/stats');

  useEffect(() => { checkHealth(); }, [checkHealth]);

  const tab = TABS.find((t) => t.id === activeTab) || TABS[0];

  return (
    <div className="p-4 space-y-4 min-h-screen bg-slate-50">
      <ToolHeader
        icon={Send}
        title="Telegram Intelligence"
        subtitle="Monitor Telegram channels and groups, collect and search their messages, and run live Telegram-wide searches."
        accent={ACCENT}
        status={health}
      />

      <StoredNotice
        service="the Telegram service"
        stats={stored.stats}
        failed={stored.failed}
        countKey="total_messages"
        noun="messages"
      />

      {activeTab === 'account' ? (
        <div className="flex items-start gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 max-w-4xl">
          <KeyRound className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            These operations log in the single Telegram account the upstream service shares across
            every tenant. They send a real SMS and accept that account&rsquo;s 2FA password, so they
            are restricted to platform administrators and are not part of normal use.
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg p-2.5 max-w-4xl">
          <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
          <span>
            <b>Messages</b> reads what has already been collected and is fast. <b>Live Search</b>,
            <b> Discovery</b> and <b>Provider API</b> make real Telegram calls — slower, rate-limited,
            and in the case of Telegram-wide search metered against a daily quota.
          </span>
        </div>
      )}

      <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} accent={ACCENT} />

      <div className="space-y-5 max-w-4xl">
        {tab.groups.map((group) => (
          <OperationGroup key={group.title} {...group} canWrite={stored.canWrite} />
        ))}
      </div>
    </div>
  );
}
