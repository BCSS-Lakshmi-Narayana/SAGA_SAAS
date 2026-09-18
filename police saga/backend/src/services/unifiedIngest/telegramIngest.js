const { clientFor, tenantHeaders, SLOW_TIMEOUT_MS } = require('../unifiedApiService');
const TelegramMessage = require('../../models/TelegramMessage');
const { upsertMany, mergeSummaries } = require('./ingestRunner');

// Pulls Telegram messages through the Unified API into this tenant's database.
//
// The upstream service collects into one SQLite shared by every tenant; this is
// what gives a tenant its own copy. All message listing and search in the tool
// runs against TelegramMessage.
const api = () => clientFor('telegram');

const KEY = ['channel_id', 'telegram_message_id'];

const asDate = (value) => {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const who = (req) => req.user?.email || req.user?.id;
const store = (req, records) => upsertMany(TelegramMessage, req.tenantId, records, KEY);

/**
 * Stored messages carry a source_id but no channel identity, and the unique key
 * here is (channel, message id) because Telegram numbers messages per channel.
 * One listing of the sources resolves every message in a batch.
 */
async function buildSourceMap(req) {
  const { data } = await api().get('/api/sources', {
    params: { limit: 500 }, ...tenantHeaders(req),
  }).catch(() => ({ data: [] }));

  const map = new Map();
  (Array.isArray(data) ? data : []).forEach((s) => {
    map.set(s.id, {
      channel_id: s.telegram_entity_id || `source:${s.id}`,
      channel_username: s.username,
      channel_title: s.title,
    });
  });
  return map;
}

/** MessageOut — what the upstream has already collected on its schedule. */
function normalizeStored(message, sourceMap, fetchedBy) {
  const channel = sourceMap.get(message.source_id) || {};
  return {
    telegram_message_id: message.telegram_message_id,
    // A source that has since been deleted upstream leaves nothing to resolve.
    // Keying on the source keeps the message storable and still unique, rather
    // than dropping it for want of a channel id.
    channel_id: channel.channel_id || `source:${message.source_id}`,
    channel_username: channel.channel_username,
    channel_title: channel.channel_title,
    source_id: message.source_id,

    sender_id: message.sender_id,
    sender_username: message.sender_username,
    sender_display_name: message.sender_display_name,

    message_date: asDate(message.message_date),
    edit_date: asDate(message.edit_date),
    text: message.text,

    views: message.views,
    forwards: message.forwards,
    reply_count: message.reply_count,

    media_type: message.media_type,
    source_url: message.source_url,

    origin: 'monitor',
    collected_at: asDate(message.collected_at),
    raw_data_hash: message.raw_data_hash,
    processing_status: message.processing_status,

    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

/** TelegramSearchResult — a live MTProto search hit. */
function normalizeSearchHit(hit, context, fetchedBy) {
  const channel = hit.channel || {};
  const sender = hit.sender || {};
  return {
    telegram_message_id: Number(hit.message_id),
    channel_id: channel.id,
    channel_username: channel.username,
    channel_title: channel.title,

    sender_id: sender.id != null ? String(sender.id) : undefined,
    sender_username: sender.username,
    sender_display_name: sender.display_name || sender.name,

    message_date: asDate(hit.date),
    text: hit.text,

    media_type: Array.isArray(hit.media) ? hit.media[0]?.type : hit.media?.type,
    source_url: hit.url,

    origin: 'live_search',
    query_context: context,

    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

/** ProviderMessageOut — a direct provider fetch, decoupled from upstream storage. */
function normalizeProvider(message, channelId, context, fetchedBy) {
  return {
    telegram_message_id: Number(message.id),
    channel_id: message.channel_id || channelId,

    sender_username: message.author?.username,
    sender_display_name: message.author?.name || message.author?.display_name,
    sender_id: message.author?.id != null ? String(message.author.id) : undefined,

    message_date: asDate(message.date),
    text: message.text,

    views: message.views,
    forwards: message.forwards,
    reply_count: message.replies_count,

    media_type: Array.isArray(message.media) ? message.media[0]?.type : undefined,
    source_url: message.url,

    origin: 'provider',
    query_context: context,

    fetched_at: new Date(),
    fetched_by: fetchedBy,
  };
}

/**
 * Copy across what the upstream has already collected for one registered
 * source. This reads the upstream's stored messages, but only to write them
 * here — the tool never serves a read from there.
 */
async function ingestSourceMessages(req, sourceId, filters = {}) {
  const { data } = await api().get(`/api/sources/${encodeURIComponent(sourceId)}/messages`, {
    params: {
      limit: Math.min(Number(filters.limit) || 200, 1000),
      offset: filters.offset,
      keyword: filters.keyword,
      sender_username: filters.sender_username,
      media_type: filters.media_type,
      date_from: filters.date_from,
      date_to: filters.date_to,
    },
    ...tenantHeaders(req),
  });

  const messages = Array.isArray(data) ? data : [];
  if (!messages.length) return { fetched: 0, inserted: 0, updated: 0, skipped: 0 };

  const sourceMap = await buildSourceMap(req);
  const summary = await store(req, messages.map((m) => normalizeStored(m, sourceMap, who(req))));
  summary.source_id = Number(sourceId);
  return summary;
}

/** The same, across every source the upstream is collecting. */
async function ingestAllStoredMessages(req, filters = {}) {
  const { data } = await api().get('/api/messages', {
    params: {
      limit: Math.min(Number(filters.limit) || 200, 1000),
      offset: filters.offset,
      keyword: filters.keyword,
      source_id: filters.source_id,
      sender_username: filters.sender_username,
      media_type: filters.media_type,
      date_from: filters.date_from,
      date_to: filters.date_to,
    },
    ...tenantHeaders(req),
  });

  const messages = Array.isArray(data) ? data : [];
  if (!messages.length) return { fetched: 0, inserted: 0, updated: 0, skipped: 0 };

  const sourceMap = await buildSourceMap(req);
  return store(req, messages.map((m) => normalizeStored(m, sourceMap, who(req))));
}

/**
 * Live Telegram-wide keyword search, stored.
 *
 * The underlying upstream method is metered against a shared daily quota, so
 * the remaining allowance is returned with the summary rather than discarded.
 */
async function ingestGlobalSearch(req, query = {}) {
  const { data } = await api().get('/api/telegram/search/global', {
    params: {
      q: query.q,
      limit: query.limit,
      cursor: query.cursor,
      from_date: query.from_date,
      to_date: query.to_date,
      channel_username: query.channel_username,
      channel_id: query.channel_id,
      media_type: query.media_type,
      sort: query.sort,
    },
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });

  const context = { query: query.q, operation: 'global_search' };
  const results = data?.results || [];
  const summary = await store(req, results.map((h) => normalizeSearchHit(h, context, who(req))));

  summary.quota = data?.quota;
  summary.method_used = data?.method_used;
  if (data?.warnings?.length) summary.notes = data.warnings.join('; ');
  return summary;
}

/** Live search inside one channel, registered or not. */
async function ingestChannelSearch(req, channelId, query = {}) {
  const { data } = await api().get(
    `/api/telegram/channels/${encodeURIComponent(channelId)}/search`, {
      params: {
        q: query.q,
        limit: query.limit,
        cursor: query.cursor,
        sender_username: query.sender_username,
        from_date: query.from_date,
        to_date: query.to_date,
        media_type: query.media_type,
      },
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );

  const context = { query: query.q, operation: 'channel_search' };
  const results = data?.results || [];
  const summary = await store(req, results.map((h) => normalizeSearchHit(h, context, who(req))));
  summary.channel_id = channelId;
  if (data?.warnings?.length) summary.notes = data.warnings.join('; ');
  return summary;
}

/** Live search across a chosen set of registered sources. */
async function ingestSourcesSearch(req, body = {}) {
  const { data } = await api().post('/api/telegram/search/sources', {
    q: body.q,
    source_ids: body.source_ids,
    limit: body.limit,
    cursor: body.cursor,
    sender_username: body.sender_username,
    from_date: body.from_date,
    to_date: body.to_date,
    media_type: body.media_type,
  }, { ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS });

  const context = { query: body.q, operation: 'sources_search' };
  const results = data?.results || [];
  const summary = await store(req, results.map((h) => normalizeSearchHit(h, context, who(req))));

  summary.searched_source_ids = data?.searched_source_ids;
  summary.skipped_sources = data?.skipped;
  return summary;
}

/**
 * Recent messages for a channel via the provider API — a live listing that
 * never touches upstream storage on either side.
 */
async function ingestChannelMessages(req, body = {}) {
  const { data } = await api().post('/api/telegram/channel/messages', {
    username: body.username,
    channel_id: body.channel_id,
    limit: body.limit,
    cursor: body.cursor,
  }, { ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS });

  const context = { query: body.username || body.channel_id, operation: 'channel_messages' };
  const items = data?.items || [];
  const summary = await store(
    req,
    items.map((m) => normalizeProvider(m, body.channel_id, context, who(req))),
  );
  summary.cursor = data?.cursor;
  return summary;
}

module.exports = {
  ingestSourceMessages,
  ingestAllStoredMessages,
  ingestGlobalSearch,
  ingestChannelSearch,
  ingestSourcesSearch,
  ingestChannelMessages,
  mergeSummaries,
};
