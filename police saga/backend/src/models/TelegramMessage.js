const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * A Telegram message fetched through the Unified API and stored HERE.
 *
 * The upstream service collects into its own SQLite; this is our copy. Message
 * listing and search in the tool run against this collection, so what an
 * analyst sees is what this tenant has ingested — not the shared upstream
 * database, which every tenant would otherwise see in common.
 *
 * Channel details are denormalised onto each message. A message is almost never
 * read without wanting to know which channel it came from, and a separate
 * channels collection would mean a lookup on every list page.
 */
const telegramMessageSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true,
  },

  // Telegram's own per-channel message number. Unique only within a channel,
  // which is why the uniqueness index below spans both.
  telegram_message_id: { type: Number, required: true },

  // The channel/group this came from.
  channel_id: { type: String, required: true, index: true },
  channel_username: String,
  channel_title: String,

  // The upstream source row, when the message came from a registered source.
  // Absent for live-search and provider results, which are not tied to one.
  source_id: { type: Number, index: true },

  sender_id: String,
  sender_username: { type: String, index: true },
  sender_display_name: String,

  message_date: { type: Date, index: true },
  edit_date: Date,

  text: String,

  views: Number,
  forwards: Number,
  reply_count: Number,

  media_type: { type: String, index: true },
  source_url: String,

  /**
   * How this message reached us:
   *   monitor      pulled from a registered source the upstream collects on a schedule
   *   live_search  a live MTProto keyword search
   *   provider     a direct provider-API fetch, storage-decoupled upstream
   *
   * Kept because the three differ in completeness and in cost to re-fetch.
   */
  origin: {
    type: String,
    enum: ['monitor', 'live_search', 'provider'],
    default: 'monitor',
    index: true,
  },

  // What we were searching for when this arrived.
  query_context: {
    query: String,
    operation: String,
  },

  // Upstream's own bookkeeping, carried across so a message can be traced back.
  collected_at: Date,
  raw_data_hash: String,
  processing_status: String,

  fetched_at: { type: Date, default: Date.now, index: true },
  fetched_by: String,
}, {
  timestamps: true,
  collection: 'telegram_messages',
});

// One copy of a given message per tenant. Scoped by channel because Telegram
// message ids restart per channel.
telegramMessageSchema.index(
  { tenant_id: 1, channel_id: 1, telegram_message_id: 1 },
  { unique: true },
);

// The list view and the common filters.
telegramMessageSchema.index({ tenant_id: 1, message_date: -1 });
telegramMessageSchema.index({ tenant_id: 1, channel_id: 1, message_date: -1 });
telegramMessageSchema.index({ tenant_id: 1, source_id: 1, message_date: -1 });
telegramMessageSchema.index({ tenant_id: 1, sender_username: 1, message_date: -1 });
telegramMessageSchema.index({ tenant_id: 1, fetched_at: -1 });

telegramMessageSchema.index({ text: 'text' });

module.exports = tenantModel('TelegramMessage', telegramMessageSchema);
