const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

/**
 * A recurring backup: the same database selection, run on a clock.
 *
 * The schedule is stored as its parts — frequency, local time, weekday or day of
 * month, timezone — rather than as a cron string. Cron has no notion of a
 * timezone, so "02:30" in a cron expression means 02:30 wherever the server
 * happens to be; storing the zone explicitly is what makes a schedule mean the
 * same thing after the process moves. next_run_at is the resolved UTC instant
 * derived from those parts, and is what the ticker actually queries on.
 */
const backupScheduleSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    db_names: { type: [String], default: [] },

    frequency: { type: String, enum: ['daily', 'weekly', 'monthly'], default: 'daily' },
    // 24-hour local time, "HH:MM".
    time_of_day: { type: String, default: '02:00' },
    // Sunday is 0, matching Date#getDay. Only read when frequency is 'weekly'.
    day_of_week: { type: Number, min: 0, max: 6, default: 0 },
    // Capped at 28 by the controller: a schedule set for the 31st would skip
    // February entirely, which is not what anyone means by "monthly".
    day_of_month: { type: Number, min: 1, max: 28, default: 1 },
    timezone: { type: String, default: 'Asia/Kolkata' },

    // How many finished backups from this schedule to keep. Unattended backups
    // accumulate forever otherwise — this is what stops a nightly job filling the
    // disk. 0 disables the sweep and keeps everything.
    keep_last: { type: Number, default: 7, min: 0 },

    enabled: { type: Boolean, default: true, index: true },

    // The resolved next fire time. Indexed because the ticker's only query is
    // "enabled, and due before now".
    next_run_at: { type: Date, index: true },

    last_run_at: Date,
    last_status: { type: String, enum: ['completed', 'failed', 'skipped', null], default: null },
    last_error: { type: String, default: '' },
    last_backup_id: { type: String, default: null },
    run_count: { type: Number, default: 0 },

    created_by: {
      id: String,
      email: String,
      full_name: String,
    },

    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now },
  },
  { collection: 'backup_schedules' }
);

module.exports = mongoose.model('BackupSchedule', backupScheduleSchema);
