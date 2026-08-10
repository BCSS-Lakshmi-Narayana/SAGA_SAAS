const BackupSchedule = require('../models/BackupSchedule');
const Backup = require('../models/Backup');
const backupService = require('../services/backupService');
const scheduler = require('../services/backupScheduleService');
const logger = require('../utils/logger');

/**
 * Recurring backup schedules.
 *
 * The handlers here only describe *when* a backup should happen. What happens
 * when it does is the manual path's code, reached through the scheduler, so a
 * scheduled backup cannot drift out of step with a hand-made one.
 */

const FREQUENCIES = new Set(['daily', 'weekly', 'monthly']);

const shape = (doc) => ({
  id: doc.id,
  title: doc.title,
  description: doc.description,
  db_names: doc.db_names || [],
  frequency: doc.frequency,
  time_of_day: doc.time_of_day,
  day_of_week: doc.day_of_week,
  day_of_month: doc.day_of_month,
  timezone: doc.timezone,
  keep_last: doc.keep_last,
  enabled: doc.enabled,
  next_run_at: doc.next_run_at,
  last_run_at: doc.last_run_at,
  last_status: doc.last_status,
  last_error: doc.last_error,
  last_backup_id: doc.last_backup_id,
  run_count: doc.run_count,
  created_by: doc.created_by,
  created_at: doc.created_at,
});

/**
 * Normalises and vets a schedule body. Returns either the fields to persist or
 * the reason they were refused — the same shape for create and update, so the
 * two cannot validate differently.
 */
const readScheduleBody = async (body, existing = null) => {
  const title = String(body?.title ?? existing?.title ?? '').trim();
  if (!title) return { error: 'Title is required' };

  const requested = Array.isArray(body?.db_names) ? body.db_names : existing?.db_names;
  const dbNames = [...new Set((requested || []).map((n) => String(n || '').trim()).filter(Boolean))];
  if (!dbNames.length) return { error: 'Select at least one database to back up' };

  // The same two checks the manual path makes, applied when the schedule is
  // saved rather than only when it fires. A schedule that could never produce a
  // valid backup should be refused while someone is looking at the form, not
  // silently fail at 2am.
  const selection = await backupService.validateSelection(dbNames);
  if (selection.unknown.length) {
    return { error: `Unknown database${selection.unknown.length > 1 ? 's' : ''}: ${selection.unknown.map((n) => `"${n}"`).join(', ')}` };
  }
  if (!selection.withinLimit) {
    return { error: `That selection is over the size limit for one backup. Split it across two schedules.` };
  }

  const frequency = String(body?.frequency ?? existing?.frequency ?? 'daily');
  if (!FREQUENCIES.has(frequency)) return { error: `Frequency must be one of: ${[...FREQUENCIES].join(', ')}` };

  const rawTime = String(body?.time_of_day ?? existing?.time_of_day ?? '02:00').trim();
  if (!/^\d{1,2}:\d{2}$/.test(rawTime)) return { error: 'Time must look like HH:MM, e.g. 02:30' };
  const { hour, minute } = scheduler.parseTimeOfDay(rawTime);

  const timezone = String(body?.timezone ?? existing?.timezone ?? 'Asia/Kolkata');
  if (!scheduler.isValidTimezone(timezone)) return { error: `"${timezone}" is not a recognised timezone` };

  const keepLastRaw = body?.keep_last ?? existing?.keep_last ?? 7;
  const keepLast = Math.max(0, Math.min(365, Number(keepLastRaw) || 0));

  return {
    fields: {
      title,
      description: String(body?.description ?? existing?.description ?? '').trim(),
      db_names: dbNames,
      frequency,
      time_of_day: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      day_of_week: Math.max(0, Math.min(6, Number(body?.day_of_week ?? existing?.day_of_week ?? 0) || 0)),
      // Clamped to 28 so a monthly schedule fires in February too — a run set for
      // the 31st would simply never happen in most months.
      day_of_month: Math.max(1, Math.min(28, Number(body?.day_of_month ?? existing?.day_of_month ?? 1) || 1)),
      timezone,
      keep_last: keepLast,
      enabled: body?.enabled !== undefined ? Boolean(body.enabled) : (existing?.enabled ?? true),
      updated_at: new Date(),
    },
  };
};

module.exports = {
  // Offered alongside the databases so the form can present a sensible list
  // without shipping the full IANA database to the browser.
  getScheduleOptions: (req, res) => {
    res.json({
      ok: true,
      frequencies: [...FREQUENCIES],
      timezones: [
        'Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London',
        'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney',
      ],
      default_timezone: process.env.BACKUP_TIMEZONE || 'Asia/Kolkata',
    });
  },

  getSchedules: async (req, res) => {
    try {
      const schedules = await BackupSchedule.find({}).sort({ created_at: -1 }).lean();
      res.json({ ok: true, schedules: schedules.map(shape) });
    } catch (error) {
      logger.error('getSchedules', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  createSchedule: async (req, res) => {
    try {
      const { fields, error } = await readScheduleBody(req.body);
      if (error) return res.status(400).json({ ok: false, message: error });

      const schedule = await BackupSchedule.create({
        ...fields,
        created_by: {
          id: req.superAdmin?.id,
          email: req.superAdmin?.email,
          full_name: req.superAdmin?.full_name,
        },
      });

      // Resolved immediately rather than on the next tick, so the form can show
      // the admin exactly when it will first run before they navigate away.
      schedule.next_run_at = fields.enabled ? scheduler.computeNextRun(schedule, new Date()) : null;
      await schedule.save();

      res.status(201).json({ ok: true, schedule: shape(schedule) });
    } catch (error) {
      logger.error('createSchedule', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  updateSchedule: async (req, res) => {
    try {
      const existing = await BackupSchedule.findOne({ id: req.params.scheduleId });
      if (!existing) return res.status(404).json({ ok: false, message: 'Schedule not found' });

      const { fields, error } = await readScheduleBody(req.body, existing.toObject());
      if (error) return res.status(400).json({ ok: false, message: error });

      Object.assign(existing, fields);
      // Recomputed from the new settings rather than left as it was: editing a
      // 02:00 schedule to 23:00 that already has a next_run_at of 02:00 would
      // otherwise fire once more at the old time before honouring the change.
      existing.next_run_at = fields.enabled ? scheduler.computeNextRun(existing, new Date()) : null;
      await existing.save();

      res.json({ ok: true, schedule: shape(existing) });
    } catch (error) {
      logger.error('updateSchedule', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  deleteSchedule: async (req, res) => {
    try {
      const schedule = await BackupSchedule.findOne({ id: req.params.scheduleId }).lean();
      if (!schedule) return res.status(404).json({ ok: false, message: 'Schedule not found' });

      await BackupSchedule.deleteOne({ id: schedule.id });
      // The archives it already produced are left alone and simply lose their
      // schedule: they are backups an admin may still need, and deleting a
      // timetable should not delete data.
      await Backup.updateMany({ schedule_id: schedule.id }, { $set: { schedule_id: null } });

      res.json({ ok: true, message: 'Schedule deleted' });
    } catch (error) {
      logger.error('deleteSchedule', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  // Runs a schedule immediately without disturbing its timetable — the way to
  // find out whether a 2am job works without waiting until 2am.
  runScheduleNow: async (req, res) => {
    try {
      const schedule = await BackupSchedule.findOne({ id: req.params.scheduleId }).lean();
      if (!schedule) return res.status(404).json({ ok: false, message: 'Schedule not found' });

      // Deliberately not awaited: the dump takes as long as it takes, and this
      // handler answers the same way the manual create does.
      scheduler.runSchedule(schedule).catch((err) => logger.error('runScheduleNow', err));

      res.status(202).json({ ok: true, message: `Running "${schedule.title}" now` });
    } catch (error) {
      logger.error('runScheduleNow', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },
};
