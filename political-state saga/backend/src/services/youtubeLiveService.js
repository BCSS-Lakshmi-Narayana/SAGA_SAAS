/**
 * youtubeLiveService.js — watch YouTube channels for live broadcasts and read
 * their chat.
 *
 * ── Two loops ─────────────────────────────────────────────────────────────────
 *   WATCHER  one scheduled pipeline, every `watch_interval_sec`. Per tenant it
 *            asks each watched channel "are you live?" and starts/stops pollers.
 *            Costs no YouTube API quota — it reads the public channel page.
 *   POLLER   one per live broadcast. Follows the InnerTube chat cursor, which
 *            tells us how long to wait before the next read. Also quota-free.
 *
 * ── Why none of this is module-level state ────────────────────────────────────
 * The clone kept `pollers`, `watcherTimer`, `watcherRunning` and its LLM counters
 * as module globals, and keyed pollers by stream_id alone. That cannot work here:
 *
 *   1. Under TENANT_DB_MODE=per-tenant, `tenantModel` resolves its connection from
 *      AsyncLocalStorage on EVERY property access and THROWS when there is no
 *      tenant in scope. A `setTimeout` callback has no scope — the timer fired
 *      outside the context that created it. This is exactly how the boot-time
 *      cache warm-up failed, and a poller would have failed the same way on its
 *      very first tick.
 *   2. Two tenants watching the same channel produce the same stream_id shape, so
 *      a stream_id-keyed registry lets one tenant's poller deregister another's.
 *
 * So: pollers are keyed `tenantId:streamId`, every timer callback re-enters
 * `runWithTenant` with the context captured when the poller started, and the
 * runtime counters are per tenant.
 */

const { runWithTenant, getTenantContext, getTenantId } = require('../config/tenantContext');
const { withTenantId } = require('../utils/tenantFilter');
const { scheduleTenantPipeline } = require('./pipeline/tenantScheduler');
const { openTenant, latest } = require('../config/tenantConnections');
const { getEngine } = require('./stance/tenantEngineContext');
const { buildPoliticalContext } = require('./politicalContextService');
const { analyzeFast, tokenize } = require('./liveChat/lexicon');
const reader = require('./youtubeLiveChatReader');

const LiveStream = require('../models/LiveStream');
const LiveChatMessage = require('../models/LiveChatMessage');
const YouTubeLiveSettings = require('../models/YouTubeLiveSettings');

/* ─────────────────────────── configuration ─────────────────────────── */

const DEFAULT_WATCH_INTERVAL_SEC = 180;

/** Chat cursor cadence bounds. YouTube's own timeoutMs is respected inside these. */
const MIN_POLL_MS = 2000;
const MAX_POLL_MS = 15000;
const FALLBACK_POLL_MS = 5000;

/** How long a non-political message is kept before Mongo's TTL monitor removes it. */
const NOISE_TTL_DAYS = Number(process.env.LIVE_CHAT_NOISE_TTL_DAYS || 7);

/**
 * The LLM pass (LIVE_CHAT_LLM_ENABLED=true).
 *
 * Lexicon analysis always runs. With this flag on, politically-relevant messages
 * are queued and liveChat/liveChatAnalyzer.js runs each through the canonical
 * analyzeContent() engine, filling `stance`/`tone`/`target_entity`/`risk_level`.
 * It runs on the bulk lane of the shared Ollama queue, so live monitoring keeps
 * priority. Off by default: it costs GPU time.
 */
const llmEnabled = () => String(process.env.LIVE_CHAT_LLM_ENABLED || '').toLowerCase() === 'true';

/** Consecutive poll failures before a broadcast is marked errored and dropped. */
const MAX_POLL_FAILURES = 3;

/* ─────────────────────────── per-tenant runtime state ─────────────────────── */

/**
 * Keyed `${tenantId}:${streamId}` — see the header. A bare streamId key would let
 * one tenant's poller deregister another's.
 */
const pollers = new Map();

/** Keyed tenantId. Observability only; never read for a decision. */
const runtime = new Map();

const pollerKey = (tenantId, streamId) => `${tenantId}:${streamId}`;

const statsFor = (tenantId) => {
    let s = runtime.get(tenantId);
    if (!s) {
        s = { polls: 0, messages: 0, political: 0, noise: 0, errors: 0, llm_queued: 0, last_poll_at: null };
        runtime.set(tenantId, s);
    }
    return s;
};

const getRuntimeStats = (tenantId) => ({
    ...statsFor(tenantId || getTenantId()),
    active_pollers: [...pollers.keys()].filter((k) => k.startsWith(`${tenantId || getTenantId()}:`)).length,
    llm_enabled: llmEnabled(),
});

/* ─────────────────────────── settings ─────────────────────────── */

/**
 * The tenant for a piece of work, explicit first.
 *
 * Request handlers hold `req.tenantId` and pass it in; the watcher has no request
 * and relies on the AsyncLocalStorage context it already runs inside. Taking it as
 * an argument keeps ONE source of truth per caller instead of two in the same
 * router — a handler reading ambient context while its neighbours read `req` is
 * the kind of split that works until the day a route is called without it.
 */
const resolveTenant = (explicit) => {
    const tenantId = explicit || getTenantId();
    if (!tenantId) throw Object.assign(new Error('[ytlive] no tenant in scope'), { status: 400 });
    return tenantId;
};

const getSettings = async (explicitTenantId = null) => {
    const tenantId = resolveTenant(explicitTenantId);
    let doc = await YouTubeLiveSettings.findOne(withTenantId(tenantId, {}));
    if (!doc) {
        doc = await YouTubeLiveSettings.create({
            tenant_id: tenantId,
            watch_interval_sec: DEFAULT_WATCH_INTERVAL_SEC,
        });
    }
    return doc;
};

const updateSettings = async (patch, userId = null, explicitTenantId = null) => {
    const tenantId = resolveTenant(explicitTenantId);
    const update = { updated_at: new Date(), updated_by: userId };
    if (patch.watch_interval_sec !== undefined) {
        const n = Number(patch.watch_interval_sec);
        if (!Number.isFinite(n) || n < 30 || n > 3600) {
            throw Object.assign(new Error('watch_interval_sec must be between 30 and 3600'), { status: 400 });
        }
        update.watch_interval_sec = Math.round(n);
    }
    if (patch.hide_noise_by_default !== undefined) {
        update.hide_noise_by_default = !!patch.hide_noise_by_default;
    }
    return YouTubeLiveSettings.findOneAndUpdate(
        withTenantId(tenantId, {}),
        { $set: update, $setOnInsert: { tenant_id: tenantId } },
        { new: true, upsert: true },
    );
};

/* ─────────────────────────── channel reconciliation ─────────────────────────── */

/**
 * Make sure every active YouTube `Source` has a LiveStream row, and that rows for
 * removed Sources stop being watched.
 *
 * Channels are NOT re-entered here — `Source` is the single channel registry, so
 * adding a channel in YouTube Monitor is all an operator ever has to do.
 */
/* ─────────────────────────── channels ─────────────────────────── */

/**
 * Add a channel. Resolves it immediately so the operator gets the channel name and
 * an instant live/idle answer rather than waiting for the next watcher tick;
 * neither lookup failing blocks the add, because the watcher retries anyway.
 */
const createChannel = async ({ channel, alignment }, explicitTenantId = null) => {
    const tenantId = resolveTenant(explicitTenantId);

    const channelRef = reader.normalizeChannelRef(channel);
    if (!channelRef) throw Object.assign(new Error('A channel handle, ID or URL is required'), { status: 400 });

    const existing = await LiveStream.findOne(withTenantId(tenantId, { channel_ref: channelRef }));
    if (existing) throw Object.assign(new Error(`${channelRef} is already tracked`), { status: 409 });

    const [live, liveList] = await Promise.all([
        reader.resolveLiveVideo(channelRef).catch(() => null),
        reader.listLiveVideos(channelRef).catch(() => []),
    ]);

    const available = (liveList || []).map((v) => ({
        video_id: v.videoId, title: v.title, viewers: v.viewers, thumbnail: v.thumbnail,
    }));
    const picked = available[0] || (live ? { video_id: live.videoId, title: live.title, thumbnail: live.thumbnail } : null);

    const doc = await LiveStream.create({
        tenant_id: tenantId,
        channel_ref: channelRef,
        channel_id: live?.channelId || (/^UC[\w-]{22}$/.test(channelRef) ? channelRef : null),
        channel_name: live?.channelName || channelRef,
        alignment: alignment || 'unknown',
        available_streams: available,
        available_streams_updated_at: new Date(),
        video_id: picked?.video_id || null,
        video_title: picked?.title || '',
        thumbnail: picked?.thumbnail || null,
        status: picked ? 'live' : 'idle',
        started_at: picked ? new Date() : null,
    });

    if (picked) {
        try { await startPoller(doc.toObject()); }
        catch (err) {
            const chatOff = err.code === 'CHAT_ENDED';
            await LiveStream.updateOne(withTenantId(tenantId, { id: doc.id }), {
                $set: { chat_disabled: chatOff, last_error: chatOff ? null : `${err.code || 'CHAT'}: ${err.message}` },
            });
        }
    }

    return LiveStream.findOne(withTenantId(tenantId, { id: doc.id })).lean();
};

const removeChannel = async (streamId, explicitTenantId = null) => {
    const tenantId = resolveTenant(explicitTenantId);
    const doc = await LiveStream.findOne(withTenantId(tenantId, { id: streamId })).lean();
    if (!doc) return false;

    stopPoller(tenantId, streamId);
    await LiveChatMessage.deleteMany(withTenantId(tenantId, { stream_id: streamId }));
    await LiveStream.deleteOne(withTenantId(tenantId, { id: streamId }));
    return true;
};

/** Switch which of a channel's concurrent broadcasts is being read. */
const selectStream = async (streamId, videoId, explicitTenantId = null) => {
    const tenantId = resolveTenant(explicitTenantId);

    const doc = await LiveStream.findOne(withTenantId(tenantId, { id: streamId })).lean();
    if (!doc) return null;

    await LiveStream.updateOne(withTenantId(tenantId, { id: streamId }), { $set: { selected_video_id: videoId || null } });
    stopPoller(tenantId, streamId);

    const updated = await LiveStream.findOne(withTenantId(tenantId, { id: streamId })).lean();
    await checkChannel(updated);

    const channel = await LiveStream.findOne(withTenantId(tenantId, { id: streamId })).lean();
    return {
        channel,
        // The stream can end between the click and the switch — say so rather
        // than silently reading something else.
        applied: !videoId || channel.video_id === videoId,
        chat_disabled: !!channel.chat_disabled,
    };
};

/* ─────────────────────────── analysis ─────────────────────────── */

/**
 * Build the political context for a batch of messages.
 *
 * The roster engine is fetched ONCE per chunk, not per message — it is cached per
 * tenant with a TTL, but a chat chunk can hold hundreds of messages and awaiting
 * it in each of them would serialise the whole batch.
 *
 * Fails SOFT: a tenant with no roster still gets lexicon analysis, just with an
 * alias-list context instead of a roster-backed one. It must not fail closed here,
 * because that would silently stop ingesting chat for a half-configured tenant.
 */
const buildChunkContext = async () => {
    try {
        return await getEngine();
    } catch (err) {
        console.warn(`[ytlive] no roster engine (${err.message.split('.')[0]}) — using alias-list context`);
        return null;
    }
};

const analyzeMessage = (text, engine, tenant) => {
    const ctx = buildPoliticalContext(text, {
        engine,
        platform: 'youtube',
        tenantContext: tenant || null,
    });
    return { ctx, fields: analyzeFast(text, ctx) };
};

/* ─────────────────────────── persistence ─────────────────────────── */

const noiseExpiry = () => new Date(Date.now() + NOISE_TTL_DAYS * 24 * 60 * 60 * 1000);

/**
 * Write one chunk of chat.
 *
 * Unlike the clone, non-political messages are STORED, not dropped — flagged
 * `is_political:false` and given an `expires_at` so they age out. That keeps the
 * feed's noise filter honest (a count of "hidden" is a real count), lets a
 * too-strict relevance rule be re-run over real history, and still bounds storage.
 */
const persistChunk = async (stream, messages, engine, tenant) => {
    if (!messages.length) return { inserted: [], political: 0, noise: 0 };

    const tenantId = getTenantId();

    const docs = messages.map((m) => {
        const { fields } = analyzeMessage(m.text, engine, tenant);
        // Political rows, and rows that only name a party/leader, go to the LLM pass.
        const queue = llmEnabled() && (fields.is_political || !!fields.entity_candidate);
        return {
            tenant_id: tenantId,
            stream_id: stream.id,
            video_id: stream.video_id,
            message_id: m.message_id,
            author_channel_id: m.author_channel_id,
            author_name: m.author_name,
            author_photo: m.author_photo,
            is_moderator: m.is_moderator,
            is_member: m.is_member,
            is_owner: m.is_owner,
            badges: m.badges || [],
            text: m.text,
            // Omitted entirely for the common case rather than writing an empty
            // array on every message; only messages with custom emoji carry it.
            display_parts: (m.display_parts && m.display_parts.length) ? m.display_parts : undefined,
            is_superchat: m.is_superchat,
            superchat_amount: m.superchat_amount,
            published_at: m.published_at,
            ...fields,
            // Noise ages out; political rows are kept (null = never expire).
            expires_at: fields.is_political ? null : noiseExpiry(),
            // When the LLM is off, lexicon output IS the final answer, so the row
            // is complete. When it is on, political rows are pending a second pass.
            analysis_status: queue ? 'pending' : 'complete',
            analysis_queued_at: queue ? new Date() : null,
        };
    });

    // insertMany + ordered:false lets the unique (tenant_id, message_id) index
    // absorb duplicates — chat chunks overlap on reconnect — without a findOne
    // per message.
    let inserted = [];
    try {
        inserted = await LiveChatMessage.insertMany(docs, { ordered: false });
    } catch (err) {
        // With ordered:false a partial success is NORMAL, not a failure: the
        // duplicates are the overlap. Mongoose reports what actually landed.
        if (Array.isArray(err.insertedDocs)) {
            inserted = err.insertedDocs;
        } else if (err.code === 11000 || err.writeErrors) {
            inserted = [];
        } else {
            throw err;
        }
    }

    if (!inserted.length) return { inserted: [], political: 0, noise: 0 };

    const counts = { positive: 0, neutral: 0, negative: 0 };
    let political = 0;
    let noise = 0;
    for (const d of inserted) {
        counts[d.sentiment] = (counts[d.sentiment] || 0) + 1;
        if (d.is_political) political++; else noise++;
    }

    await LiveStream.updateOne(
        withTenantId(tenantId, { id: stream.id }),
        {
            $inc: {
                message_count: inserted.length,
                'sentiment_counts.positive': counts.positive,
                'sentiment_counts.neutral': counts.neutral,
                'sentiment_counts.negative': counts.negative,
            },
            $set: { last_polled_at: new Date() },
        },
    );

    const s = statsFor(tenantId);
    s.messages += inserted.length;
    s.political += political;
    s.noise += noise;
    if (llmEnabled()) s.llm_queued += political;

    return { inserted, political, noise };
};

/* ─────────────────────────── poller ─────────────────────────── */

/**
 * Start following one broadcast's chat.
 *
 * The tenant context is captured HERE, while we still have one, and re-entered on
 * every tick — see the header for why a timer cannot inherit it.
 */
const startPoller = async (streamDoc) => {
    const ctxNow = getTenantContext();
    const tenantId = ctxNow ? ctxNow.tenantId : getTenantId();
    if (!tenantId) throw new Error('[ytlive] startPoller requires a tenant context');

    const key = pollerKey(tenantId, streamDoc.id);
    if (pollers.has(key)) return pollers.get(key);

    // Captured once, so the poller does not depend on the request or tick that
    // started it. The connection itself is looked up on each use: a poller can
    // outlive a change of the tenant's database password.
    const opened = ctxNow ? ctxNow.connection : await openTenant({ id: tenantId });
    const scope = {
        tenant: ctxNow ? ctxNow.tenant : null,
        tenantId,
        get connection() { return latest(opened); },
    };

    let stopped = false;
    let timer = null;
    let failures = 0;

    const state = {
        videoId: streamDoc.video_id,
        stop: () => {
            stopped = true;
            if (timer) clearTimeout(timer);
            // Only ever clear OUR OWN entry. Switching broadcast stops the old
            // poller and starts a new one under the same key; a late stop() from
            // the old one would otherwise deregister the new one — leaving it
            // running but invisible, so the watcher would start a second.
            if (pollers.get(key) === state) pollers.delete(key);
        },
    };
    pollers.set(key, state);

    const chatCtx = await reader.getChatContext(streamDoc.video_id);
    const { continuation: primedToken, primed } = await reader.pickLiveContinuation(chatCtx);

    let continuation = primedToken;
    const engine = await buildChunkContext();

    if (primed && primed.messages.length) {
        await persistChunk(streamDoc, primed.messages, engine, scope.tenant);
    }

    const tick = async () => {
        if (stopped) return;

        const s = statsFor(tenantId);
        s.polls += 1;
        s.last_poll_at = new Date();

        let waitMs = FALLBACK_POLL_MS;
        try {
            const chunk = await reader.fetchChunk(chatCtx, continuation);

            if (chunk.ended || !chunk.nextContinuation) {
                await LiveStream.updateOne(
                    withTenantId(tenantId, { id: streamDoc.id }),
                    { $set: { status: 'ended', continuation: null, ended_at: new Date() } },
                );
                state.stop();
                return;
            }

            continuation = chunk.nextContinuation;
            failures = 0;

            if (chunk.messages.length) {
                await persistChunk(streamDoc, chunk.messages, engine, scope.tenant);
            }

            await LiveStream.updateOne(
                withTenantId(tenantId, { id: streamDoc.id }),
                { $set: { continuation, last_polled_at: new Date(), last_error: null } },
            );

            // Always respect YouTube's own cadence hint, clamped: it is the server
            // telling us when the next messages will exist.
            waitMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, chunk.timeoutMs || FALLBACK_POLL_MS));
        } catch (err) {
            failures += 1;
            statsFor(tenantId).errors += 1;

            // CHAT_ENDED is the normal end of every broadcast, not a fault — it
            // must not be reported as an error or it would make every completed
            // stream look broken.
            const ended = err.code === 'CHAT_ENDED';
            if (ended || failures >= MAX_POLL_FAILURES) {
                await LiveStream.updateOne(
                    withTenantId(tenantId, { id: streamDoc.id }),
                    {
                        $set: {
                            status: ended ? 'ended' : 'error',
                            continuation: null,
                            last_error: ended ? null : `${err.code || 'POLL'}: ${err.message}`,
                            ended_at: new Date(),
                        },
                    },
                );
                state.stop();
                return;
            }
            // Back off on transient failures rather than hammering.
            waitMs = Math.min(MAX_POLL_MS, FALLBACK_POLL_MS * (failures + 1));
        }

        if (!stopped) {
            timer = setTimeout(() => { runWithTenant(scope, tick).catch(() => {}); }, waitMs);
        }
    };

    timer = setTimeout(() => { runWithTenant(scope, tick).catch(() => {}); }, MIN_POLL_MS);
    return state;
};

const stopPoller = (tenantId, streamId) => {
    const state = pollers.get(pollerKey(tenantId, streamId));
    if (state) state.stop();
    return !!state;
};

const stopAllPollers = () => {
    for (const state of [...pollers.values()]) state.stop();
};

/* ─────────────────────────── watcher ─────────────────────────── */

/**
 * Is this channel live, and if so, read it.
 *
 * `available_streams` is refreshed from the /streams tab rather than /live, because
 * /live only ever returns YouTube's single "primary" pick — a channel running seven
 * simultaneous broadcasts looked like it was running one.
 */
const checkChannel = async (row) => {
    const tenantId = getTenantId();
    const ref = row.channel_id || row.channel_ref;
    if (!ref) return { stream_id: row.id, status: 'idle', reason: 'no channel reference' };

    let streams = [];
    try {
        streams = await reader.listLiveVideos(ref);
    } catch (err) {
        // A consent/bot-check page parses as "nothing live", which would quietly
        // retire a healthy channel. Surface it as an error instead.
        await LiveStream.updateOne(
            withTenantId(tenantId, { id: row.id }),
            { $set: { status: 'error', last_error: `${err.code || 'READ'}: ${err.message}` } },
        );
        return { stream_id: row.id, status: 'error', reason: err.code || 'READ' };
    }

    if (!streams.length) {
        if (pollers.has(pollerKey(tenantId, row.id))) stopPoller(tenantId, row.id);
        await LiveStream.updateOne(
            withTenantId(tenantId, { id: row.id }),
            {
                $set: {
                    available_streams: [],
                    available_streams_updated_at: new Date(),
                    status: row.status === 'live' ? 'ended' : 'idle',
                    continuation: null,
                    ...(row.status === 'live' ? { ended_at: new Date() } : {}),
                },
            },
        );
        return { stream_id: row.id, status: 'idle' };
    }

    const available = streams.map((s) => ({
        video_id: s.videoId,
        title: s.title,
        viewers: s.viewers,
        thumbnail: s.thumbnail,
    }));

    // Operator's explicit pick wins, but only while it is still live; otherwise
    // the biggest audience. Silently falling back is correct here — the stream
    // they picked ended, and not reading anything would look like a fault.
    const picked = (row.selected_video_id && available.find((a) => a.video_id === row.selected_video_id))
        || available[0];

    const alreadyOn = pollers.get(pollerKey(tenantId, row.id));
    if (alreadyOn && alreadyOn.videoId === picked.video_id) {
        await LiveStream.updateOne(
            withTenantId(tenantId, { id: row.id }),
            { $set: { available_streams: available, available_streams_updated_at: new Date() } },
        );
        return { stream_id: row.id, status: 'live', video_id: picked.video_id, unchanged: true };
    }

    // Broadcast changed (or we were not reading) — swap.
    if (alreadyOn) alreadyOn.stop();

    await LiveStream.updateOne(
        withTenantId(tenantId, { id: row.id }),
        {
            $set: {
                available_streams: available,
                available_streams_updated_at: new Date(),
                video_id: picked.video_id,
                video_title: picked.title,
                thumbnail: picked.thumbnail,
                status: 'live',
                chat_disabled: false,
                last_error: null,
                started_at: new Date(),
                ended_at: null,
            },
        },
    );

    const fresh = await LiveStream.findOne(withTenantId(tenantId, { id: row.id })).lean();

    try {
        await startPoller(fresh);
    } catch (err) {
        const chatOff = err.code === 'CHAT_ENDED';
        await LiveStream.updateOne(
            withTenantId(tenantId, { id: row.id }),
            {
                $set: {
                    status: chatOff ? 'live' : 'error',
                    chat_disabled: chatOff,
                    last_error: chatOff ? null : `${err.code || 'CHAT'}: ${err.message}`,
                },
            },
        );
        return { stream_id: row.id, status: chatOff ? 'live' : 'error', chat_disabled: chatOff };
    }

    return { stream_id: row.id, status: 'live', video_id: picked.video_id };
};

/** One watcher pass for the tenant already in scope. */
const watchTenant = async () => {
    const tenantId = getTenantId();

    const rows = await LiveStream.find(
        withTenantId(tenantId, { is_active: true }),
    ).lean();

    const results = [];
    for (const row of rows) {
        try {
            results.push(await checkChannel(row));
        } catch (err) {
            // One channel's failure must not stop the rest of the sweep.
            statsFor(tenantId).errors += 1;
            results.push({ stream_id: row.id, status: 'error', reason: err.message });
        }
    }
    return results;
};

/** Run a watcher pass right now, for one tenant, from a request. */
const runWatcherOnce = async () => watchTenant();

let scheduled = null;
let llmScheduled = null;

const startWatcher = async () => {
    if (scheduled) return scheduled;

    const intervalMs = Number(process.env.LIVE_CHAT_WATCH_INTERVAL_MS || DEFAULT_WATCH_INTERVAL_SEC * 1000);

    scheduled = scheduleTenantPipeline({
        name: 'ytlive',
        intervalMs,
        // Behind monitor (15s) and grievance (30s) so a cold boot is not three
        // pipelines hitting every tenant's DB at once.
        startDelayMs: 45000,
        jobFn: watchTenant,
        timeoutMs: Number(process.env.LIVE_CHAT_JOB_TIMEOUT_MS || 120000),
    });

    // The LLM pass over queued political messages (same engine as every other source).
    if (llmEnabled() && !llmScheduled) {
        llmScheduled = scheduleTenantPipeline({
            name: 'ytlive-llm',
            intervalMs: Number(process.env.LIVE_CHAT_LLM_INTERVAL_MS || 15000),
            startDelayMs: 60000,
            jobFn: () => require('./liveChat/liveChatAnalyzer').analyzePending(),
            timeoutMs: Number(process.env.LIVE_CHAT_LLM_JOB_TIMEOUT_MS || 600000),
        });
    }

    console.log(`[ytlive] watcher started (interval=${intervalMs / 1000}s, llm=${llmEnabled() ? 'on' : 'off'})`);
    return scheduled;
};

const stopWatcher = () => {
    if (scheduled) {
        scheduled.stop();
        scheduled = null;
    }
    if (llmScheduled) {
        llmScheduled.stop();
        llmScheduled = null;
    }
    stopAllPollers();
};

module.exports = {
    startWatcher,
    stopWatcher,
    runWatcherOnce,
    watchTenant,
    checkChannel,
    startPoller,
    stopPoller,
    stopAllPollers,
    createChannel,
    removeChannel,
    selectStream,
    persistChunk,
    analyzeMessage,
    getSettings,
    updateSettings,
    resolveTenant,
    getRuntimeStats,
    llmEnabled,
    // exposed for tests
    pollers,
    pollerKey,
    tokenize,
};
