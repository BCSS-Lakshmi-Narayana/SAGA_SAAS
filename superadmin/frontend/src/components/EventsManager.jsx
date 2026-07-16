import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, X, AlertTriangle, CheckCircle2, Loader2, Search,
  Play, Pause, Trash2, Pencil, Zap, MapPin, CalendarDays, Archive, Globe
} from 'lucide-react';
import AddEventModal from './AddEventModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'archived', label: 'Archived' }
];

const STATUS_STYLE = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  paused: 'bg-amber-50 text-amber-700 border-amber-200',
  archived: 'bg-gray-100 text-gray-500 border-gray-200',
  planned: 'bg-sky-50 text-sky-700 border-sky-200'
};

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null);

const EventsManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const tenantState = type === 'police' ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = type === 'police' ? (tenant?.police_config?.districts || []) : [];

  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchEvents = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await axios.get(`${apiBase}/events`, { headers: authHeaders, params: { status: 'all' } });
      const list = res.data?.events ?? res.data ?? [];
      setEvents(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load events');
      setEvents([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchEvents(); }, [fetchEvents]);

  const openCreate = () => { setEditing(null); setModalOpen(true); };
  const openEdit = (evt) => { setEditing(evt); setModalOpen(true); };

  const handleDelete = async (evt) => {
    if (!window.confirm(`Delete event "${evt.name}" permanently?`)) return;
    setBusyId(evt.id);
    try {
      await axios.delete(`${apiBase}/events/${evt.id}`, { headers: authHeaders });
      setEvents((prev) => prev.filter((e) => e.id !== evt.id));
      showToast('Event deleted');
    } catch (err) {
      showToast(err.response?.data?.message || 'Delete failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const runAction = async (evt, action, successMsg) => {
    setBusyId(evt.id);
    try {
      const res = await axios.post(`${apiBase}/events/${evt.id}/${action}`, {}, { headers: authHeaders });
      // pause/resume/archive return the updated event; scan returns a result summary.
      if (action === 'scan') {
        const n = res.data?.saved ?? res.data?.ingested ?? res.data?.scanned;
        showToast(n != null ? `Fetch complete — ${n} new items` : 'Fetch complete');
        await fetchEvents(true);
      } else {
        const updated = res.data;
        setEvents((prev) => prev.map((e) => (e.id === evt.id ? { ...e, ...updated } : e)));
        showToast(successMsg);
      }
    } catch (err) {
      showToast(err.response?.data?.message || `${action} failed`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const onSaved = () => { showToast(editing ? 'Event updated' : 'Event created'); fetchEvents(true); };

  const counts = useMemo(() => ({
    total: events.length,
    active: events.filter((e) => e.status === 'active').length,
    paused: events.filter((e) => e.status === 'paused' || !e.status).length,
    archived: events.filter((e) => e.status === 'archived').length
  }), [events]);

  const visible = useMemo(() => {
    let result = events;
    if (status === 'active') result = result.filter((e) => e.status === 'active');
    else if (status === 'paused') result = result.filter((e) => e.status === 'paused' || !e.status);
    else if (status === 'archived') result = result.filter((e) => e.status === 'archived');
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((e) =>
        e.name?.toLowerCase().includes(q) ||
        (e.location || '').toLowerCase().includes(q) ||
        (e.keywords || []).some((k) => k.keyword?.toLowerCase().includes(q))
      );
    }
    return result;
  }, [events, status, search]);

  return (
    <div className="space-y-5">
      {toast && (
        <div className={`fixed top-6 right-6 z-[60] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-lg font-bold text-gray-800">Events</h3>
          <p className="text-xs text-gray-500">Event-based monitoring with a date range and multilingual keywords. New events start paused.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchEvents(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={openCreate} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> New Event
          </button>
        </div>
      </div>

      {/* Metric cards */}
      <div className="grid grid-cols-3 gap-3">
        <div className="p-4 rounded-xl border border-gray-200 bg-white">
          <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Total</p>
          <p className="text-2xl font-bold text-gray-800 mt-1">{counts.total}</p>
        </div>
        <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/50">
          <p className="text-[11px] font-bold text-emerald-600 uppercase tracking-wider">Active</p>
          <p className="text-2xl font-bold text-emerald-700 mt-1">{counts.active}</p>
        </div>
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/50">
          <p className="text-[11px] font-bold text-amber-600 uppercase tracking-wider">Paused</p>
          <p className="text-2xl font-bold text-amber-700 mt-1">{counts.paused}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="inline-flex items-center gap-1 bg-gray-100 rounded-xl p-1">
          {STATUS_TABS.map((t) => {
            const active = status === t.value;
            return (
              <button key={t.value} onClick={() => setStatus(t.value)}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold transition
                  ${active ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                {t.label}
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${active ? 'bg-gray-100 text-gray-600' : 'bg-gray-200/60 text-gray-500'}`}>
                  {t.value === 'all' ? counts.total : counts[t.value] || 0}
                </span>
              </button>
            );
          })}
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search events…"
            className="pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl outline-none focus:border-[#2E6893] w-56" />
        </div>
      </div>

      {/* Event list */}
      {loading ? (
        <div className="flex items-center justify-center py-16 gap-3 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading events…</span>
        </div>
      ) : error ? (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-gray-200 rounded-xl">
          <p className="text-sm text-gray-500 font-medium">No events found.</p>
          <button onClick={openCreate} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
            <Plus className="h-3.5 w-3.5" /> Create an event
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {visible.map((evt) => {
            const st = evt.status || 'paused';
            const busy = busyId === evt.id;
            const range = evt.start_date || evt.end_date
              ? `${fmtDate(evt.start_date) || '—'} → ${fmtDate(evt.end_date) || '—'}`
              : 'Open-ended';
            const kwCount = (evt.keywords || []).length;
            return (
              <div key={evt.id} className="p-4 rounded-xl border border-gray-200 bg-white hover:border-gray-300 transition">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-gray-800 truncate">{evt.name}</h4>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_STYLE[st] || STATUS_STYLE.paused}`}>
                        {st.charAt(0).toUpperCase() + st.slice(1)}
                      </span>
                      {evt.origin === 'master_calendar' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold border bg-purple-50 text-purple-700 border-purple-200">Recurring</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1.5 text-[11px] text-gray-500 flex-wrap">
                      <span className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3" /> {range}</span>
                      {evt.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" /> {evt.location}</span>}
                      <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" /> {kwCount} keyword{kwCount === 1 ? '' : 's'}</span>
                    </div>
                    {kwCount > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {(evt.keywords || []).slice(0, 8).map((k, i) => (
                          <span key={i} className="px-2 py-0.5 rounded bg-gray-100 text-[11px] text-gray-600">
                            <span className="text-[9px] font-bold text-gray-400 mr-1">{(k.language || 'all').toUpperCase()}</span>{k.keyword}
                          </span>
                        ))}
                        {kwCount > 8 && <span className="px-2 py-0.5 text-[11px] text-gray-400">+{kwCount - 8} more</span>}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => runAction(evt, 'scan')} disabled={busy} title="Fetch Now"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-[#033A66] hover:bg-gray-100 transition disabled:opacity-40">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                    </button>
                    {st === 'active' ? (
                      <button onClick={() => runAction(evt, 'pause', 'Monitoring paused')} disabled={busy} title="Pause"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-amber-600 hover:bg-gray-100 transition disabled:opacity-40">
                        <Pause className="h-4 w-4" />
                      </button>
                    ) : st !== 'archived' ? (
                      <button onClick={() => runAction(evt, 'resume', 'Monitoring resumed')} disabled={busy} title="Resume"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-emerald-600 hover:bg-gray-100 transition disabled:opacity-40">
                        <Play className="h-4 w-4" />
                      </button>
                    ) : null}
                    {st !== 'archived' && (
                      <button onClick={() => runAction(evt, 'archive', 'Event archived')} disabled={busy} title="Archive"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition disabled:opacity-40">
                        <Archive className="h-4 w-4" />
                      </button>
                    )}
                    <button onClick={() => openEdit(evt)} disabled={busy} title="Edit"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-[#033A66] hover:bg-gray-100 transition disabled:opacity-40">
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button onClick={() => handleDelete(evt)} disabled={busy} title="Delete"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-red-600 hover:bg-gray-100 transition disabled:opacity-40">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <AddEventModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); setEditing(null); }}
        onSuccess={onSaved}
        apiBase={apiBase}
        authHeaders={authHeaders}
        event={editing}
        tenantState={tenantState}
        tenantDistricts={tenantDistricts}
        isPolice={type === 'police'}
      />
    </div>
  );
};

export default EventsManager;
