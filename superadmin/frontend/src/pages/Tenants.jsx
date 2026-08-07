import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Search, Landmark, ShieldCheck, ExternalLink, Settings2,
  UserPlus, RefreshCw, ChevronUp, ChevronDown, Users,
  Filter, Building2
} from 'lucide-react';
import { useRegisterRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';
const OFF_WHITE = '#FFFAFA';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

// "political" and "state" are both the merged "Political Saga" product now —
// they differ only by monitoring scope (single politician vs state party), so
// label them as such instead of the old, now-retired "Political-State Saga" name.
const PRODUCT_META = {
  political: { label: 'Political (Single)', icon: Landmark, color: MED_BLUE, domain: import.meta.env.VITE_POLITICAL_BASE_DOMAIN || 'saga.in' },
  state: { label: 'Political (Multiple)', icon: Landmark, color: DEEP_BLUE, domain: import.meta.env.VITE_STATE_BASE_DOMAIN || 'saga.in' },
  police: { label: 'Police', icon: ShieldCheck, color: ORANGE, domain: import.meta.env.VITE_POLICE_BASE_DOMAIN || 'saga.in' },
};
const PRODUCT_TYPES = ['political', 'state', 'police'];

// Base domain each app's tenant subdomains live under (per deployment env).
const baseDomainFor = (system) => PRODUCT_META[system]?.domain || 'saga.in';

const STATUS_OPTS = ['all', 'active', 'trial', 'suspended', 'terminated'];
const SYSTEM_OPTS = ['all', ...PRODUCT_TYPES];

const STATUS_STYLE = {
  active: { bg: '#e8f5e9', text: '#2e7d32', border: '#a5d6a7' },
  trial: { bg: '#e3f2fd', text: '#1565c0', border: '#90caf9' },
  suspended: { bg: '#fff3e0', text: '#ef6c00', border: '#ffcc80' },
  terminated: { bg: '#ffebee', text: '#c62828', border: '#ef9a9a' },
};

const Tenants = () => {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [q, setQ] = useState('');
  const [systemFilter, setSystemFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('active');
  const [sort, setSort] = useState({ key: 'created_at', dir: 'desc' });

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const res = await axios.get(`${API_URL}/api/tenants`, auth());
      if (res.data.ok) {
        const t = res.data.tenants;
        const flat = PRODUCT_TYPES.flatMap((type) => (t[type] || []).map((x) => ({ ...x, system: type })));
        setTenants(flat);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load tenants');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { load(); }, []);

  // isRefresh=true keeps the table on screen — a full `loading` pass would swap
  // the rows the operator is reading for the spinner.
  useRegisterRefresh(() => load(true), []);

  const toggleSort = (key) => {
    setSort((s) => s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' });
  };

  const filtered = useMemo(() => {
    let list = tenants;
    if (q) {
      const lq = q.toLowerCase();
      list = list.filter((t) =>
        t.name?.toLowerCase().includes(lq) ||
        t.slug?.toLowerCase().includes(lq) ||
        t.client_email?.toLowerCase().includes(lq)
      );
    }
    if (systemFilter !== 'all') list = list.filter((t) => t.system === systemFilter);
    if (statusFilter !== 'all') list = list.filter((t) => t.status === statusFilter);

    list = [...list].sort((a, b) => {
      let av = a[sort.key], bv = b[sort.key];
      if (sort.key === 'created_at') { av = new Date(av || 0); bv = new Date(bv || 0); }
      if (sort.key === 'user_count') { av = av || 0; bv = bv || 0; }
      if (av < bv) return sort.dir === 'asc' ? -1 : 1;
      if (av > bv) return sort.dir === 'asc' ? 1 : -1;
      return 0;
    });
    return list;
  }, [tenants, q, systemFilter, statusFilter, sort]);

  const SortIcon = ({ col }) => {
    if (sort.key !== col) return <ChevronUp className="h-3 w-3 text-gray-300" />;
    return sort.dir === 'asc'
      ? <ChevronUp className="h-3 w-3 text-gray-600" />
      : <ChevronDown className="h-3 w-3 text-gray-600" />;
  };

  const Th = ({ col, label, className = '' }) => (
    <th className={`px-4 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest cursor-pointer select-none hover:text-gray-600 transition ${className}`}
      onClick={() => toggleSort(col)}>
      <span className="flex items-center gap-1">{label} <SortIcon col={col} /></span>
    </th>
  );

  const statusCounts = useMemo(() => {
    const c = { active: 0, trial: 0, suspended: 0, terminated: 0 };
    tenants.forEach((t) => { if (c[t.status] !== undefined) c[t.status]++; });
    return c;
  }, [tenants]);

  const statusPill = (s, isActive) => {
    return (
      <button key={s} onClick={() => setStatusFilter(statusFilter === s ? 'all' : s)}
        className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all border
          ${isActive 
            ? 'text-white border-[#D95E22] shadow-[0_3px_8px_rgba(0,0,0,0.08)]' 
            : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:border-[#AEB8C4] hover:bg-[#F4F7FA]'
          }`}
        style={isActive ? { background: ORANGE } : {}}>
        <span className="capitalize">{s}</span>
        <span className={isActive ? 'text-white/80' : 'text-gray-400'}>{statusCounts[s] || 0}</span>
      </button>
    );
  };

  return (
    <div className="p-6 lg:p-8 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white">
            <Building2 className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-black">Tenants</h1>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">{filtered.length} of {tenants.length} tenants</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => load(true)} disabled={refreshing}
            className="flex items-center gap-2 px-4 py-2 text-[11px] font-bold text-gray-600 bg-white rounded-xl hover:bg-gray-50 transition disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button onClick={() => navigate('/onboarding')}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-[11px] font-bold text-white hover:brightness-110 transition-all active:scale-[0.98]"
            style={{ background: ORANGE }}>
            <UserPlus className="h-3.5 w-3.5" />
            Create Tenant
          </button>
        </div>
      </div>

      {/* Status pills */}
      <div className="flex flex-wrap gap-2">
        {STATUS_OPTS.filter(s => s !== 'all').map((s) => statusPill(s, statusFilter === s))}
      </div>

      {/* Filters */}
      <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
            <input value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, subdomain, email…"
              className="w-full pl-10 pr-4 py-2.5 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 bg-white transition" />
          </div>
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-gray-400 flex-shrink-0" />
            <SegControl value={systemFilter} options={SYSTEM_OPTS} onChange={setSystemFilter} />
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-100 rounded-2xl text-sm text-red-600 font-bold">{error}</div>
      )}

      {/* Table */}
      <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center">
            <div className="inline-block h-8 w-8 border-2 border-gray-100 border-t-[#033A66] rounded-full animate-spin" />
            <p className="text-gray-400 text-sm mt-3 font-bold">Loading tenants…</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-20 flex flex-col items-center gap-3">
            <div className="h-14 w-14 rounded-2xl flex items-center justify-center" style={{ background: '#C5E7F7' }}>
              <Building2 className="h-7 w-7" style={{ color: DEEP_BLUE }} />
            </div>
            <p className="text-gray-400 text-sm font-bold">
              {tenants.length === 0 ? 'No tenants yet.' : 'No tenants match your filters.'}
            </p>
            {tenants.length === 0 && (
              <button onClick={() => navigate('/onboarding')}
                className="mt-1 px-6 py-2.5 rounded-xl text-[11px] font-bold text-white hover:brightness-110 transition-all"
                style={{ background: ORANGE }}>
                Create first tenant
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-gray-100 bg-white">
                <tr>
                  <Th col="name" label="Tenant" className="min-w-[200px]" />
                  <Th col="system" label="Product" />
                  <Th col="status" label="Status" />
                  <Th col="plan" label="Plan" />
                  <Th col="user_count" label="Users" />
                  <Th col="created_at" label="Created" />
                  <th className="px-4 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map((t) => (
                  <tr key={`${t.system}-${t.id}`} className="hover:bg-gray-50/40 transition cursor-pointer group" onClick={() => navigate(`/tenant/${t.id}/${t.system}`)}>
                    {/* Name */}
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="h-9 w-9 rounded-xl flex items-center justify-center flex-shrink-0"
                          style={{ background: `${PRODUCT_META[t.system]?.color || DEEP_BLUE}15` }}>
                          {(() => {
                            const Icon = PRODUCT_META[t.system]?.icon || Building2;
                            return <Icon className="h-4 w-4" style={{ color: PRODUCT_META[t.system]?.color || DEEP_BLUE }} />;
                          })()}
                        </div>
                        <div>
                          <p className="font-bold text-black text-sm group-hover:text-[#033A66] transition">{t.name}</p>
                          <p className="text-[10px] text-gray-400 font-medium">{t.slug}.{baseDomainFor(t.system)}</p>
                        </div>
                      </div>
                    </td>
                    {/* System */}
                    <td className="px-4 py-3.5">
                      <span className="text-[10px] font-bold text-gray-400">{PRODUCT_META[t.system]?.label || t.system}</span>
                    </td>
                    {/* Status */}
                    <td className="px-4 py-3.5">
                      {(() => {
                        const st = STATUS_STYLE[t.status] || { bg: '#f5f5f5', text: '#616161', border: '#e0e0e0' };
                        return (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide"
                            style={{ background: st.bg, color: st.text, border: `1px solid ${st.border}` }}>
                            {(t.status || '—').toUpperCase()}
                          </span>
                        );
                      })()}
                    </td>
                    {/* Plan */}
                    <td className="px-4 py-3.5">
                      <span className="capitalize text-gray-500 font-bold text-xs">{t.plan || '—'}</span>
                    </td>
                    {/* Users */}
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1.5 text-gray-400 font-bold text-xs">
                        <Users className="h-3.5 w-3.5" />
                        {t.user_count || 0}
                      </div>
                    </td>
                    {/* Created */}
                    <td className="px-4 py-3.5 text-gray-400 text-[11px] whitespace-nowrap font-medium">
                      {t.created_at ? new Date(t.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                    </td>
                    {/* Actions */}
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        <button onClick={() => navigate(`/tenant/${t.id}/${t.system}`)}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold text-white rounded-xl transition hover:opacity-90"
                          style={{ background: DEEP_BLUE }}>
                          <Settings2 className="h-3 w-3" /> Manage
                        </button>
                        <a href={`https://${t.slug}.${baseDomainFor(t.system)}`} target="_blank" rel="noopener noreferrer"
                          className="flex items-center justify-center h-7 w-7 rounded-xl border border-gray-100 text-gray-300 hover:text-[#033A66] hover:bg-gray-50 transition">
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!loading && filtered.length > 0 && (
        <p className="text-[11px] text-gray-300 text-right font-bold">Showing {filtered.length} tenant{filtered.length !== 1 ? 's' : ''}</p>
      )}
    </div>
  );
};

const SegControl = ({ value, options, onChange }) => (
  <div className="flex gap-1.5">
    {options.map((o) => (
      <button key={o} onClick={() => onChange(o)}
        className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all border
          ${value === o 
            ? 'text-white border-[#D95E22] shadow-[0_3px_8px_rgba(0,0,0,0.08)]' 
            : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:border-[#AEB8C4] hover:bg-[#F4F7FA]'}`}
        style={value === o ? { background: ORANGE } : {}}>
        {o === 'all' ? 'All' : PRODUCT_META[o]?.label || o}
      </button>
    ))}
  </div>
);

export default Tenants;
