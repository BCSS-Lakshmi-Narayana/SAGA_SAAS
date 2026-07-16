import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, Search, Trash2, Pencil, Pause, Play, ExternalLink,
  Twitter, Instagram, Facebook, Youtube, Users, AlertTriangle, CheckCircle2, Loader2,
  ChevronLeft, ChevronRight
} from 'lucide-react';
import AddProfileModal from './AddProfileModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const PAGE_SIZE = 20;

const PLATFORMS = [
  { value: 'x', label: 'X (Twitter)', icon: Twitter },
  { value: 'instagram', label: 'Instagram', icon: Instagram },
  { value: 'facebook', label: 'Facebook', icon: Facebook },
  { value: 'youtube', label: 'YouTube', icon: Youtube }
];

const CATEGORY_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'political', label: 'Political' },
  { value: 'communal', label: 'Communal' },
  { value: 'trouble_makers', label: 'Trouble Makers' },
  { value: 'defamation', label: 'Defamation' },
  { value: 'narcotics', label: 'Narcotics' },
  { value: 'history_sheeters', label: 'History Sheeters' },
  { value: 'others', label: 'Others' }
];

const ProfilesManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  // Police tenants are scoped to one state + a set of assigned districts (from
  // onboarding); records are tagged with the state and one or more districts.
  const tenantState = type === 'police' ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = type === 'police' ? (tenant?.police_config?.districts || []) : [];

  // Server-driven list state
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [platformCounts, setPlatformCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  // Filters / pagination
  const [platform, setPlatform] = useState('x');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);

  // Modal / actions
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [deleteId, setDeleteId] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  // Debounce the search box → `search`
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Reset to page 1 whenever a filter changes
  useEffect(() => { setPage(1); }, [platform, search, categoryFilter, statusFilter]);

  const fetchProfiles = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const params = { platform, page, limit: PAGE_SIZE };
      if (search) params.search = search;
      if (categoryFilter !== 'all') params.category = categoryFilter;
      if (statusFilter !== 'all') params.status = statusFilter;
      const res = await axios.get(`${apiBase}/profiles`, { headers: authHeaders, params });
      const d = res.data || {};
      setRows(Array.isArray(d.data) ? d.data : []);
      setTotal(d.total || 0);
      setTotalPages(d.totalPages || 1);
      setPlatformCounts(d.platformCounts || {});
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load profiles');
      setRows([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders, platform, page, search, categoryFilter, statusFilter]);

  useEffect(() => { fetchProfiles(); }, [fetchProfiles]);

  // ─── Actions ───────────────────────────────────────────────
  const handleAdd = () => { setEditing(null); setModalOpen(true); };

  const handleEdit = async (source) => {
    setBusyId(source.id);
    try {
      const res = await axios.get(`${apiBase}/profiles/${source.id}/poi`, {
        headers: authHeaders,
        params: { handle: source.identifier, platform: source.platform }
      });
      setEditing({ ...source, poiData: res.data });
    } catch (err) {
      setEditing({ ...source, poiData: {} });
      showToast('Linked POI details could not be fully loaded', 'error');
    } finally {
      setBusyId(null);
      setModalOpen(true);
    }
  };

  const handleToggle = async (source) => {
    setBusyId(source.id);
    setRows((prev) => prev.map((s) => (s.id === source.id ? { ...s, is_active: !s.is_active } : s)));
    try {
      await axios.put(`${apiBase}/profiles/${source.id}/toggle`, {}, { headers: authHeaders });
      showToast(source.is_active ? 'Monitoring paused' : 'Monitoring resumed');
      fetchProfiles(true);
    } catch (err) {
      setRows((prev) => prev.map((s) => (s.id === source.id ? { ...s, is_active: source.is_active } : s)));
      showToast(err.response?.data?.message || 'Failed to update status', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id) => {
    setBusyId(id);
    setDeleteId(null);
    try {
      await axios.delete(`${apiBase}/profiles/${id}`, { headers: authHeaders });
      showToast('Profile removed');
      // If we just removed the last row on a page beyond 1, step back a page.
      if (rows.length === 1 && page > 1) setPage((p) => p - 1);
      else fetchProfiles(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete profile', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const onModalSuccess = () => {
    showToast(editing ? 'Profile updated' : 'Profile added — monitoring started');
    fetchProfiles(true);
  };

  // ─── Derived (from server counts) ──────────────────────────
  const metrics = platformCounts[platform] || { total: 0, active: 0, high: 0, medium: 0 };

  const profileUrl = (s) => {
    switch (s.platform) {
      case 'youtube': return s.identifier?.startsWith('@') ? `https://youtube.com/${s.identifier}` : `https://youtube.com/channel/${s.identifier}`;
      case 'x': return `https://x.com/${(s.identifier || '').replace('@', '')}`;
      case 'instagram': return `https://instagram.com/${(s.identifier || '').replace('@', '')}`;
      case 'facebook': return (s.identifier || '').startsWith('http') ? s.identifier : `https://facebook.com/${s.identifier}`;
      default: return '#';
    }
  };

  const fmtDate = (d) => {
    if (!d) return '—';
    try { return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return '—'; }
  };

  const fromIdx = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const toIdx = Math.min(page * PAGE_SIZE, total);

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
          <h3 className="text-lg font-bold text-gray-800">Profile Management</h3>
          <p className="text-xs text-gray-500">Monitoring profiles & linked persons of interest for this tenant.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchProfiles(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={handleAdd} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Add Profile
          </button>
        </div>
      </div>

      {/* Platform tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        {PLATFORMS.map((p) => {
          const Icon = p.icon;
          const active = platform === p.value;
          const cnt = platformCounts[p.value]?.total || 0;
          return (
            <button key={p.value} onClick={() => setPlatform(p.value)}
              className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold border transition
                ${active ? 'bg-[#033A66] text-white border-[#033A66]' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}>
              <Icon className="h-3.5 w-3.5" /> {p.label}
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${active ? 'bg-white/20' : 'bg-gray-100 text-gray-500'}`}>{cnt}</span>
            </button>
          );
        })}
      </div>

      {/* Metric cards (server-computed for the selected platform) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Metric label="Total Accounts" value={metrics.total} icon={Users} color="#033A66" />
        <Metric label="Active" value={metrics.active} icon={CheckCircle2} color="#16a34a" />
        <Metric label="High Risk" value={metrics.high} icon={AlertTriangle} color="#dc2626" />
        <Metric label="Medium Risk" value={metrics.medium} icon={AlertTriangle} color="#d97706" />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap bg-white border border-gray-100 rounded-xl p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search profiles…"
            className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
        </div>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]">
          {CATEGORY_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]">
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
        </select>
      </div>

      {/* List */}
      {loading ? (
        <div className="flex items-center justify-center py-16 gap-3 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading profiles…</span>
        </div>
      ) : error ? (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="py-16 text-center border border-dashed border-gray-200 rounded-xl">
          <Users className="h-8 w-8 text-gray-300 mx-auto mb-2" />
          <p className="text-sm text-gray-500 font-medium">No profiles match the current filters.</p>
          <button onClick={handleAdd} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
            <Plus className="h-3.5 w-3.5" /> Add a profile
          </button>
        </div>
      ) : (
        <>
          <div className="bg-white border border-gray-100 rounded-xl overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                  <th className="text-left px-4 py-3">Handle</th>
                  <th className="text-left px-4 py-3">Display Name</th>
                  <th className="text-left px-4 py-3 hidden md:table-cell">Category</th>
                  <th className="text-left px-4 py-3 hidden lg:table-cell">Last Checked</th>
                  <th className="text-left px-4 py-3">Status</th>
                  <th className="text-right px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {rows.map((s) => (
                  <tr key={s.id} className="hover:bg-gray-50/50">
                    <td className="px-4 py-3">
                      <a href={profileUrl(s)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 text-[#2E6893] font-semibold hover:underline">
                        {(s.identifier || '').replace(/^https?:\/\/(www\.)?facebook\.com\//, '')} <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {s.profile_image_url
                          ? <img src={s.profile_image_url} alt="" className="h-7 w-7 rounded-full object-cover" />
                          : <span className="h-7 w-7 rounded-full bg-gray-100 inline-block" />}
                        <span className="text-gray-700">{s.display_name || '—'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-gray-100 text-gray-600 capitalize">
                        {(s.category || 'unknown').replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 hidden lg:table-cell text-xs text-gray-500">{fmtDate(s.last_checked)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${s.is_active ? 'text-emerald-600' : 'text-gray-400'}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${s.is_active ? 'bg-emerald-500' : 'bg-gray-300'}`} />
                        {s.is_active ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <IconBtn title="Edit" onClick={() => handleEdit(s)} disabled={busyId === s.id}>
                          {busyId === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />}
                        </IconBtn>
                        <IconBtn title={s.is_active ? 'Pause' : 'Resume'} onClick={() => handleToggle(s)} disabled={busyId === s.id}>
                          {s.is_active ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        </IconBtn>
                        {deleteId === s.id ? (
                          <span className="flex items-center gap-1">
                            <button onClick={() => handleDelete(s.id)} className="px-2 py-1 rounded-md text-[10px] font-bold text-white bg-red-500 hover:bg-red-600">Confirm</button>
                            <button onClick={() => setDeleteId(null)} className="px-2 py-1 rounded-md text-[10px] font-bold text-gray-600 border border-gray-200">No</button>
                          </span>
                        ) : (
                          <IconBtn title="Delete" onClick={() => setDeleteId(s.id)} danger disabled={busyId === s.id}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </IconBtn>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between flex-wrap gap-3">
            <p className="text-xs text-gray-500 font-medium">
              Showing <span className="font-bold text-gray-700">{fromIdx}–{toIdx}</span> of <span className="font-bold text-gray-700">{total}</span> profiles
            </p>
            <div className="flex items-center gap-2">
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || refreshing}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition disabled:opacity-40 disabled:cursor-not-allowed">
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <span className="text-xs font-bold text-gray-600">Page {page} / {totalPages}</span>
              <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages || refreshing}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition disabled:opacity-40 disabled:cursor-not-allowed">
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}

      <AddProfileModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSuccess={onModalSuccess}
        initialData={editing}
        apiBase={apiBase}
        authHeaders={authHeaders}
        tenantState={tenantState}
        tenantDistricts={tenantDistricts}
        isPolice={type === 'police'}
      />
    </div>
  );
};

const Metric = ({ label, value, icon: Icon, color }) => (
  <div className="bg-white rounded-xl border border-gray-100 p-4 flex items-center gap-3">
    <div className="h-9 w-9 rounded-lg flex items-center justify-center" style={{ background: `${color}14` }}>
      <Icon className="h-4 w-4" style={{ color }} />
    </div>
    <div>
      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{label}</p>
      <p className="text-xl font-bold text-gray-800 leading-none mt-0.5">{value}</p>
    </div>
  </div>
);

const IconBtn = ({ children, title, onClick, danger, disabled }) => (
  <button title={title} onClick={onClick} disabled={disabled}
    className={`h-7 w-7 flex items-center justify-center rounded-lg border transition disabled:opacity-40
      ${danger ? 'border-red-100 text-red-500 hover:bg-red-50' : 'border-gray-200 text-gray-500 hover:bg-gray-100'}`}>
    {children}
  </button>
);

export default ProfilesManager;
