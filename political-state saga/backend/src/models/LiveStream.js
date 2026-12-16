/**
 * LiveStream — per-broadcast runtime state for a YouTube channel we watch.
 *
 * The channel registry for the live feed, ported from the Karnataka clone: one row
 * per (tenant, channel_ref), holding both the channel's identity and the state of
 * whichever broadcast is on air right now.
 *
 * The row survives a broadcast ending — status goes back to 'idle' and
 * `continuation` is cleared, ready for the next stream.
 */

const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const tenantModel = require('./tenantModel');

const liveStreamSchema = new mongoose.Schema({
    id: { type: String, default: uuidv4, unique: true },

    tenant_id: { type: String, required: true, index: true },

    channel_ref: { type: String, required: true },   // @handle or UC… as entered
    channel_id: { type: String, default: null },     // resolved UC…
    channel_name: { type: String, default: '' },

    /** Watch this channel? Pausing stops its poller without losing its history. */
    is_active: { type: Boolean, default: true },

    /**
     * Which camp this channel speaks for, when known. Mirrors the stance engine's
     * vocabulary so a live-chat row can be read the same way as any other content.
     * 'unknown' is the honest default — RULE 2: a missing value is not good news.
     */
    alignment: {
        type: String,
        enum: ['ally', 'opposition', 'neutral', 'unknown'],
        default: 'unknown',
    },

    /** 0 = use the tenant's global watch interval. Per-channel override in seconds. */
    poll_interval_sec: { type: Number, default: 0, min: 0, max: 300 },

    /**
     * Every broadcast this channel has live right now, newest/biggest first.
     * A channel can run several at once (a rally, a studio feed, a 24/7 loop), and
     * reading only YouTube's "primary" pick made seven streams look like one.
     */
    available_streams: {
        type: [{
            _id: false,
            video_id: { type: String },
            title: { type: String, default: '' },
            viewers: { type: Number, default: 0 },
            thumbnail: { type: String, default: null },
        }],
        default: [],
    },
    available_streams_updated_at: { type: Date, default: null },

    /** Operator's explicit pick. Null = let the watcher choose the biggest. */
    selected_video_id: { type: String, default: null },

    /* ─── the broadcast currently being read ─── */
    video_id: { type: String, default: null, index: true },
    video_title: { type: String, default: '' },
    thumbnail: { type: String, default: null },

    status: {
        type: String,
        enum: ['idle', 'live', 'ended', 'error'],
        default: 'idle',
        index: true,
    },

    /** InnerTube chat cursor. Null when not reading. */
    continuation: { type: String, default: null },
    chat_disabled: { type: Boolean, default: false },
    last_error: { type: String, default: null },

    message_count: { type: Number, default: 0 },
    sentiment_counts: {
        positive: { type: Number, default: 0 },
        neutral: { type: Number, default: 0 },
        negative: { type: Number, default: 0 },
    },

    started_at: { type: Date, default: null },
    ended_at: { type: Date, default: null },
    last_polled_at: { type: Date, default: null },

    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now },
});

// One live row per channel per tenant. Tenant-leading and tenant-scoped: the same
// channel is legitimately watched by more than one tenant, so this must never be
// globally unique.
liveStreamSchema.index({ tenant_id: 1, channel_ref: 1 }, { unique: true });
// The watcher's own query: which of this tenant's channels are due a poll.
liveStreamSchema.index({ tenant_id: 1, is_active: 1, status: 1 });
liveStreamSchema.index({ tenant_id: 1, status: 1, last_polled_at: 1 });

liveStreamSchema.pre('save', function (next) {
    this.updated_at = new Date();
    next();
});

module.exports = tenantModel('LiveStream', liveStreamSchema);
