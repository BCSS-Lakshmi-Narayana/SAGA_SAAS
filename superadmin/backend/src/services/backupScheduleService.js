const BackupSchedule = require('../models/BackupSchedule');
const Backup = require('../models/Backup');
const backupService = require('./backupService');
const logger = require('../utils/logger');

/**
 * The clock behind scheduled backups.
 *
 * Rather than registering in-memory cron jobs, each schedule stores the UTC
 * instant it is next due and a ticker asks the database "what is due?" every
 * minute. Two things fall out of that which cron in memory does not give you: a
 * schedule survives a restart without being re-registered, and a run missed
 * while the process was down is still visible as an overdue row and gets picked
 * up on the next tick instead of being silently lost.
 */

// How often to look for due schedules. A minute is the resolution of the
// schedule itself (times are HH:MM), so checking faster only costs queries.
const TICK_MS = Number(process.env.BACKUP_SCHEDULER_TICK_MS) || 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

let timer = null;
// Guards against a tick starting while the previous one is still working, which
// would let two runs claim the same schedule inside one process.
let ticking = false;

/**
 * How far `timeZone` is from UTC at a given instant, in milliseconds.
 *
 * Derived by formatting the instant into the zone and reading the wall-clock
 * back out, because that is the only way to get an offset that is correct for
 * that particular date — a fixed offset per zone would be wrong for half the
 * year anywhere that observes daylight saving.
 */
const zoneOffsetMs = (date, timeZone) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);

  const at = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  // Hour 24 is how some environments spell midnight in hour12:false.
  const hour = Number(at.hour) % 24;
  const asIfUtc = Date.UTC(Number(at.year), Number(at.month) - 1, Number(at.day), hour, Number(at.minute), Number(at.second));
  return asIfUtc - date.getTime();
};

// The calendar date and time showing on the wall in `timeZone` at a given
// instant. Defined ahead of zonedTimeToUtc because that function reads a
// candidate back through this to tell a real time from one inside a DST gap.
const localDateParts = (date, timeZone) => {
  const at = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
      hour: '2-digit', minute: '2-digit',
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(at.year),
    month: Number(at.month),
    day: Number(at.day),
    weekday: weekdays[at.weekday],
    hour: Number(at.hour) % 24,
    minute: Number(at.minute),
  };
};

/**
 * The UTC instant at which the wall clock in `timeZone` reads the given local
 * date and time.
 *
 * Offsets are a function of the instant, but here the instant is what's being
 * solved for — so guess, measure the offset at the guess, and correct.
 *
 * Two awkward cases are settled deliberately. On the day clocks spring forward,
 * the requested time may not exist at all (02:30 is skipped when 01:59 becomes
 * 03:00); the run is pushed forward past the gap so it still happens that day,
 * rather than falling back to before the jump — which would move a 02:30 backup
 * to 01:30 and, worse, run it an hour earlier than every other day. Where clocks
 * fall back the hour happens twice and either instant is a truthful answer; the
 * earlier one is taken.
 */
const zonedTimeToUtc = (year, month, day, hour, minute, timeZone) => {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstOffset = zoneOffsetMs(new Date(guess), timeZone);

  // Correcting by the offset measured at the guess. When the guess and the
  // answer sit on the same side of any transition — almost always — this is it.
  const candidate = new Date(guess - firstOffset);
  const secondOffset = zoneOffsetMs(candidate, timeZone);
  if (secondOffset === firstOffset) return candidate;

  // The correction crossed a transition. Re-correct with the offset that
  // actually applies there and keep that answer only if it truly reads back as
  // the requested wall time; if it doesn't, the requested time is inside a gap
  // and `candidate` is the instant just past it.
  const recorrected = new Date(guess - secondOffset);
  const reading = localDateParts(recorrected, timeZone);
  return reading.hour === hour && reading.minute === minute ? recorrected : candidate;
};

const parseTimeOfDay = (value) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return { hour: 2, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute };
};

const isValidTimezone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/**
 * The first moment strictly after `from` at which this schedule should fire.
 *
 * Candidate local dates are walked one day at a time and each is converted to an
 * instant, rather than adding 24h/7d/1mo to the previous run. Arithmetic on
 * instants drifts across a daylight-saving change — a 02:00 daily backup would
 * silently become 01:00 or 03:00 — whereas re-resolving the local wall time each
 * day keeps it at 02:00 all year. A year of candidates is far more than any of
 * the three frequencies needs and terminates even for a nonsense schedule.
 */
const computeNextRun = (schedule, from = new Date()) => {
  const timeZone = isValidTimezone(schedule.timezone) ? schedule.timezone : 'UTC';
  const { hour, minute } = parseTimeOfDay(schedule.time_of_day);
  const dayOfMonth = Math.min(28, Math.max(1, Number(schedule.day_of_month) || 1));
  const dayOfWeek = Math.min(6, Math.max(0, Number(schedule.day_of_week) || 0));

  for (let offset = 0; offset <= 400; offset += 1) {
    const probe = new Date(from.getTime() + offset * DAY_MS);
    const local = localDateParts(probe, timeZone);

    if (schedule.frequency === 'weekly' && local.weekday !== dayOfWeek) continue;
    if (schedule.frequency === 'monthly' && local.day !== dayOfMonth) continue;

    const candidate = zonedTimeToUtc(local.year, local.month, local.day, hour, minute, timeZone);
    if (candidate.getTime() > from.getTime()) return candidate;
  }
  return null;
};

/**
 * Deletes the oldest finished backups from a schedule beyond its keep_last.
 *
 * Scoped to one schedule's own runs by schedule_id: a retention rule set on a
 * nightly job has no business deleting a backup someone took by hand. Running
 * rows are left alone — they have no archive to remove yet and are not history.
 */
const pruneOldRuns = async (schedule) => {
  const keep = Number(schedule.keep_last);
  if (!keep || keep < 1) return 0;

  const finished = await Backup.find({ schedule_id: schedule.id, status: { $ne: 'running' } })
    .sort({ created_at: -1 })
    .skip(keep)
    .select('id file_name s3_bucket s3_key s3_region s3_endpoint')
    .lean();

  for (const old of finished) {
    await backupService.removeArchive(old.file_name).catch(() => {});
    // Retention has to reach the bucket too, or a nightly schedule keeps 7 rows
    // locally while quietly accumulating every archive it ever made in S3. Each
    // row is deleted at the address it recorded, not at wherever the platform
    // points today.
    if (old.s3_key) {
      const where = (old.s3_region || old.s3_endpoint)
        ? { region: old.s3_region || '', endpoint: old.s3_endpoint || '' }
        : null;
      await require('./backupStorageService').deleteObject(old.s3_bucket, old.s3_key, null, where)
        .catch((err) => logger.error('pruneOldRuns:s3', err));
    }
    await Backup.deleteOne({ id: old.id });
  }
  return finished.length;
};

/**
 * Runs one schedule and records the outcome on it.
 *
 * Waits for the dump to finish rather than firing and forgetting, because a
 * schedule's last_status is meaningless if it is written before the work is
 * done — and because the retention sweep must not run until the new backup
 * exists, or it would count one short and prune one too many.
 */
const runSchedule = async (schedule) => {
  // Required late to avoid a cycle: the controller owns starting a backup, and
  // the schedule controller reaches this service through its own module.
  const { startBackup } = require('../controllers/backupController');

  const started = await startBackup({
    title: schedule.title,
    description: schedule.description,
    dbNames: schedule.db_names,
    scheduleId: schedule.id,
    createdBy: { id: 'scheduler', full_name: `Schedule — ${schedule.title}` },
  });

  if (!started.ok) {
    // A refusal is normal operation, not a crash: the databases may be mid-dump
    // from another schedule, or the selection may have grown past the ceiling.
    // Recorded on the schedule so it is visible in the UI, and tried again at
    // the next slot rather than retried in a loop.
    await BackupSchedule.updateOne({ id: schedule.id }, {
      $set: {
        last_run_at: new Date(),
        last_status: 'skipped',
        last_error: started.message,
        updated_at: new Date(),
      },
    });
    return { ok: false, message: started.message };
  }

  // startBackup deliberately does not await the dump, so poll the row rather
  // than reaching into its internals.
  const backupId = started.backup.id;
  let settled = null;
  for (let i = 0; i < 24 * 60 * 4; i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    settled = await Backup.findOne({ id: backupId }).select('status error').lean();
    if (!settled || settled.status !== 'running') break;
  }

  await BackupSchedule.updateOne({ id: schedule.id }, {
    $set: {
      last_run_at: new Date(),
      last_status: settled?.status === 'completed' ? 'completed' : 'failed',
      last_error: settled?.status === 'completed' ? '' : (settled?.error || 'Backup did not finish'),
      last_backup_id: backupId,
      updated_at: new Date(),
    },
    $inc: { run_count: 1 },
  });

  await pruneOldRuns(schedule).catch((err) => logger.error('pruneOldRuns', err));
  return { ok: true, backupId, status: settled?.status };
};

/**
 * One pass: find what's due, claim it, run it.
 *
 * The claim is a conditional update on the value of next_run_at that was just
 * read — whoever writes the new time first owns the run. Without it, two app
 * instances behind a load balancer would each see the same due schedule and
 * dump the same databases twice. Advancing the time before running (rather than
 * after) also means a dump that outlasts its own interval cannot re-trigger
 * itself while it is still going.
 */
const tick = async (now = new Date()) => {
  if (ticking) return { claimed: 0, skipped: 'already running' };
  ticking = true;
  let claimedCount = 0;

  try {
    const due = await BackupSchedule.find({ enabled: true, next_run_at: { $lte: now } }).lean();

    for (const schedule of due) {
      const next = computeNextRun(schedule, now);
      const claimed = await BackupSchedule.findOneAndUpdate(
        { id: schedule.id, next_run_at: schedule.next_run_at },
        { $set: { next_run_at: next, updated_at: new Date() } },
        { new: true }
      ).lean();

      if (!claimed) continue; // another instance got there first
      claimedCount += 1;

      try {
        await runSchedule(schedule);
      } catch (err) {
        logger.error('runSchedule', err);
        await BackupSchedule.updateOne({ id: schedule.id }, {
          $set: { last_run_at: new Date(), last_status: 'failed', last_error: err.message },
        }).catch(() => {});
      }
    }
  } catch (err) {
    logger.error('backupScheduler:tick', err);
  } finally {
    ticking = false;
  }

  return { claimed: claimedCount };
};

/**
 * Fills in next_run_at for any schedule missing one, then starts the ticker.
 *
 * The backfill covers schedules written before this ran and any left without a
 * time by a crash mid-save — without it such a schedule is enabled but can never
 * become due, which looks exactly like the feature being broken.
 */
const start = async () => {
  if (timer) return;

  try {
    const orphans = await BackupSchedule.find({ enabled: true, next_run_at: null }).lean();
    for (const schedule of orphans) {
      await BackupSchedule.updateOne(
        { id: schedule.id },
        { $set: { next_run_at: computeNextRun(schedule, new Date()) } }
      );
    }
    if (orphans.length) console.log(`[backup-scheduler] Scheduled ${orphans.length} schedule(s) that had no next run`);
  } catch (err) {
    logger.error('backupScheduler:start', err);
  }

  timer = setInterval(() => { tick().catch((err) => logger.error('backupScheduler:interval', err)); }, TICK_MS);
  // Never hold the process open on account of the ticker alone.
  if (timer.unref) timer.unref();
  console.log(`[backup-scheduler] Watching for due backups every ${Math.round(TICK_MS / 1000)}s`);
};

const stop = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

module.exports = {
  TICK_MS,
  zoneOffsetMs,
  zonedTimeToUtc,
  localDateParts,
  parseTimeOfDay,
  isValidTimezone,
  computeNextRun,
  pruneOldRuns,
  runSchedule,
  tick,
  start,
  stop,
};
