import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Plus, X, Download, Trash2, Database, Loader2, AlertTriangle,
  RefreshCw, HardDrive, CheckCircle2, ShieldAlert, CalendarClock, Play,
  Pause, Pencil, Clock, UploadCloud,
} from 'lucide-react';
import { useRegisterRefresh } from '../components/PageRefresh';
import Pagination, { paginate } from '../components/Pagination';
import ConfirmDialog from '../components/ConfirmDialog';
import DatabasePicker, { useDatabaseCatalog, isOverLimit, formatBytes } from '../components/DatabasePicker';
import ScheduleModal from '../components/ScheduleModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const ORANGE = '#E05F27';
const DEEP_BLUE = '#033A66';
const PER_PAGE = 10;

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const formatWhen = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

const StatusPill = ({ status }) => {
  const map = {
    completed: { label: 'Ready', cls: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
    running: { label: 'Running', cls: 'bg-amber-50 text-amber-700 border-amber-100' },
    failed: { label: 'Failed', cls: 'bg-red-50 text-red-600 border-red-100' },
  };
  const { label, cls } = map[status] || map.failed;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[10px] font-bold uppercase px-2.5 py-1 rounded-full border ${cls}`}>
      {status === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
      {label}
    </span>
  );
};

/**
 * Create Backup — a one-off snapshot, taken now.
 *
 * The database list and its size ceiling come from the shared catalog hook, the
 * same one the schedule form uses, so the two dialogs cannot drift apart on what
 * may be selected or how much of it.
 */
const CreateBackupModal = ({ open, onClose, onCreated }) => {
  const [form, setForm] = useState({ title: '', description: '' });
  const [selected, setSelected] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const catalog = useDatabaseCatalog(open);

  useEffect(() => {
    if (!open) return;
    setForm({ title: '', description: '' });
    setSelected([]);
    setError('');
  }, [open]);

  // Pre-select when there is only one thing to pick — the list would otherwise
  // be a required field with a single possible answer.
  useEffect(() => {
    if (open && catalog.databases.length === 1) setSelected([catalog.databases[0].name]);
  }, [open, catalog.databases]);

  const overLimit = isOverLimit(catalog, selected);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.title.trim()) { setError('Give this backup a title.'); return; }
    if (!selected.length) { setError('Choose at least one database to back up.'); return; }
    if (overLimit) {
      setError(`That selection is ${formatBytes(catalog.sizeOf(selected))}, over the ${formatBytes(catalog.maxTotal)} limit. Back these up in smaller batches.`);
      return;
    }

    setSaving(true);
    try {
      const res = await axios.post(`${API_URL}/api/backups`, {
        title: form.title.trim(),
        description: form.description.trim(),
        db_names: selected,
      }, auth());
      onCreated?.(res.data.backup);
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to start the backup');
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
            <h2 className="text-lg font-bold text-gray-800">Create Backup</h2>
            <p className="text-xs text-gray-500 mt-0.5">Snapshot a database to a downloadable zip archive.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={submit} className="px-6 py-5 space-y-4 overflow-y-auto">
          {(error || catalog.error) && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error || catalog.error}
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
              placeholder="Title" autoFocus className={fieldCls} />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Description</label>
            <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Description" rows={3} className={`${fieldCls} resize-none`} />
          </div>

          <DatabasePicker catalog={catalog} selected={selected} onChange={setSelected} />

          <button type="submit" disabled={saving || catalog.loading || overLimit}
            className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting…</> : <><CheckCircle2 className="w-4 h-4" /> Submit</>}
          </button>
        </form>
      </div>
    </div>
  );
};

// "daily at 02:00 · Asia/Kolkata" — the schedule read back in words, since the
// stored parts on their own don't say much at a glance.
const describeSchedule = (s) => {
  const when = s.frequency === 'weekly'
    ? `Every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][s.day_of_week] || 'Sunday'}`
    : s.frequency === 'monthly'
      ? `Day ${s.day_of_month} of each month`
      : 'Every day';
  return `${when} at ${s.time_of_day}`;
};

const SCHEDULE_STATUS = {
  completed: { label: 'Last run OK', cls: 'text-emerald-600' },
  failed: { label: 'Last run failed', cls: 'text-red-600' },
  skipped: { label: 'Last run skipped', cls: 'text-amber-600' },
};

/**
 * The Schedules tab: recurring backups, their next due time and how the last one
 * went. Kept in this file rather than a page of its own because it is the same
 * feature as the listing beside it — one nav item, two views.
 */
const SchedulesPanel = ({ onError }) => {
  const [schedules, setSchedules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null); // null | { schedule?: {} }
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API_URL}/api/backups/schedules`, auth());
      setSchedules(res.data.schedules || []);
    } catch (err) {
      onError(err.response?.data?.message || 'Could not load schedules');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  const toggleEnabled = async (schedule) => {
    setBusyId(schedule.id);
    try {
      await axios.put(`${API_URL}/api/backups/schedules/${schedule.id}`, { enabled: !schedule.enabled }, auth());
      load();
    } catch (err) {
      onError(err.response?.data?.message || 'Could not update the schedule');
    } finally {
      setBusyId(null);
    }
  };

  const runNow = async (schedule) => {
    setBusyId(schedule.id);
    try {
      await axios.post(`${API_URL}/api/backups/schedules/${schedule.id}/run`, {}, auth());
      // The dump runs in the background; give it a moment before reading back
      // the run count so the row doesn't look unchanged.
      setTimeout(load, 2000);
    } catch (err) {
      onError(err.response?.data?.message || 'Could not start the run');
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await axios.delete(`${API_URL}/api/backups/schedules/${pendingDelete.id}`, auth());
      setPendingDelete(null);
      load();
    } catch (err) {
      onError(err.response?.data?.message || 'Delete failed');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const iconBtn = 'h-8 w-8 grid place-items-center rounded-lg border border-gray-200 text-gray-500 transition disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-gray-500 font-semibold">
          Backups that run on their own. Times are in each schedule's own timezone.
        </p>
        <button onClick={() => setModal({})}
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white transition hover:opacity-90"
          style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> New Schedule
        </button>
      </div>

      <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-gray-400 text-xs font-semibold">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading schedules…
          </div>
        ) : schedules.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <CalendarClock className="h-8 w-8 mx-auto text-gray-300" />
            <p className="text-sm font-bold text-gray-700">No schedules yet</p>
            <p className="text-xs text-gray-400">Create one to back databases up automatically.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
                <tr>
                  <th className="text-left px-4 py-2 font-bold">Schedule</th>
                  <th className="text-left px-4 py-2 font-bold">Databases</th>
                  <th className="text-left px-4 py-2 font-bold">Runs</th>
                  <th className="text-left px-4 py-2 font-bold">Next run</th>
                  <th className="text-left px-4 py-2 font-bold">Last run</th>
                  <th className="text-right px-4 py-2 font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => (
                  <tr key={s.id} className="border-t border-gray-50 align-top">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-gray-800 flex items-center gap-2">
                        {s.title}
                        {!s.enabled && (
                          <span className="text-[9px] font-bold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 border border-gray-200">
                            Paused
                          </span>
                        )}
                      </p>
                      {s.description && <p className="text-xs text-gray-400 mt-0.5 max-w-xs">{s.description}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1 max-w-xs">
                        {(s.db_names || []).map((name) => (
                          <span key={name}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-full px-2 py-0.5">
                            <Database className="h-3 w-3 text-gray-300" /> {name}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="text-xs text-gray-600">{describeSchedule(s)}</p>
                      <p className="text-[11px] text-gray-400">{s.timezone}</p>
                      <p className="text-[11px] text-gray-400">
                        {s.keep_last > 0 ? `Keeps last ${s.keep_last}` : 'Keeps everything'}
                      </p>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {s.enabled && s.next_run_at ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-gray-600">
                          <Clock className="h-3.5 w-3.5 text-gray-300" /> {formatWhen(s.next_run_at)}
                        </span>
                      ) : (
                        <span className="text-xs text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {s.last_run_at ? (
                        <>
                          <p className="text-xs text-gray-600">{formatWhen(s.last_run_at)}</p>
                          <p className={`text-[11px] font-semibold ${SCHEDULE_STATUS[s.last_status]?.cls || 'text-gray-400'}`}>
                            {SCHEDULE_STATUS[s.last_status]?.label || s.last_status}
                            {s.run_count ? ` · ${s.run_count} run${s.run_count === 1 ? '' : 's'}` : ''}
                          </p>
                          {s.last_error && <p className="text-[11px] text-red-500 max-w-xs">{s.last_error}</p>}
                        </>
                      ) : (
                        <span className="text-xs text-gray-400">Never run</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-2">
                        <button onClick={() => runNow(s)} disabled={busyId === s.id}
                          title="Run this backup now, without changing the schedule"
                          className={`${iconBtn} hover:bg-gray-50 hover:text-gray-700`}>
                          {busyId === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        </button>
                        <button onClick={() => toggleEnabled(s)} disabled={busyId === s.id}
                          title={s.enabled ? 'Pause this schedule' : 'Resume this schedule'}
                          className={`${iconBtn} hover:bg-gray-50 hover:text-gray-700`}>
                          {s.enabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        </button>
                        <button onClick={() => setModal({ schedule: s })} title="Edit schedule"
                          className={`${iconBtn} hover:bg-gray-50 hover:text-gray-700`}>
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button onClick={() => setPendingDelete(s)} title="Delete schedule"
                          className={`${iconBtn} hover:bg-red-50 hover:text-red-600 hover:border-red-100`}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ScheduleModal open={!!modal} schedule={modal?.schedule} onClose={() => setModal(null)} onSaved={load} />

      <ConfirmDialog
        open={!!pendingDelete}
        tone="danger"
        icon={Trash2}
        title="Delete this schedule?"
        description={pendingDelete && (
          <>No further automatic backups will be taken for{' '}
          <span className="font-bold">{(pendingDelete.db_names || []).join(', ')}</span>.
          Backups it has already made are kept.</>
        )}
        confirmLabel="Delete"
        busy={deleting}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
};

/**
 * Where backup archives go — a summary, not a second form.
 *
 * Storage is configured once for the whole platform, so editing it lives on the
 * Storage page. Duplicating the form here would mean two screens writing one
 * record, and whichever was saved last would silently win.
 */
const BackupDestination = ({ onError }) => {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    axios.get(`${API_URL}/api/storage`, auth())
      .then((res) => setSettings(res.data.settings))
      .catch((err) => onError?.(err.response?.data?.message || 'Could not load storage settings'))
      .finally(() => setLoading(false));
  }, [onError]);

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 p-10 flex items-center justify-center gap-2 text-gray-400 text-xs font-semibold">
        <RefreshCw className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const backups = settings?.modules?.find((m) => m.key === 'backups');
  const bucket = settings?.bucket;
  // Three states, not two. A bucket being configured and archives actually going
  // to it are different things, and telling someone to "set up a bucket" when
  // they already have one sends them to a screen where everything looks correct.
  const hasBucket = settings?.provider === 's3' && !!bucket;
  const toBucket = hasBucket && backups?.enabled;

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5 max-w-2xl space-y-4">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-xl bg-gray-50 grid place-items-center flex-shrink-0">
          {toBucket ? <UploadCloud className="h-5 w-5 text-gray-500" /> : <HardDrive className="h-5 w-5 text-gray-500" />}
        </div>
        <div>
          <p className="text-sm font-bold text-gray-800">
            {toBucket && 'Archives are uploaded to Amazon S3'}
            {!toBucket && hasBucket && 'Archives are still kept on this server'}
            {!hasBucket && 'Archives are kept on this server'}
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            {toBucket && (
              <>Bucket <span className="font-semibold text-gray-700">{bucket}</span>, under{' '}
                <span className="font-mono text-[11px]">{backups.prefix}/</span>
                {backups.delete_local_after_upload ? ' — the local copy is removed once uploaded.' : ' — a local copy is kept as well.'}</>
            )}
            {!toBucket && hasBucket && (
              <><span className="font-semibold text-gray-700">{bucket}</span> is configured, but
                &ldquo;Database backups&rdquo; is switched off, so nothing is being sent to it.</>
            )}
            {!hasBucket && 'Set up a bucket to keep backups off the machine they protect.'}
          </p>
        </div>
      </div>

      {!toBucket && (
        <p className="flex items-start gap-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
          <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
          A backup on the same disk as the application dies with it. This protects against deleting a record,
          not against losing the instance.
        </p>
      )}

      <a href="/storage"
        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white transition hover:opacity-90"
        style={{ background: ORANGE }}>
        <UploadCloud className="h-4 w-4" />
        {toBucket && 'Change storage settings'}
        {!toBucket && hasBucket && 'Switch backups over'}
        {!hasBucket && 'Set up S3 storage'}
      </a>
      <p className="text-[11px] text-gray-400">
        Storage is shared by every module that stores files, so it is configured once on the Storage page.
      </p>
    </div>
  );
};

const Backups = () => {
  const [tab, setTab] = useState('backups');
  const [backups, setBackups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [downloading, setDownloading] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Read by the poll timer, which must not re-subscribe every time the list
  // changes — a state dependency there would tear down and rebuild the interval
  // on each tick it caused.
  const hasRunningRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API_URL}/api/backups`, auth());
      const list = res.data.backups || [];
      setBackups(list);
      hasRunningRef.current = list.some((b) => b.status === 'running');
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load backups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useRegisterRefresh(() => load(), [load]);

  // A dump finishes on the server with nothing to push the news to the browser,
  // so poll — but only while something is actually running.
  useEffect(() => {
    const timer = setInterval(() => { if (hasRunningRef.current) load(); }, 3000);
    return () => clearInterval(timer);
  }, [load]);

  const download = async (backup) => {
    setDownloading(backup.id);
    try {
      // Fetched as a blob rather than pointed at with a link: the route is behind
      // the bearer token, which a plain navigation would not send.
      const res = await axios.get(`${API_URL}/api/backups/${backup.id}/download`, { ...auth(), responseType: 'blob' });

      // An archive held in S3 comes back as a short-lived signed link instead of
      // the file, so it downloads straight from the bucket rather than being
      // piped through the backend. Detected by content type, because the same
      // endpoint answers both ways depending on where the archive ended up.
      if (res.data.type?.includes('application/json')) {
        const { url: signed, message } = JSON.parse(await res.data.text());
        if (!signed) throw new Error(message || 'No download link was returned');
        const link = document.createElement('a');
        link.href = signed;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return;
      }

      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${backup.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'backup'}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      // An error response to a blob request arrives as a Blob, so the server's
      // message has to be read back out of it rather than off response.data.
      let message = 'Download failed';
      try { message = JSON.parse(await err.response?.data?.text?.() || '{}').message || message; } catch { /* keep default */ }
      setError(message);
      load();
    } finally {
      setDownloading(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await axios.delete(`${API_URL}/api/backups/${pendingDelete.id}`, auth());
      setPendingDelete(null);
      load();
    } catch (err) {
      setError(err.response?.data?.message || 'Delete failed');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const { pageCount, currentPage, from, to, slice: pageList } = paginate(backups, page, PER_PAGE);

  const iconBtn = 'h-8 w-8 grid place-items-center rounded-lg border border-gray-200 text-gray-500 transition disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <div className="p-6 lg:p-8 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white">
            <HardDrive className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-gray-800">Backup</h1>
            <p className="text-[10px] text-gray-800 font-bold uppercase tracking-widest">
              {loading ? 'Loading…' : `${backups.length} archive${backups.length === 1 ? '' : 's'}`}
            </p>
          </div>
        </div>
        {tab === 'backups' && (
          <button onClick={() => setModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white transition hover:opacity-90"
            style={{ background: ORANGE }}>
            <Plus className="h-4 w-4" /> Create Backup
          </button>
        )}
      </div>

      {/* Two views of one feature — the archives that exist, and the timetables
          that produce them — rather than two nav items for the same thing. */}
      <div className="flex items-center gap-1 border-b border-gray-100">
        {[
          { id: 'backups', label: 'Manual Backup', icon: HardDrive },
          { id: 'schedules', label: 'Schedules', icon: CalendarClock },
          { id: 'storage', label: 'Storage', icon: UploadCloud },
        ].map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold transition border-b-2 -mb-px ${
              tab === id
                ? 'border-[#E05F27] text-gray-800'
                : 'border-transparent text-gray-400 hover:text-gray-600'
            }`}>
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
          <span className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}</span>
          <button onClick={() => setError('')} className="text-red-400 hover:text-red-600"><X className="h-4 w-4" /></button>
        </div>
      )}

      {tab === 'schedules' && <SchedulesPanel onError={setError} />}
      {tab === 'storage' && <BackupDestination onError={setError} />}

      <div className={`bg-white rounded-xl border border-gray-100 overflow-hidden ${tab === 'backups' ? '' : 'hidden'}`}>
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-gray-400 text-xs font-semibold">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading backups…
          </div>
        ) : backups.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Database className="h-8 w-8 mx-auto text-gray-300" />
            <p className="text-sm font-bold text-gray-700">No backups yet</p>
            <p className="text-xs text-gray-400">Create one to snapshot a database to a downloadable zip.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
                <tr>
                  <th className="text-left px-4 py-2 font-bold">Title</th>
                  <th className="text-left px-4 py-2 font-bold">Database</th>
                  <th className="text-right px-4 py-2 font-bold">Size</th>
                  <th className="text-center px-4 py-2 font-bold">Status</th>
                  <th className="text-left px-4 py-2 font-bold">Created</th>
                  <th className="text-right px-4 py-2 font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {pageList.map((b) => (
                  <tr key={b.id} className="border-t border-gray-50 align-top">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-gray-800">{b.title}</p>
                      {b.description && <p className="text-xs text-gray-400 mt-0.5 max-w-xs">{b.description}</p>}
                      {b.status === 'failed' && b.error && (
                        <p className="text-[11px] text-red-500 mt-0.5 max-w-xs">{b.error}</p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1 max-w-xs">
                        {(b.db_names || []).map((name) => (
                          <span key={name}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-full px-2 py-0.5">
                            <Database className="h-3 w-3 text-gray-300" /> {name}
                          </span>
                        ))}
                      </div>
                      {b.status === 'completed' && (
                        <p className="text-[11px] text-gray-400 mt-1">
                          {b.collection_count} collection{b.collection_count === 1 ? '' : 's'} · {Number(b.document_count).toLocaleString()} document{b.document_count === 1 ? '' : 's'}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <span className="font-semibold text-gray-600">{formatBytes(b.file_size)}</span>
                      {b.status === 'completed' && (
                        <span className="flex items-center justify-end gap-1 text-[10px] text-gray-400 mt-0.5">
                          {b.storage === 's3'
                            ? <><UploadCloud className="h-3 w-3" /> {b.s3_bucket || 'S3'}</>
                            : <><HardDrive className="h-3 w-3" /> On server</>}
                        </span>
                      )}
                      {b.upload_error && (
                        <span className="flex items-center justify-end gap-1 text-[10px] text-amber-600 font-semibold mt-0.5"
                          title={b.upload_error}>
                          <AlertTriangle className="h-3 w-3" /> Not uploaded
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center"><StatusPill status={b.status} /></td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="text-xs text-gray-600">{formatWhen(b.created_at)}</p>
                      {b.created_by?.email && <p className="text-[11px] text-gray-400">{b.created_by.full_name || b.created_by.email}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-2">
                        <button onClick={() => download(b)} disabled={b.status !== 'completed' || downloading === b.id}
                          title={b.status === 'completed' ? 'Download archive' : 'Available once the backup finishes'}
                          className={`${iconBtn} hover:bg-gray-50 hover:text-gray-700`}>
                          {downloading === b.id
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <Download className="h-4 w-4" />}
                        </button>
                        <button onClick={() => setPendingDelete(b)} disabled={b.status === 'running'}
                          title={b.status === 'running' ? 'Still being written' : 'Delete backup'}
                          className={`${iconBtn} hover:bg-red-50 hover:text-red-600 hover:border-red-100`}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {tab === 'backups' && pageCount > 1 && (
        <Pagination page={currentPage} pageCount={pageCount} total={backups.length}
          from={from} to={to} onChange={setPage} unit="backup" />
      )}

      <CreateBackupModal open={modalOpen} onClose={() => setModalOpen(false)} onCreated={() => load()} />

      <ConfirmDialog
        open={!!pendingDelete}
        tone="danger"
        icon={Trash2}
        title="Delete this backup?"
        description={pendingDelete && (
          <>The archive for <span className="font-bold">{(pendingDelete.db_names || []).join(', ') || 'this backup'}</span> is
          removed from the server and cannot be recovered.{' '}
          {(pendingDelete.db_names || []).length === 1
            ? 'The database itself is not touched.'
            : 'The databases themselves are not touched.'}</>
        )}
        confirmLabel="Delete"
        busy={deleting}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
};

export default Backups;
