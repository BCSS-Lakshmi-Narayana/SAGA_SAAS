/**
 * Settings for the YouTube LIVE feed only.
 *
 * Deliberately its own collection rather than fields on the shared `Settings`
 * model, so nothing here can affect monitoring, alerts or grievance config.
 * `Settings` also still carries five dead plaintext-key fields; adding to it is
 * not a direction worth extending.
 *
 * One document PER TENANT — the clone used a fixed `id: 'ytlive'` singleton,
 * which under per-tenant databases would still have been one row per DB but
 * reads with no tenant filter. Keyed on tenant_id here so the filter is real.
 */

const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

const youTubeLiveSettingsSchema = new mongoose.Schema({
    tenant_id: { type: String, required: true, unique: true, index: true },

    /**
     * How often to check watched channels for a NEW live broadcast.
     *
     * This is the going-live check, not the chat read. It costs no YouTube Data
     * API quota (it reads the public channel page), but each tick makes one
     * request per watched channel, so it is worth slowing down as the list grows.
     */
    watch_interval_sec: { type: Number, default: 180, min: 30, max: 3600 },

    /** Hide non-political chatter in the feed by default. */
    hide_noise_by_default: { type: Boolean, default: true },

    updated_at: { type: Date, default: Date.now },
    updated_by: { type: String, default: null },
});

module.exports = tenantModel('YouTubeLiveSettings', youTubeLiveSettingsSchema);
