const {
  clientFor, tenantHeaders, requireTenant, requireWriteAccess,
  requireSuperAdmin, canWrite, forwardError, pickParams, pickBody, SLOW_TIMEOUT_MS,
} = require('../services/unifiedApiService');
const TelegramMessage = require('../models/TelegramMessage');
const telegramIngest = require('../services/unifiedIngest/telegramIngest');
const { runIngestion, lastRun } = require('../services/unifiedIngest/ingestRunner');
const { paging, dateRange, contains, findPage } = require('../services/unifiedIngest/storeQuery');

// Telegram — the telegram_poc service of the Unified Saga API, mounted upstream
// at /telegram. Registers channels/groups/bots as "sources", collects their
// messages on a schedule, backfills history, and runs live MTProto searches
// through one already-authenticated Telegram account the upstream owns.
//
// Three distinct families of route, kept separate because they behave
// differently and cost differently:
//
//   Stored    (/api/messages, /api/sources/:id/messages, /api/notifications)
//             Pure database reads. Fast, no Telegram traffic.
//   Live      (/search/*, /channels/*, /channel/*, /message*)
//             Real MTProto calls — slow, rate-limited, and in the case of
//             global search metered against a daily quota.
//   Operator  (/auth/*)
//             Logs the upstream's shared Telegram account in. Restricted to
//             platform administrators; see requireSuperAdmin below.
const telegramApi = clientFor('telegram');

const TAG = 'Telegram';

const read = (name, handler) => async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

const write = (name, handler) => async (req, res) => {
  if (!requireWriteAccess(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

/** Account-login routes: operator actions against the shared upstream account. */
const operator = (name, handler) => async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    forwardError(TAG, err, res, `Failed to ${name}`);
  }
};

const id = (value) => encodeURIComponent(value);

/** Query params shared by every live keyword-search endpoint. */
const SEARCH_PARAMS = [
  'q', 'limit', 'cursor', 'sender_username', 'from_date', 'to_date',
  'media_type', 'include_raw',
];

/** Filters shared by the two stored-message readers. */
const STORED_MESSAGE_PARAMS = [
  'limit', 'offset', 'keyword', 'sender_username', 'media_type', 'date_from', 'date_to',
];

// ── Service status ────────────────────────────────────────────────────────────

// GET /api/telegram/health  ->  GET /telegram/health
exports.getHealth = async (req, res) => {
  try {
    if (!requireTenant(req, res)) return;
    const { data } = await telegramApi.get('/health', tenantHeaders(req));
    res.json({ ...data, can_manage: canWrite(req.user) });
  } catch (err) {
    console.error(`[${TAG}] getHealth error:`, err.message);
    res.status(503).json({ status: 'error', message: 'Telegram service is not reachable' });
  }
};

// GET /api/telegram/ready  ->  GET /telegram/ready
exports.getReadiness = read('check readiness', async (req, res) => {
  const { data } = await telegramApi.get('/ready', tenantHeaders(req));
  res.json(data);
});

// GET /api/telegram/status  ->  GET /telegram/api/telegram/status
// -> { connected, authenticated, account, error, session_invalid }
// session_invalid === true means the upstream account needs the operator auth
// flow re-run; no tenant-level action can fix it.
exports.getStatus = read('fetch Telegram status', async (req, res) => {
  const { data } = await telegramApi.get('/api/telegram/status', tenantHeaders(req));
  res.json({ ...data, can_manage: canWrite(req.user) });
});

// ── Account authentication (platform administrator only) ─────────────────────
// Setup-time only. send-code triggers a real SMS from Telegram and repeated
// calls can get the shared account rate-limited by Telegram itself, so this is
// never wired to ordinary tenant traffic.

// POST /api/telegram/auth/send-code  ->  { phone* }
exports.authSendCode = operator('send login code', async (req, res) => {
  const phone = req.body?.phone;
  if (!phone) return res.status(400).json({ message: 'phone is required' });

  const { data } = await telegramApi.post(
    '/api/telegram/auth/send-code', { phone }, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/telegram/auth/verify-code  ->  { phone*, code* }
exports.authVerifyCode = operator('verify login code', async (req, res) => {
  const { phone, code } = req.body || {};
  if (!phone || !code) return res.status(400).json({ message: 'phone and code are required' });

  const { data } = await telegramApi.post(
    '/api/telegram/auth/verify-code', { phone, code }, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/telegram/auth/verify-password  ->  { password* }
// The account's 2FA password. Forwarded once and never logged or stored here.
exports.authVerifyPassword = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const password = req.body?.password;
  if (!password) return res.status(400).json({ message: 'password is required' });

  try {
    const { data } = await telegramApi.post(
      '/api/telegram/auth/verify-password', { password }, tenantHeaders(req),
    );
    res.json(data);
  } catch (err) {
    const status = err.response?.status;
    res.status(status || 502).json({ message: 'Failed to verify password' });
  }
};

// ── Sources ───────────────────────────────────────────────────────────────────

// POST /api/telegram/sources  ->  POST /telegram/api/sources
// Body: { identifier*, source_type, monitoring_enabled } -> 201
// Resolves the identifier against live Telegram, so it can take a few seconds.
exports.createSource = write('create source', async (req, res) => {
  const body = pickBody(req.body, ['identifier', 'source_type', 'monitoring_enabled']);
  if (!body.identifier) return res.status(400).json({ message: 'identifier is required' });

  const { data } = await telegramApi.post('/api/sources', body, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.status(201).json(data);
});

// GET /api/telegram/sources  ->  GET /telegram/api/sources    Query: limit, offset
exports.listSources = read('list sources', async (req, res) => {
  const { data } = await telegramApi.get('/api/sources', {
    params: pickParams(req.query, ['limit', 'offset']),
    ...tenantHeaders(req),
  });
  res.json({ sources: data, can_manage: canWrite(req.user) });
});

// GET /api/telegram/sources/:sourceId
exports.getSource = read('fetch source', async (req, res) => {
  const { data } = await telegramApi.get(
    `/api/sources/${id(req.params.sourceId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// PATCH /api/telegram/sources/:sourceId  ->  { monitoring_enabled, title }
exports.updateSource = write('update source', async (req, res) => {
  const body = pickBody(req.body, ['monitoring_enabled', 'title']);
  const { data } = await telegramApi.patch(
    `/api/sources/${id(req.params.sourceId)}`, body, tenantHeaders(req),
  );
  res.json(data);
});

// DELETE /api/telegram/sources/:sourceId  ->  204
// Cascades to the source's stored messages, media and checkpoints upstream.
exports.deleteSource = write('delete source', async (req, res) => {
  await telegramApi.delete(`/api/sources/${id(req.params.sourceId)}`, tenantHeaders(req));
  res.status(204).send();
});

// ── Source access ─────────────────────────────────────────────────────────────

// GET /api/telegram/sources/:sourceId/access-status   (stored, no Telegram call)
exports.getAccessStatus = read('fetch access status', async (req, res) => {
  const { data } = await telegramApi.get(
    `/api/sources/${id(req.params.sourceId)}/access-status`, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/telegram/sources/:sourceId/check-access   (live re-probe)
exports.checkAccess = write('check access', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/sources/${id(req.params.sourceId)}/check-access`, null, {
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.json(data);
});

// POST /api/telegram/sources/:sourceId/request-access
// Sends a real join request from the upstream account. Idempotent upstream.
exports.requestAccess = write('request access', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/sources/${id(req.params.sourceId)}/request-access`, null, {
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.json(data);
});

// ── Monitoring ────────────────────────────────────────────────────────────────

// GET /api/telegram/sources/:sourceId/monitoring-status
exports.getMonitoringStatus = read('fetch monitoring status', async (req, res) => {
  const { data } = await telegramApi.get(
    `/api/sources/${id(req.params.sourceId)}/monitoring-status`, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/telegram/sources/:sourceId/monitoring/start
// Enables background collection and runs one immediate pass.
exports.startMonitoring = write('start monitoring', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/sources/${id(req.params.sourceId)}/monitoring/start`, null, {
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.json(data);
});

// POST /api/telegram/sources/:sourceId/monitoring/stop
exports.stopMonitoring = write('stop monitoring', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/sources/${id(req.params.sourceId)}/monitoring/stop`, null, tenantHeaders(req),
  );
  res.json(data);
});

// ── Backfill (historical collection) ──────────────────────────────────────────

// POST /api/telegram/sources/:sourceId/backfill  -> 202 Accepted, returns job id
exports.startBackfill = write('start backfill', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/sources/${id(req.params.sourceId)}/backfill`, req.body || {}, tenantHeaders(req),
  );
  res.status(202).json(data);
});

// GET /api/telegram/sources/:sourceId/backfill   (all jobs for this source)
exports.listBackfillJobs = read('list backfill jobs', async (req, res) => {
  const { data } = await telegramApi.get(
    `/api/sources/${id(req.params.sourceId)}/backfill`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/telegram/sources/:sourceId/backfill/:jobId   (poll one job)
exports.getBackfillJob = read('fetch backfill job', async (req, res) => {
  const { sourceId, jobId } = req.params;
  const { data } = await telegramApi.get(
    `/api/sources/${id(sourceId)}/backfill/${id(jobId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// ── Stored messages (database reads — never touch Telegram) ──────────────────

// GET /api/telegram/messages  ->  GET /telegram/api/messages
// Query: keyword, source_id, sender_username, media_type, date_from, date_to, limit, offset
exports.listMessages = read('list messages', async (req, res) => {
  const { data } = await telegramApi.get('/api/messages', {
    params: pickParams(req.query, [...STORED_MESSAGE_PARAMS, 'source_id']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// GET /api/telegram/messages/:messageId   (local row id, not telegram_message_id)
exports.getMessage = read('fetch message', async (req, res) => {
  const { data } = await telegramApi.get(
    `/api/messages/${id(req.params.messageId)}`, tenantHeaders(req),
  );
  res.json(data);
});

// GET /api/telegram/sources/:sourceId/messages   (same filters, scoped to one source)
exports.listSourceMessages = read('list source messages', async (req, res) => {
  const { data } = await telegramApi.get(`/api/sources/${id(req.params.sourceId)}/messages`, {
    params: pickParams(req.query, STORED_MESSAGE_PARAMS),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// ── Notifications ─────────────────────────────────────────────────────────────

// GET /api/telegram/notifications   Query: limit, offset, unread_only
exports.listNotifications = read('list notifications', async (req, res) => {
  const { data } = await telegramApi.get('/api/notifications', {
    params: pickParams(req.query, ['limit', 'offset', 'unread_only']),
    ...tenantHeaders(req),
  });
  res.json(data);
});

// POST /api/telegram/notifications/:notificationId/read
exports.markNotificationRead = write('mark notification read', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/notifications/${id(req.params.notificationId)}/read`, null, tenantHeaders(req),
  );
  res.json(data);
});

// ── Live search ───────────────────────────────────────────────────────────────

// GET /api/telegram/search/global  ->  Telegram-wide keyword search
// Query: q*, limit, cursor, from_date, to_date, channel_username, channel_id,
//        media_type, sort=date_desc, include_raw
// Response carries `quota` — the daily cap on the underlying paid Telegram
// method — which is passed through so the UI can warn before it runs out.
exports.searchGlobal = read('run global search', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get('/api/telegram/search/global', {
    params: pickParams(req.query, [
      ...SEARCH_PARAMS, 'channel_username', 'channel_id', 'sort',
    ]),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// GET /api/telegram/sources/:sourceId/search   (live search inside one registered source)
exports.searchSource = read('search source', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get(`/api/sources/${id(req.params.sourceId)}/search`, {
    params: pickParams(req.query, SEARCH_PARAMS),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// GET /api/telegram/channels/:channelId/search   (live search in any channel)
exports.searchChannel = read('search channel', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get(
    `/api/telegram/channels/${id(req.params.channelId)}/search`, {
      params: pickParams(req.query, SEARCH_PARAMS),
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.json(data);
});

// POST /api/telegram/search/sources   (live search across a chosen set of sources)
// Body: { source_ids[], q*, limit, cursor, sender_username, from_date, to_date,
//         media_type, include_raw }. Runs sequentially upstream — response time
// scales with how many sources are passed.
exports.searchSources = read('search across sources', async (req, res) => {
  const body = pickBody(req.body, [
    'source_ids', 'q', 'limit', 'cursor', 'sender_username',
    'from_date', 'to_date', 'media_type', 'include_raw',
  ]);
  if (!body.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.post('/api/telegram/search/sources', body, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/search/results/save  ->  201
// Body: { identifier*, telegram_message_id*, collection_method, monitoring_enabled }
// The ONLY endpoint that persists a live search hit — ordinary searches store
// nothing. `inserted: false` means it was already saved (idempotent).
exports.saveSearchResult = write('save search result', async (req, res) => {
  const body = pickBody(req.body, [
    'identifier', 'telegram_message_id', 'collection_method', 'monitoring_enabled',
  ]);
  if (!body.identifier || body.telegram_message_id === undefined) {
    return res.status(400).json({ message: 'identifier and telegram_message_id are required' });
  }
  const { data } = await telegramApi.post('/api/telegram/search/results/save', body, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.status(201).json(data);
});

// ── Discovery ─────────────────────────────────────────────────────────────────

// GET /api/telegram/channels/search   Query: q*, limit   (channel/group discovery)
exports.discoverChannels = read('discover channels', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get('/api/telegram/channels/search', {
    params: pickParams(req.query, ['q', 'limit']),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/channels/:telegramId/register  ->  201
// Query: monitoring_enabled (default true upstream). Turns a discovery hit into
// a registered source without going through identifier resolution again.
exports.registerChannel = write('register channel', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/telegram/channels/${id(req.params.telegramId)}/register`, null, {
      params: pickParams(req.query, ['monitoring_enabled']),
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.status(201).json(data);
});

// POST /api/telegram/discovery/extract-links  ->  { text* }
// Pure text parsing upstream — no network calls, safe to call freely.
exports.extractLinks = read('extract links', async (req, res) => {
  const text = req.body?.text;
  if (text === undefined) return res.status(400).json({ message: 'text is required' });

  const { data } = await telegramApi.post(
    '/api/telegram/discovery/extract-links', { text }, tenantHeaders(req),
  );
  res.json(data);
});

// POST /api/telegram/invites/join  ->  { identifier* }
// Joins (or requests to join) and registers the result as a source.
exports.joinInvite = write('join invite', async (req, res) => {
  const identifier = req.body?.identifier;
  if (!identifier) return res.status(400).json({ message: 'identifier is required' });

  const { data } = await telegramApi.post('/api/telegram/invites/join', { identifier }, {
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// ── Bots ──────────────────────────────────────────────────────────────────────

// POST /api/telegram/bots/:sourceId/start
// Sends a real /start message from the upstream account and waits for the reply
// (bounded by BOT_START_TIMEOUT_SECONDS upstream).
exports.startBot = write('start bot', async (req, res) => {
  const { data } = await telegramApi.post(
    `/api/telegram/bots/${id(req.params.sourceId)}/start`, null, {
      ...tenantHeaders(req),
      timeout: SLOW_TIMEOUT_MS,
    },
  );
  res.json(data);
});

// ── Provider API (live, storage-decoupled — never reads or writes local data) ─

// POST /api/telegram/provider/channel  ->  { username | url | channel_id }
exports.providerResolveChannel = read('resolve channel', async (req, res) => {
  const body = pickBody(req.body, ['username', 'url', 'channel_id']);
  if (!body.username && !body.url && !body.channel_id) {
    return res.status(400).json({ message: 'One of username, url or channel_id is required' });
  }
  const { data } = await telegramApi.post('/api/telegram/channel', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/channel/access  ->  { username | url | channel_id }
exports.providerChannelAccess = read('check channel access', async (req, res) => {
  const body = pickBody(req.body, ['username', 'url', 'channel_id']);
  if (!body.username && !body.url && !body.channel_id) {
    return res.status(400).json({ message: 'One of username, url or channel_id is required' });
  }
  const { data } = await telegramApi.post('/api/telegram/channel/access', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/channel/messages  ->  { username | channel_id, limit, cursor }
// Recent messages, not a keyword search. Page back with the returned cursor.
exports.providerChannelMessages = read('fetch channel messages', async (req, res) => {
  const body = pickBody(req.body, ['username', 'channel_id', 'limit', 'cursor']);
  if (!body.username && !body.channel_id) {
    return res.status(400).json({ message: 'Either username or channel_id is required' });
  }
  const { data } = await telegramApi.post('/api/telegram/channel/messages', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/message  ->  { url | (channel_id + message_id) }
exports.providerMessage = read('fetch message', async (req, res) => {
  const body = pickBody(req.body, ['url', 'channel_id', 'message_id']);
  if (!body.url && !(body.channel_id && body.message_id)) {
    return res.status(400).json({ message: 'Either url, or channel_id and message_id, is required' });
  }
  const { data } = await telegramApi.post('/api/telegram/message', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/message/replies  ->  { channel_id*, message_id*, limit, cursor }
// Only yields results when the channel has a linked discussion group.
exports.providerMessageReplies = read('fetch message replies', async (req, res) => {
  const body = pickBody(req.body, ['channel_id', 'message_id', 'limit', 'cursor']);
  if (!body.channel_id || !body.message_id) {
    return res.status(400).json({ message: 'channel_id and message_id are required' });
  }
  const { data } = await telegramApi.post('/api/telegram/message/replies', body, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/resolve  ->  { url* }   classify any t.me/... link
exports.providerResolveUrl = read('resolve link', async (req, res) => {
  const url = req.body?.url;
  if (!url) return res.status(400).json({ message: 'url is required' });

  const { data } = await telegramApi.post('/api/telegram/resolve', { url }, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// POST /api/telegram/provider/invite/join  ->  { invite* }
// Provider-level join: returns the channel but does NOT register a source
// (that is /api/telegram/invites/join above).
exports.providerJoinInvite = write('join invite link', async (req, res) => {
  const invite = req.body?.invite;
  if (!invite) return res.status(400).json({ message: 'invite is required' });

  const { data } = await telegramApi.post('/api/telegram/invite/join', { invite }, {
    ...tenantHeaders(req), timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// GET /api/telegram/provider/search/channels   Query: q*, limit
exports.providerSearchChannels = read('search channels', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get('/api/telegram/search/channels', {
    params: pickParams(req.query, ['q', 'limit']),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// GET /api/telegram/provider/search/messages   Query: q*, limit, cursor
exports.providerSearchMessages = read('search messages', async (req, res) => {
  if (!req.query.q) return res.status(400).json({ message: 'q is required' });

  const { data } = await telegramApi.get('/api/telegram/search/messages', {
    params: pickParams(req.query, ['q', 'limit', 'cursor']),
    ...tenantHeaders(req),
    timeout: SLOW_TIMEOUT_MS,
  });
  res.json(data);
});

// ── Media (binary passthrough) ────────────────────────────────────────────────
// These two return raw image/video/document bytes rather than JSON, so the
// upstream content type is preserved and the body is streamed through as-is.

const streamBinary = (name, buildPath) => read(name, async (req, res) => {
  const upstream = await telegramApi.get(buildPath(req), {
    ...tenantHeaders(req),
    responseType: 'arraybuffer',
    timeout: SLOW_TIMEOUT_MS,
  });
  const contentType = upstream.headers['content-type'] || 'application/octet-stream';
  res.type(contentType);
  // Media for a given message never changes; let the browser keep it.
  res.set('Cache-Control', 'private, max-age=3600');
  res.send(Buffer.from(upstream.data));
});

// GET /api/telegram/channels/:channelId/photo
exports.getChannelPhoto = streamBinary(
  'fetch channel photo',
  (req) => `/api/telegram/channels/${id(req.params.channelId)}/photo`,
);

// GET /api/telegram/channels/:channelId/messages/:messageId/media
exports.getMessageMedia = streamBinary(
  'fetch message media',
  (req) => `/api/telegram/channels/${id(req.params.channelId)}`
         + `/messages/${id(req.params.messageId)}/media`,
);

// ══ Ingestion ════════════════════════════════════════════════════════════════
// The upstream collects into one SQLite shared by every tenant. These pull a
// copy into THIS tenant's collection, which is what the stored reads below —
// and therefore the tool — actually serve.

// POST /api/telegram/ingest/sources/:sourceId   { limit, keyword, date_from, date_to, … }
// Copies across what the upstream has already collected for one source.
exports.ingestSourceMessages = write('ingest source messages', async (req, res) => {
  const { sourceId } = req.params;
  const filters = pickBody(req.body, [
    'limit', 'offset', 'keyword', 'sender_username', 'media_type', 'date_from', 'date_to',
  ]);

  const result = await runIngestion({
    req, service: 'telegram', operation: 'source_messages',
    params: { source_id: sourceId, ...filters },
    fetch: () => telegramIngest.ingestSourceMessages(req, sourceId, filters),
  });
  res.json(result);
});

// POST /api/telegram/ingest/messages   { limit, source_id, keyword, … }
// The same, across every source the upstream is collecting.
exports.ingestAllMessages = write('ingest messages', async (req, res) => {
  const filters = pickBody(req.body, [
    'limit', 'offset', 'keyword', 'source_id', 'sender_username',
    'media_type', 'date_from', 'date_to',
  ]);

  const result = await runIngestion({
    req, service: 'telegram', operation: 'all_messages', params: filters,
    fetch: () => telegramIngest.ingestAllStoredMessages(req, filters),
  });
  res.json(result);
});

// POST /api/telegram/ingest/search/global   { q*, limit, … }
// Live Telegram-wide search. Metered against a shared daily quota upstream,
// which is why the remaining allowance comes back in the summary.
exports.ingestGlobalSearch = write('ingest global search', async (req, res) => {
  const query = pickBody(req.body, [
    'q', 'limit', 'cursor', 'from_date', 'to_date',
    'channel_username', 'channel_id', 'media_type', 'sort',
  ]);
  if (!query.q) return res.status(400).json({ message: 'q is required' });

  const result = await runIngestion({
    req, service: 'telegram', operation: 'global_search', params: query,
    fetch: () => telegramIngest.ingestGlobalSearch(req, query),
  });
  res.json(result);
});

// POST /api/telegram/ingest/channels/:channelId/search   { q*, limit, … }
exports.ingestChannelSearch = write('ingest channel search', async (req, res) => {
  const { channelId } = req.params;
  const query = pickBody(req.body, [
    'q', 'limit', 'cursor', 'sender_username', 'from_date', 'to_date', 'media_type',
  ]);
  if (!query.q) return res.status(400).json({ message: 'q is required' });

  const result = await runIngestion({
    req, service: 'telegram', operation: 'channel_search',
    params: { channel_id: channelId, ...query },
    fetch: () => telegramIngest.ingestChannelSearch(req, channelId, query),
  });
  res.json(result);
});

// POST /api/telegram/ingest/search/sources   { q*, source_ids[], … }
exports.ingestSourcesSearch = write('ingest sources search', async (req, res) => {
  const body = pickBody(req.body, [
    'q', 'source_ids', 'limit', 'cursor', 'sender_username',
    'from_date', 'to_date', 'media_type',
  ]);
  if (!body.q) return res.status(400).json({ message: 'q is required' });

  const result = await runIngestion({
    req, service: 'telegram', operation: 'sources_search', params: body,
    fetch: () => telegramIngest.ingestSourcesSearch(req, body),
  });
  res.json(result);
});

// POST /api/telegram/ingest/channel/messages   { username | channel_id, limit }
// Provider fetch — live on both sides, touching neither store.
exports.ingestChannelMessages = write('ingest channel messages', async (req, res) => {
  const body = pickBody(req.body, ['username', 'channel_id', 'limit', 'cursor']);
  if (!body.username && !body.channel_id) {
    return res.status(400).json({ message: 'Either username or channel_id is required' });
  }

  const result = await runIngestion({
    req, service: 'telegram', operation: 'channel_messages', params: body,
    fetch: () => telegramIngest.ingestChannelMessages(req, body),
  });
  res.json(result);
});

// ══ Stored messages (this tenant's MongoDB) ══════════════════════════════════

// GET /api/telegram/stored/messages
// Query: q, channel_id, channel, source_id, sender_username, media_type, origin,
//        date_from, date_to, limit, offset|page
exports.listStoredMessages = read('list stored messages', async (req, res) => {
  const filter = { tenant_id: req.tenantId };
  const { q, channel_id, channel, source_id, sender_username,
          media_type, origin, date_from, date_to } = req.query;

  if (channel_id) filter.channel_id = channel_id;
  if (channel) filter.$or = [{ channel_username: contains(channel) }, { channel_title: contains(channel) }];
  if (source_id) filter.source_id = Number(source_id);
  if (sender_username) filter.sender_username = contains(sender_username);
  if (media_type) filter.media_type = media_type;
  if (origin) filter.origin = origin;
  if (q) filter.text = contains(q);

  const dated = dateRange(date_from, date_to);
  if (dated) filter.message_date = dated;

  const page = await findPage(TelegramMessage, filter, paging(req.query), {
    sort: { message_date: -1, fetched_at: -1 },
  });

  res.json({ ...page, can_manage: canWrite(req.user) });
});

// GET /api/telegram/stored/messages/:channelId/:messageId
exports.getStoredMessage = read('fetch stored message', async (req, res) => {
  const message = await TelegramMessage.findOne({
    tenant_id: req.tenantId,
    channel_id: req.params.channelId,
    telegram_message_id: Number(req.params.messageId),
  }).lean();

  if (!message) return res.status(404).json({ message: 'Message not found in stored content' });
  res.json(message);
});

// GET /api/telegram/stored/channels
// The channels this tenant holds messages for, derived from the messages
// themselves rather than kept as a second collection.
exports.listStoredChannels = read('list stored channels', async (req, res) => {
  const channels = await TelegramMessage.aggregate([
    { $match: { tenant_id: req.tenantId } },
    { $group: {
      _id: '$channel_id',
      username: { $last: '$channel_username' },
      title: { $last: '$channel_title' },
      source_id: { $last: '$source_id' },
      message_count: { $sum: 1 },
      first_message_at: { $min: '$message_date' },
      last_message_at: { $max: '$message_date' },
    } },
    { $sort: { last_message_at: -1 } },
    { $limit: Math.min(Number(req.query.limit) || 100, 500) },
    { $project: {
      _id: 0, channel_id: '$_id', username: 1, title: 1,
      source_id: 1, message_count: 1, first_message_at: 1, last_message_at: 1,
    } },
  ]);

  res.json({ items: channels, total: channels.length });
});

// GET /api/telegram/stored/stats
exports.getStoredStats = read('fetch stored stats', async (req, res) => {
  const [total, byOrigin, channels, run] = await Promise.all([
    TelegramMessage.countDocuments({ tenant_id: req.tenantId }),
    TelegramMessage.aggregate([
      { $match: { tenant_id: req.tenantId } },
      { $group: { _id: '$origin', count: { $sum: 1 } } },
      { $project: { _id: 0, origin: '$_id', count: 1 } },
    ]),
    TelegramMessage.distinct('channel_id', { tenant_id: req.tenantId }),
    lastRun(req.tenantId, 'telegram'),
  ]);

  res.json({
    total_messages: total,
    total_channels: channels.length,
    by_origin: byOrigin,
    last_ingestion: run,
    can_manage: canWrite(req.user),
  });
});
