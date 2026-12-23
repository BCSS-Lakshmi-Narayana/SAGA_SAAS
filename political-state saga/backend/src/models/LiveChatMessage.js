/**
 * LiveChatMessage — one YouTube live-chat comment, analysed.
 *
 * ── Noise is STORED, never discarded ──────────────────────────────────────────
 * Live chat is mostly not political ("first", "hi anna", emoji spam). Those rows
 * are kept and flagged `is_political: false`, not dropped, so the feed can hide
 * them behind a filter and still show a true message total — and so a relevance
 * rule that turns out to be too strict can be re-run over real history instead of
 * having silently thrown its evidence away. `GET /messages?political=true` is the
 * hiding mechanism; the field is indexed for it.
 *
 * ── THE ONE RULE ──────────────────────────────────────────────────────────────
 * `sentiment` here is the GENERIC tone of the comment (positive/negative about
 * whatever it discusses) — it is NOT client-relative stance. A chat message
 * praising the opposition is `positive`. Client-relative reading is `stance`,
 * which only the LLM path fills; when the LLM is off it stays null and the UI
 * renders '—'. Never infer stance from `sentiment`. Once the LLM pass completes
 * (services/liveChat/liveChatAnalyzer.js), `sentiment` holds the client-axis
 * sentiment, the same value mentions, posts and news carry.
 */

const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const tenantModel = require('./tenantModel');

const liveChatMessageSchema = new mongoose.Schema({
    id: { type: String, default: uuidv4, unique: true },

    tenant_id: { type: String, required: true, index: true },

    /** `LiveStream.id` this arrived on. */
    stream_id: { type: String, required: true, index: true },
    video_id: { type: String, default: null, index: true },

    /**
     * YouTube's own per-message id. The dedupe key: the chat cursor can re-serve a
     * message after a reconnect, and the watcher retries chunks on transient
     * failures. Tenant-scoped unique, because two tenants watching the same
     * broadcast each legitimately store their own copy.
     */
    message_id: { type: String, required: true },

    author_channel_id: { type: String, default: null, index: true },
    author_name: { type: String, default: 'Unknown' },
    author_photo: { type: String, default: null },
    is_moderator: { type: Boolean, default: false },
    is_member: { type: Boolean, default: false },
    is_owner: { type: Boolean, default: false },
    badges: { type: [String], default: [] },

    text: { type: String, default: '' },
    /** Set only when a translation was produced; null is not "same as text". */
    text_en: { type: String, default: null },
    language: { type: String, default: null },

    /**
     * Ordered render sequence, non-empty ONLY when the message contains a custom
     * channel emoji (which has no Unicode equivalent). Standard emoji stay inline
     * in `text` because they are already the right thing to show.
     */
    display_parts: {
        type: [{
            _id: false,
            part_type: { type: String, enum: ['text', 'custom_emoji'] },
            value: { type: String },
            emoji_id: { type: String },
            image_url: { type: String },
            alt: { type: String },
        }],
        default: [],
    },

    is_superchat: { type: Boolean, default: false },
    superchat_amount: { type: String, default: null },

    /* ─── analysis ─── */

    /** Generic tone. See THE ONE RULE above — this is not stance. */
    sentiment: {
        type: String,
        enum: ['positive', 'neutral', 'negative'],
        default: 'neutral',
        index: true,
    },
    sentiment_score: { type: Number, default: 0 },

    /** The noise filter. Indexed — this is what `?political=true` reads. */
    is_political: { type: Boolean, default: false, index: true },
    // Names a party or leader but the keyword gate found no second signal. With the
    // LLM on, it is queued and the model decides; it stays out of the political feed
    // (is_political false) unless the model finds a political stance.
    entity_candidate: { type: Boolean, default: false },
    political_relevance: { type: Number, default: 0 },

    /** Which entities from the tenant's own roster this names. */
    matched_entities: { type: [String], default: [] },

    /**
     * LLM-only fields. Null under the lexicon path — NOT zero, NOT 'neutral'.
     * RULE 2: a missing value is not good news. The UI renders '—' for null.
     */
    stance: { type: String, default: null },
    tone: { type: String, default: null },
    target_entity: { type: String, default: null },
    risk_level: { type: String, default: null },
    needs_review: { type: Boolean, default: false },
    review_reason: { type: String, default: '' },

    analysis_provider: {
        type: String,
        enum: ['lexicon', 'llm', 'fallback'],
        default: 'lexicon',
    },
    analysis_reason: { type: String, default: null },
    analysis_status: {
        type: String,
        enum: ['pending', 'analyzing', 'complete', 'failed'],
        default: 'complete',
        index: true,
    },
    analysis_queued_at: { type: Date, default: null },
    analysis_started_at: { type: Date, default: null },
    analysis_completed_at: { type: Date, default: null },
    analysis_attempts: { type: Number, default: 0 },

    published_at: { type: Date, default: Date.now, index: true },
    created_at: { type: Date, default: Date.now },

    /**
     * Set ONLY on non-political rows (see the TTL index below). Storing every
     * message makes the noise filter honest and lets a too-strict relevance rule
     * be re-run over real history — but chat bursts to hundreds of messages per
     * 10 seconds, so keeping the noise forever is not an option either.
     *
     * Mongo's TTL monitor only deletes documents whose TTL field holds a date, so
     * leaving this unset on political rows keeps them permanently. That is the
     * whole mechanism: noise self-expires, signal does not.
     */
    expires_at: { type: Date, default: null },
});

// Dedupe key — tenant-scoped, never global (see `message_id` above).
liveChatMessageSchema.index({ tenant_id: 1, message_id: 1 }, { unique: true });
// The feed's own query: this tenant's messages on one stream, newest first.
liveChatMessageSchema.index({ tenant_id: 1, stream_id: 1, published_at: -1 });
// The poll cursor (`?after=`) sorts on arrival, not broadcast time.
liveChatMessageSchema.index({ tenant_id: 1, stream_id: 1, created_at: -1 });
// Noise-hidden feed + sentiment facet, both tenant-leading.
liveChatMessageSchema.index({ tenant_id: 1, stream_id: 1, is_political: 1, published_at: -1 });
liveChatMessageSchema.index({ tenant_id: 1, stream_id: 1, sentiment: 1 });
// The LLM queue sweep, when enabled.
liveChatMessageSchema.index({ tenant_id: 1, analysis_status: 1, analysis_queued_at: 1 });
// Noise expiry. expireAfterSeconds:0 means "delete when expires_at passes" — the
// row itself carries its own deadline. Rows with expires_at null are never touched,
// which is how political messages are kept indefinitely.
liveChatMessageSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

module.exports = tenantModel('LiveChatMessage', liveChatMessageSchema);
