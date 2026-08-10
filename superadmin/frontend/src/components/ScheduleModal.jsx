import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { X, AlertTriangle, Loader2, CheckCircle2, ShieldAlert, CalendarClock } from 'lucide-react';
import DatabasePicker, { useDatabaseCatalog, isOverLimit } from './DatabasePicker';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const BLANK = {
  title: '',
  description: '',
  frequency: 'daily',
  time_of_day: '02:00',
  day_of_week: 0,
  day_of_month: 1,
  timezone: 'Asia/Kolkata',
  keep_last: 7,
  enabled: true,
};

/**
 * Create or edit a recurring backup.
 *
 * Passing a `schedule` switches the dialog to editing it; passing nothing
 * creates a new one. The database picker is the same component the one-off
 * backup dialog uses, so a schedule cannot be saved with a selection the manual
 * path would refuse.
 */
const ScheduleModal = ({ open, schedule, onClose, onSaved }) => {
  const [form, setForm] = useState(BLANK);
  const [selected, setSelected] = useState([]);
  const [timezones, setTimezones] = useState([BLANK.timezone]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const catalog = useDatabaseCatalog(open);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (schedule) {
      setForm({
        title: schedule.title || '',
        description: schedule.description || '',
        frequency: schedule.frequency || 'daily',
        time_of_day: schedule.time_of_day || '02:00',
        day_of_week: schedule.day_of_week ?? 0,
        day_of_month: schedule.day_of_month ?? 1,
        timezone: schedule.timezone || 'Asia/Kolkata',
        keep_last: schedule.keep_last ?? 7,
        enabled: schedule.enabled !== false,
      });
      setSelected(schedule.db_names || []);
    } else {
      setForm(BLANK);
      setSelected([]);
    }

    axios.get(`${API_URL}/api/backups/schedules/options`, auth())
      .then((res) => {
        const list = res.data.timezones || [];
        setTimezones(list);
        // Only for a new schedule — an existing one keeps whatever zone it was
        // saved with, even if that zone is no longer in the offered list.
        if (!schedule && res.data.default_timezone) {
          setForm((f) => ({ ...f, timezone: res.data.default_timezone }));
        }
      })
      .catch(() => { /* the defaults in BLANK are serviceable */ });
  }, [open, schedule]);

  const overLimit = isOverLimit(catalog, selected);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.title.trim()) { setError('Give this schedule a title.'); return; }
    if (!selected.length) { setError('Choose at least one database to back up.'); return; }
    if (overLimit) { setError('That selection is over the size limit. Split it across two schedules.'); return; }

    setSaving(true);
    try {
      const body = { ...form, title: form.title.trim(), description: form.description.trim(), db_names: selected };
      const res = schedule
        ? await axios.put(`${API_URL}/api/backups/schedules/${schedule.id}`, body, auth())
        : await axios.post(`${API_URL}/api/backups/schedules`, body, auth());
      onSaved?.(res.data.schedule);
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to save the schedule');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const fieldCls = 'w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white disabled:bg-gray-50 disabled:text-gray-400';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-start justify-between flex-shrink-0">
          <div>
            <h2 className="text-lg font-bold text-gray-800">{schedule ? 'Edit schedule' : 'New schedule'}</h2>
            <p className="text-xs text-gray-500 mt-0.5">Back these databases up automatically, on a clock.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={submit} className="px-6 py-5 space-y-4 overflow-y-auto">
          {error && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
          {catalog.notice && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-100 text-amber-700 text-xs font-semibold">
              <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" /> {catalog.notice}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Title</label>
            <input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Nightly backup" autoFocus className={fieldCls} />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Description</label>
            <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Optional" rows={2} className={`${fieldCls} resize-none`} />
          </div>

          <DatabasePicker catalog={catalog} selected={selected} onChange={setSelected} />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Repeats</label>
              <select value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value }))}
                className={fieldCls}>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">At</label>
              <input type="time" value={form.time_of_day}
                onChange={(e) => setForm((f) => ({ ...f, time_of_day: e.target.value }))} className={fieldCls} />
            </div>
          </div>

          {form.frequency === 'weekly' && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">On</label>
              <select value={form.day_of_week} onChange={(e) => setForm((f) => ({ ...f, day_of_week: Number(e.target.value) }))}
                className={fieldCls}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </div>
          )}

          {form.frequency === 'monthly' && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Day of month</label>
              <select value={form.day_of_month} onChange={(e) => setForm((f) => ({ ...f, day_of_month: Number(e.target.value) }))}
                className={fieldCls}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              <p className="text-[10px] text-gray-400">
                Capped at the 28th so the backup also happens in February.
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Timezone</label>
              <select value={form.timezone} onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
                className={fieldCls}>
                {[...new Set([form.timezone, ...timezones])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Keep last</label>
              <input type="number" min="0" max="365" value={form.keep_last}
                onChange={(e) => setForm((f) => ({ ...f, keep_last: e.target.value }))} className={fieldCls} />
              <p className="text-[10px] text-gray-400">
                {Number(form.keep_last) > 0
                  ? `Older runs are deleted automatically. 0 keeps everything.`
                  : 'Keeping everything — these will accumulate on disk.'}
              </p>
            </div>
          </div>

          <label className="flex items-center gap-2.5 px-3 py-2 rounded-lg border border-gray-200 cursor-pointer">
            <input type="checkbox" checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              className="accent-[#E05F27] h-3.5 w-3.5" />
            <span className="text-sm text-gray-700 font-medium">Enabled</span>
            <span className="text-[10px] text-gray-400 ml-auto">
              {form.enabled ? 'Runs on the schedule above' : 'Paused — will not run'}
            </span>
          </label>

          <button type="submit" disabled={saving || catalog.loading || overLimit}
            className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {saving
              ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</>
              : <>{schedule ? <CheckCircle2 className="w-4 h-4" /> : <CalendarClock className="w-4 h-4" />} {schedule ? 'Save changes' : 'Create schedule'}</>}
          </button>
        </form>
      </div>
    </div>
  );
};

export default ScheduleModal;
