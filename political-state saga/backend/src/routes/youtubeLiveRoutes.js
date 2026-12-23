/**
 * youtubeLiveRoutes.js — the YouTube Live feed API.
 *
 * ── No SSE, and no `?token=` ──────────────────────────────────────────────────
 * The clone served the feed over Server-Sent Events, authenticated with the JWT in
 * a QUERY STRING (`/stream?token=…`) because EventSource cannot set headers. That
 * bypassed `authMiddleware` entirely and put a bearer token in access logs and
 * browser history — logged as open risk R15 — and a long-lived connection cannot
 * rely on the opening request's AsyncLocalStorage store either.
 *
 * It is dropped rather than patched, because the clone's own code shows SSE was
 * never load-bearing: `/messages` already accepted an `after` cursor commented
 * "poll fallback when SSE is unavailable", and the client called loadMessages() on
 * every (re)connect since "EventSource has no replay". The database was already
 * the authoritative path. So the feed polls `GET /messages?after=<cursor>`, which
 * runs through `protect` + `withTenant` like every other route here, and R15 stops
 * existing instead of being mitigated.
 *
 * Channel CRUD, stream selection, the feed, stats and settings — the same surface
 * as the Karnataka clone's router, with every query tenant-scoped through
 * `withTenant`, which the clone had no need of.
 */

const express = require('express');
const router = express.Router();

const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');
const { withTenant } = require('../utils/tenantFilter');

const liveService = require('../services/youtubeLiveService');
const LiveStream = require('../models/LiveStream');
const LiveChatMessage = require('../models/LiveChatMessage');

router.use(protect, requireAnyPageAccess(['/youtube-monitor']));

const fail = (res, err) => {
    const status = err.status || 500;
    if (status >= 500) console.error('[ytlive route]', err);
    res.status(status).json({ message: err.message || 'Live chat request failed' });
};

/* ─────────────────────────── settings ─────────────────────────── */

router.get('/settings', async (req, res) => {
    try {
        res.json(await liveService.getSettings(req.tenantId));
    } catch (err) { fail(res, err); }
});

router.put('/settings', async (req, res) => {
    try {
        res.json(await liveService.updateSettings(req.body || {}, req.user && req.user.id, req.tenantId));
    } catch (err) { fail(res, err); }
});

/* ─────────────────────────── channels (live state) ─────────────────────────── */

router.get('/channels', async (req, res) => {
    try {
        const channels = await LiveStream.find(withTenant(req, {}))
            .sort({ created_at: -1 })
            .lean();
        res.json({ channels, runtime: liveService.getRuntimeStats(req.tenantId) });
    } catch (err) { fail(res, err); }
});

router.post('/channels', async (req, res) => {
    try {
        const channel = await liveService.createChannel(req.body || {}, req.tenantId);
        res.status(201).json({ channel });
    } catch (err) { fail(res, err); }
});

router.delete('/channels/:id', async (req, res) => {
    try {
        const ok = await liveService.removeChannel(req.params.id, req.tenantId);
        if (!ok) return res.status(404).json({ message: 'Channel not found' });
        res.json({ message: 'Channel removed' });
    } catch (err) { fail(res, err); }
});

router.patch('/channels/:id', async (req, res) => {
    try {
        const patch = {};
        if (req.body.is_active !== undefined) patch.is_active = !!req.body.is_active;
        if (req.body.alignment !== undefined) {
            const allowed = ['ally', 'opposition', 'neutral', 'unknown'];
            if (!allowed.includes(req.body.alignment)) {
                return res.status(400).json({ message: `alignment must be one of ${allowed.join(', ')}` });
            }
            patch.alignment = req.body.alignment;
        }
        if (req.body.poll_interval_sec !== undefined) {
            const n = Number(req.body.poll_interval_sec);
            if (!Number.isFinite(n) || n < 0 || n > 300) {
                return res.status(400).json({ message: 'poll_interval_sec must be between 0 and 300' });
            }
            patch.poll_interval_sec = Math.round(n);
        }
        if (!Object.keys(patch).length) return res.status(400).json({ message: 'Nothing to update' });
        patch.updated_at = new Date();

        const row = await LiveStream.findOneAndUpdate(
            withTenant(req, { id: req.params.id }), { $set: patch }, { new: true },
        );
        if (!row) return res.status(404).json({ message: 'Channel not found' });

        // Pausing must take effect now, not at the next watcher tick.
        if (patch.is_active === false) liveService.stopPoller(req.tenantId, row.id);

        res.json(row);
    } catch (err) { fail(res, err); }
});

/** Pin a specific broadcast when a channel is running several at once. */
router.post('/channels/:id/select-stream', async (req, res) => {
    try {
        const videoId = req.body.video_id ? String(req.body.video_id).trim() : null;
        const doc = await LiveStream.findOne(withTenant(req, { id: req.params.id })).lean();
        if (!doc) return res.status(404).json({ message: 'Channel not found' });

        // Only a broadcast that is actually live can be read.
        if (videoId && !(doc.available_streams || []).some((v) => v.video_id === videoId)) {
            return res.status(400).json({ message: 'That stream has ended — refresh to see what is live now' });
        }

        const result = await liveService.selectStream(req.params.id, videoId, req.tenantId);
        if (!result) return res.status(404).json({ message: 'Channel not found' });

        const { channel, applied, chat_disabled } = result;
        let message = 'Now reading this stream';
        if (!applied) message = 'That stream just ended — reading the next one instead';
        else if (chat_disabled) message = 'Switched — this broadcast has live chat turned off';

        res.json({ channel, applied, chat_disabled, message });
    } catch (err) { fail(res, err); }
});

router.post('/channels/:id/refresh', async (req, res) => {
    try {
        const doc = await LiveStream.findOne(withTenant(req, { id: req.params.id })).lean();
        if (!doc) return res.status(404).json({ message: 'Channel not found' });
        await liveService.checkChannel(doc);
        const updated = await LiveStream.findOne(withTenant(req, { id: req.params.id })).lean();
        res.json({ channel: updated, live: updated.status === 'live' });
    } catch (err) { fail(res, err); }
});

router.post('/refresh-all', async (req, res) => {
    try {
        await liveService.runWatcherOnce();
        const channels = await LiveStream.find(withTenant(req, {})).sort({ created_at: -1 }).lean();
        res.json({ channels, runtime: liveService.getRuntimeStats(req.tenantId) });
    } catch (err) { fail(res, err); }
});

/* ─────────────────────────── the feed ─────────────────────────── */

/**
 * The live feed. Polled by the client.
 *
 * `after` is the cursor: pass the newest `created_at` you already hold and only
 * newer rows come back. Sorting is on `created_at`, NOT `published_at`, for the
 * cursor to be sound — a message can be published before one already stored (chat
 * chunks are not strictly ordered) and would then be skipped forever.
 *
 * `political=true` is the noise filter. Noise is stored, so the counts in /stats
 * tell the operator how much is being hidden.
 */
router.get('/messages', async (req, res) => {
    try {
        const { stream_id, video_id, sentiment, search, political, after, ids, limit = 100, page = 1 } = req.query;

        const filter = {};
        // Re-read specific messages (the feed refreshes ones still being analysed).
        if (ids) filter.id = { $in: String(ids).split(',').filter(Boolean).slice(0, 200) };
        if (stream_id) filter.stream_id = String(stream_id);
        if (video_id) filter.video_id = String(video_id);
        if (sentiment && sentiment !== 'all') filter.sentiment = String(sentiment);
        if (political === 'true') filter.is_political = true;
        if (search) {
            // Escaped: an operator pasting a chat message with regex characters
            // would otherwise either error or scan pathologically.
            const safe = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (safe) filter.text = { $regex: safe, $options: 'i' };
        }

        const isCursor = !!after;
        if (isCursor) {
            const d = new Date(after);
            if (Number.isNaN(d.getTime())) {
                return res.status(400).json({ message: 'after must be an ISO date' });
            }
            filter.created_at = { $gt: d };
        }

        const lim = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
        const pg = Math.max(1, parseInt(page, 10) || 1);

        const query = LiveChatMessage.find(withTenant(req, filter))
            .sort({ created_at: -1 })
            .limit(lim);

        // Paginate only when browsing history. A cursor poll must not skip:
        // `after` already bounds the result, and an offset on top of it would
        // drop rows that arrived between polls.
        if (!isCursor) query.skip((pg - 1) * lim);

        const [messages, total] = await Promise.all([
            query.lean(),
            isCursor ? Promise.resolve(null) : LiveChatMessage.countDocuments(withTenant(req, filter)),
        ]);

        res.json({
            messages,
            // Oldest-first is what a chat feed appends; the query sorts newest-first
            // so `limit` keeps the NEWEST rows rather than the oldest.
            cursor: messages.length ? messages[0].created_at : (after || null),
            pagination: total === null
                ? null
                : { page: pg, limit: lim, total, pages: Math.ceil(total / lim) || 1 },
        });
    } catch (err) { fail(res, err); }
});

/**
 * Feed counters.
 *
 * `hidden` is a real number because noise is stored — it tells the operator how
 * much the filter is keeping off screen, which the clone could not report at all.
 */
router.get('/stats', async (req, res) => {
    try {
        const base = {};
        if (req.query.stream_id) base.stream_id = String(req.query.stream_id);
        if (req.query.video_id) base.video_id = String(req.query.video_id);

        const rows = await LiveChatMessage.aggregate([
            { $match: withTenant(req, base) },
            {
                $group: {
                    _id: null,
                    total: { $sum: 1 },
                    political: { $sum: { $cond: ['$is_political', 1, 0] } },
                    positive: { $sum: { $cond: [{ $eq: ['$sentiment', 'positive'] }, 1, 0] } },
                    neutral: { $sum: { $cond: [{ $eq: ['$sentiment', 'neutral'] }, 1, 0] } },
                    negative: { $sum: { $cond: [{ $eq: ['$sentiment', 'negative'] }, 1, 0] } },
                    superchats: { $sum: { $cond: ['$is_superchat', 1, 0] } },
                },
            },
        ]);

        const r = rows[0] || {};
        const total = r.total || 0;
        const political = r.political || 0;

        res.json({
            total,
            political,
            hidden: total - political,
            sentiment: {
                positive: r.positive || 0,
                neutral: r.neutral || 0,
                negative: r.negative || 0,
            },
            superchats: r.superchats || 0,
            runtime: liveService.getRuntimeStats(req.tenantId),
        });
    } catch (err) { fail(res, err); }
});

/** Who is talking most. Political messages only — ranking noise is meaningless. */
router.get('/top-authors', async (req, res) => {
    try {
        const base = { is_political: true };
        if (req.query.stream_id) base.stream_id = String(req.query.stream_id);

        const rows = await LiveChatMessage.aggregate([
            { $match: withTenant(req, base) },
            {
                $group: {
                    _id: '$author_channel_id',
                    author_name: { $last: '$author_name' },
                    author_photo: { $last: '$author_photo' },
                    messages: { $sum: 1 },
                    negative: { $sum: { $cond: [{ $eq: ['$sentiment', 'negative'] }, 1, 0] } },
                    positive: { $sum: { $cond: [{ $eq: ['$sentiment', 'positive'] }, 1, 0] } },
                },
            },
            { $sort: { messages: -1 } },
            { $limit: Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20)) },
        ]);

        res.json({ authors: rows });
    } catch (err) { fail(res, err); }
});

module.exports = router;
