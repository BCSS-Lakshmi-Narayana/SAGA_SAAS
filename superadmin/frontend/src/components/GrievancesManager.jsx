import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, AlertTriangle, CheckCircle2, Loader2, Trash2, Pencil,
  AtSign, Twitter, Facebook, MessageCircle, BarChart3, Info, BadgeCheck
} from 'lucide-react';
import GrievanceSourceModal from './GrievanceSourceModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const PLATFORM_META = {
  x: { label: 'X', icon: Twitter },
  facebook: { label: 'Facebook', icon: Facebook },
  whatsapp: { label: 'WhatsApp', icon: MessageCircle }
};

const num = (v) => (typeof v === 'number' ? v.toLocaleString('en-IN') : (v || 0));

/* ── small presentational helpers ─────────────────────────── */
const MetricCard = ({ label, value, tone = 'gray' }) => {
  const tones = {
    gray: 'border-gray-200 bg-white text-gray-800',
    blue: 'border-sky-200 bg-sky-50/60 text-sky-700',
    amber: 'border-amber-200 bg-amber-50/60 text-amber-700',
    red: 'border-red-200 bg-red-50/60 text-red-700',
    green: 'border-emerald-200 bg-emerald-50/60 text-emerald-700',
    purple: 'border-purple-200 bg-purple-50/60 text-purple-700'
  };
  return (
    <div className={`p-4 rounded-xl border ${tones[tone] || tones.gray}`}>
      <p className="text-[11px] font-bold uppercase tracking-wider opacity-70">{label}</p>
      <p className="text-2xl font-bold mt-1">{num(value)}</p>
    </div>
  );
};

const BarRow = ({ label, count, total, color }) => {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-gray-700 truncate pr-2">{label}</span>
        <span className="text-gray-500 flex-shrink-0">{num(count)} · {pct}%</span>
      </div>
      <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};

const Section = ({ title, icon: Icon, children, right }) => (
  <div className="rounded-xl border border-gray-200 bg-white p-5">
    <div className="flex items-center justify-between mb-4">
      <h4 className="text-sm font-bold text-gray-800 flex items-center gap-2">
        {Icon && <Icon className="h-4 w-4 text-[#033A66]" />} {title}
      </h4>
      {right}
    </div>
    {children}
  </div>
);

const GrievancesManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );
  const isPolitical = type === 'political';
  const tenantState = type === 'police' ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = type === 'police' ? (tenant?.police_config?.districts || []) : [];

  const [analytics, setAnalytics] = useState(null);
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const [analyticsRes, sourcesRes] = await Promise.all([
        axios.get(`${apiBase}/grievance-analytics`, { headers: authHeaders }),
        axios.get(`${apiBase}/grievance-sources`, { headers: authHeaders })
      ]);
      setAnalytics(analyticsRes.data || null);
      const list = sourcesRes.data?.sources ?? sourcesRes.data ?? [];
      setSources(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load grievance data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  const openCreate = () => { setEditing(null); setModalOpen(true); };
  const openEdit = (s) => { setEditing(s); setModalOpen(true); };

  const handleDelete = async (s) => {
    if (!window.confirm(`Remove handle "${s.handle}"? Existing grievances are retained.`)) return;
    setBusyId(s.id);
    try {
      await axios.delete(`${apiBase}/grievance-sources/${s.id}`, { headers: authHeaders });
      setSources((prev) => prev.filter((x) => x.id !== s.id));
      showToast('Handle removed');
    } catch (err) {
      showToast(err.response?.data?.message || 'Delete failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const onSaved = () => { showToast(editing ? 'Handle updated' : 'Handle added'); fetchAll(true); };

  const stats = analytics?.stats || {};
  const byPlatform = analytics?.dashboard?.byPlatform || {};
  const sentiment = analytics?.sentiment?.distribution || null;
  const categories = analytics?.categories?.categories || [];
  const topics = analytics?.categories?.topics || [];

  const totalGrievances = stats.total ?? analytics?.dashboard?.totals?.total ?? 0;

  const platformRows = useMemo(() => {
    return Object.entries(byPlatform)
      .filter(([k]) => k !== 'all')
      .map(([k, v]) => ({ key: k, ...v }))
      .filter((r) => (r.total || 0) > 0 || PLATFORM_META[r.key]);
  }, [byPlatform]);

  const sentimentTotal = sentiment ? (sentiment.positive || 0) + (sentiment.neutral || 0) + (sentiment.negative || 0) : 0;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 gap-3 text-gray-500">
        <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading grievance configuration…</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {toast && (
        <div className={`fixed top-6 right-6 z-[60] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          {toast.msg}
        </div>
      )}

      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-lg font-bold text-gray-800">Grievances</h3>
          <p className="text-xs text-gray-500">
            {isPolitical
              ? 'Grievance analytics (sentiment, platform, categories, topics) and the monitored mention handles.'
              : 'Grievance analytics (workflow status, platform-wise) and the monitored mention handles.'}
          </p>
        </div>
        <button onClick={() => fetchAll(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      )}

      {/* ── Metric cards (type-aware) ── */}
      {isPolitical ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <MetricCard label="Total Grievances" value={totalGrievances} tone="blue" />
            <MetricCard label="Positive" value={sentiment?.positive} tone="green" />
            <MetricCard label="Moderate" value={sentiment?.neutral} tone="amber" />
            <MetricCard label="Negative" value={sentiment?.negative} tone="red" />
          </div>
          {sentimentTotal > 0 && (
            <Section title="Sentiment Distribution" icon={BarChart3}>
              <div className="space-y-3">
                <BarRow label="Positive" count={sentiment.positive || 0} total={sentimentTotal} color="bg-emerald-500" />
                <BarRow label="Moderate (Neutral)" count={sentiment.neutral || 0} total={sentimentTotal} color="bg-amber-500" />
                <BarRow label="Negative" count={sentiment.negative || 0} total={sentimentTotal} color="bg-red-500" />
              </div>
            </Section>
          )}
        </>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <MetricCard label="Total" value={totalGrievances} tone="blue" />
          <MetricCard label="Pending" value={stats.pending} tone="amber" />
          <MetricCard label="Escalated" value={stats.escalated} tone="red" />
          <MetricCard label="Closed" value={stats.closed} tone="green" />
          <MetricCard label="Converted to FIR" value={stats.converted_to_fir} tone="purple" />
        </div>
      )}

      {/* ── Platform-wise (both) ── */}
      {platformRows.length > 0 && (
        <Section title="Platform-wise" icon={BarChart3}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {platformRows.map((r) => {
              const meta = PLATFORM_META[r.key] || { label: r.key, icon: AtSign };
              const Icon = meta.icon;
              return (
                <div key={r.key} className="p-3 rounded-xl border border-gray-200 bg-gray-50/50">
                  <div className="flex items-center gap-2 mb-2">
                    <Icon className="h-4 w-4 text-gray-500" />
                    <span className="text-sm font-bold text-gray-700">{meta.label}</span>
                    <span className="ml-auto text-sm font-bold text-gray-800">{num(r.total)}</span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-gray-500">
                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" /> {num(r.pending)} pending</span>
                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> {num(r.resolved)} resolved</span>
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {/* ── Category-wise + Topics (political only) ── */}
      {isPolitical && (categories.length > 0 || topics.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Section title="Category-wise" icon={BarChart3}>
            {categories.length === 0 ? (
              <p className="text-xs text-gray-400">No analyzed categories yet.</p>
            ) : (
              <div className="space-y-3">
                {categories.slice(0, 8).map((c) => (
                  <BarRow key={c.name} label={c.name} count={c.count} total={categories[0]?.count || 1} color="bg-[#2E6893]" />
                ))}
              </div>
            )}
          </Section>
          <Section title="Top Topics" icon={BarChart3}>
            {topics.length === 0 ? (
              <p className="text-xs text-gray-400">No topics detected yet.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {topics.slice(0, 20).map((t) => (
                  <span key={t.name} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-100 text-xs text-gray-700">
                    {t.name}
                    <span className="px-1.5 py-0.5 rounded-full bg-white text-[10px] font-bold text-gray-500">{num(t.count)}</span>
                  </span>
                ))}
              </div>
            )}
          </Section>
        </div>
      )}

      {/* ── Keyword hint (political) ── */}
      {isPolitical && (
        <div className="flex items-start gap-2.5 p-3 rounded-xl bg-sky-50/60 border border-sky-100 text-xs text-sky-800">
          <Info className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <p>Keywords used for grievance keyword-search are managed under the <span className="font-bold">Keywords</span> config tab — they share the same keyword collection.</p>
        </div>
      )}

      {/* ── Manage Handles (config — both) ── */}
      <Section
        title={`Mention Handles (${sources.length})`}
        icon={AtSign}
        right={
          <button onClick={openCreate} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Add Handle
          </button>
        }
      >
        {sources.length === 0 ? (
          <div className="py-10 text-center border border-dashed border-gray-200 rounded-xl">
            <p className="text-sm text-gray-500 font-medium">No mention handles configured.</p>
            <button onClick={openCreate} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
              <Plus className="h-3.5 w-3.5" /> Add a handle
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {sources.map((s) => {
              const meta = PLATFORM_META[s.platform] || { label: s.platform, icon: AtSign };
              const Icon = meta.icon;
              const busy = busyId === s.id;
              return (
                <div key={s.id} className="flex items-center gap-3 p-3 rounded-xl border border-gray-200 hover:border-gray-300 transition">
                  {s.profile_image_url ? (
                    <img src={s.profile_image_url} alt="" className="h-9 w-9 rounded-full object-cover flex-shrink-0" />
                  ) : (
                    <div className="h-9 w-9 rounded-full bg-gray-100 flex items-center justify-center flex-shrink-0">
                      <Icon className="h-4 w-4 text-gray-400" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-bold text-gray-800 truncate">{s.display_name || s.handle}</span>
                      {s.is_verified && <BadgeCheck className="h-3.5 w-3.5 text-sky-500 flex-shrink-0" />}
                      {!s.is_active && <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-gray-100 text-gray-500">Paused</span>}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-gray-500 flex-wrap">
                      <span className="inline-flex items-center gap-1"><Icon className="h-3 w-3" /> {s.handle}</span>
                      {s.department && <span>· {s.department}</span>}
                      {s.designation && <span>· {s.designation}</span>}
                      {typeof s.total_grievances === 'number' && <span>· {num(s.total_grievances)} grievances</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => openEdit(s)} disabled={busy} title="Edit"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-[#033A66] hover:bg-gray-100 transition disabled:opacity-40">
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button onClick={() => handleDelete(s)} disabled={busy} title="Remove"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-red-600 hover:bg-gray-100 transition disabled:opacity-40">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <GrievanceSourceModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); setEditing(null); }}
        onSuccess={onSaved}
        apiBase={apiBase}
        authHeaders={authHeaders}
        source={editing}
        tenantState={tenantState}
        tenantDistricts={tenantDistricts}
        isPolice={type === 'police'}
      />
    </div>
  );
};

export default GrievancesManager;
