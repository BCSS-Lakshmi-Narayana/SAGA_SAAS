import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Building2, Landmark, ShieldCheck, Activity, UserPlus,
  ArrowRight, Users,
  Clock, RefreshCw, Shield, Zap, LayoutGrid
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';
const LIGHT_BLUE = '#C5E7F7';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const PRODUCT_META = {
  political: { label: 'Political', cardLabel: 'Political Saga', icon: Landmark, color: MED_BLUE, domain: import.meta.env.VITE_POLITICAL_BASE_DOMAIN || 'saga.in' },
  state: { label: 'Political-State', cardLabel: 'Political-State Saga', icon: Landmark, color: DEEP_BLUE, domain: import.meta.env.VITE_STATE_BASE_DOMAIN || 'saga.in' },
  police: { label: 'Police', cardLabel: 'Police Saga', icon: ShieldCheck, color: ORANGE, domain: import.meta.env.VITE_POLICE_BASE_DOMAIN || 'saga.in' },
};
const PRODUCT_TYPES = ['political', 'state', 'police'];

// Base domain each app's tenant subdomains live under (per deployment env).
const baseDomainFor = (system) => PRODUCT_META[system]?.domain || 'saga.in';

const Dashboard = () => {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState({ political: [], state: [], police: [] });
  const [summary, setSummary] = useState(null);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const [t, h] = await Promise.allSettled([
        axios.get(`${API_URL}/api/tenants`, auth()),
        axios.get(`${API_URL}/api/health`, auth()),
      ]);
      if (t.status === 'fulfilled' && t.value.data.ok) {
        setTenants(t.value.data.tenants);
        setSummary(t.value.data.summary);
      }
      if (h.status === 'fulfilled') setHealth(h.value.data);
      setLastRefresh(new Date());
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { load(); }, []);

  const recent = PRODUCT_TYPES
    .flatMap((type) => (tenants[type] || []).map((x) => ({ ...x, system: type })))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 8);

  const statusBadge = (s) => {
    const map = {
      active: { bg: '#e8f5e9', text: '#2e7d32', border: '#a5d6a7' },
      trial: { bg: '#e3f2fd', text: '#1565c0', border: '#90caf9' },
      suspended: { bg: '#fff3e0', text: '#ef6c00', border: '#ffcc80' },
      terminated: { bg: '#ffebee', text: '#c62828', border: '#ef9a9a' },
    };
    const st = map[s] || { bg: '#f5f5f5', text: '#616161', border: '#e0e0e0' };
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide"
        style={{ background: st.bg, color: st.text, border: `1px solid ${st.border}` }}>
        {(s || '—').toUpperCase()}
      </span>
    );
  };

  const systemDot = (up) => (
    <span className={`h-2 w-2 rounded-full ${up ? 'bg-emerald-500' : 'bg-red-500'}`} />
  );

  if (loading) {
    return (
      <div className="p-6 lg:p-8 space-y-6">
        <div className="h-20 bg-[#FFFAFA] rounded-2xl animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 bg-[#FFFAFA] rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 h-80 bg-[#FFFAFA] rounded-2xl animate-pulse" />
          <div className="h-80 bg-[#FFFAFA] rounded-2xl animate-pulse" />
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 lg:p-8 space-y-6">
      {/* Top bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white">
            <LayoutGrid className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-gray-800">Dashboard</h1>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">
              {lastRefresh ? `Updated ${lastRefresh.toLocaleTimeString()}` : 'Loading...'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => load(true)} disabled={refreshing}
            className="flex items-center gap-2 px-4 py-2 text-[11px] font-bold text-gray-600 bg-white rounded-xl hover:bg-gray-50 transition disabled:opacity-50 disabled:cursor-not-allowed">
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

      {/* Welcome banner */}
      <div className="relative overflow-hidden rounded-2xl p-6 text-white"
        style={{ background: `linear-gradient(135deg, ${DEEP_BLUE} 0%, ${MED_BLUE} 100%)` }}>
        <div className="relative z-10 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold">Welcome, Super Admin</h2>
            <p className="text-xs text-white/60 mt-1 font-bold">
              You have {summary?.total_tenants ?? 0} tenants across {summary?.political_tenants ?? 0} Political, {summary?.state_tenants ?? 0} Political-State and {summary?.police_tenants ?? 0} Police Saga products.
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-3">
            {[
              { key: 'political', label: 'Political', up: health?.systems?.political?.status === 'up' },
              { key: 'state', label: 'State', up: health?.systems?.state?.status === 'up' },
              { key: 'police', label: 'Police', up: health?.systems?.police?.status === 'up' },
              { key: 'super_admin', label: 'API', up: health?.systems?.super_admin?.status === 'up' },
            ].map(({ label, up }) => (
              <div key={label} className="flex items-center gap-1.5 bg-white/10 px-3 py-1.5 rounded-full">
                {systemDot(up)}
                <span className="text-[10px] font-bold">{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-5">
        <StatCard
          icon={Building2} label="Total Tenants" value={summary?.total_tenants ?? 0}
          color={DEEP_BLUE} trend={summary?.total_tenants > 0 ? '+' + summary?.total_tenants : '0'}
        />
        <StatCard
          icon={Landmark} label="Political Saga" value={summary?.political_tenants ?? 0}
          color={MED_BLUE} trend="Active"
        />
        <StatCard
          icon={Landmark} label="Political-State Saga" value={summary?.state_tenants ?? 0}
          color={DEEP_BLUE} trend="Active"
        />
        <StatCard
          icon={ShieldCheck} label="Police Saga" value={summary?.police_tenants ?? 0}
          color={ORANGE} trend="Active"
        />
        <StatCard
          icon={Zap} label="Active Now" value={summary?.active_tenants ?? 0}
          color="#16a34a" trend={`${summary?.trial_tenants ?? 0} trial`}
        />
      </div>

      {/* Main content grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent tenants table */}
        <div className="lg:col-span-2 bg-[#FFFAFA] rounded-2xl border border-gray-100 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 bg-white">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4" style={{ color: DEEP_BLUE }} />
              <h2 className="font-bold text-gray-800 text-sm">Recent Tenants</h2>
            </div>
            <button onClick={() => navigate('/tenants')}
              className="text-[11px] font-bold flex items-center gap-1 transition hover:gap-2"
              style={{ color: DEEP_BLUE }}>
              View all <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {recent.length === 0 ? (
            <div className="py-16 flex flex-col items-center gap-3 text-center px-6">
              <div className="h-14 w-14 rounded-2xl flex items-center justify-center" style={{ background: LIGHT_BLUE }}>
                <Building2 className="h-7 w-7" style={{ color: DEEP_BLUE }} />
              </div>
              <p className="text-gray-400 text-sm font-bold">No tenants created yet.</p>
              <button onClick={() => navigate('/onboarding')}
                className="px-6 py-2.5 rounded-xl text-[11px] font-bold text-white hover:brightness-110 transition-all"
                style={{ background: ORANGE }}>
                Create the first tenant
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-gray-100">
                  <tr>
                    <th className="px-5 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest">Tenant</th>
                    <th className="px-5 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest hidden sm:table-cell">Product</th>
                    <th className="px-5 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest">Status</th>
                    <th className="px-5 py-3 text-left text-[10px] font-bold text-gray-400 uppercase tracking-widest hidden md:table-cell">Users</th>
                    <th className="px-5 py-3 text-right text-[10px] font-bold text-gray-400 uppercase tracking-widest"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {recent.map((t) => (
                    <tr key={`${t.system}-${t.id}`}
                      onClick={() => navigate(`/tenant/${t.id}/${t.system}`)}
                      className="hover:bg-gray-50/40 transition cursor-pointer group">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-9 w-9 rounded-xl flex items-center justify-center flex-shrink-0"
                            style={{ background: `${PRODUCT_META[t.system]?.color || DEEP_BLUE}15` }}>
                            {(() => {
                              const Icon = PRODUCT_META[t.system]?.icon || Building2;
                              return <Icon className="h-4 w-4" style={{ color: PRODUCT_META[t.system]?.color || DEEP_BLUE }} />;
                            })()}
                          </div>
                          <div>
                            <p className="font-bold text-gray-800 text-sm group-hover:text-[#033A66] transition">{t.name}</p>
                            <p className="text-[10px] text-gray-400 font-medium">{t.slug}.{baseDomainFor(t.system)}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3 hidden sm:table-cell">
                        <span className="text-[10px] font-bold text-gray-400">{PRODUCT_META[t.system]?.label || t.system}</span>
                      </td>
                      <td className="px-5 py-3">
                        {statusBadge(t.status)}
                      </td>
                      <td className="px-5 py-3 hidden md:table-cell">
                        <div className="flex items-center gap-1 text-gray-400 font-bold text-xs">
                          <Users className="h-3 w-3" /> {t.user_count || 0}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <ArrowRight className="h-4 w-4 text-gray-200 group-hover:text-[#033A66] transition inline-block" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right side panel */}
        <div className="space-y-5">
          {/* System Status */}
          <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-white">
              <h2 className="font-bold text-gray-800 text-sm">System Status</h2>
            </div>
            <div className="p-5 space-y-3">
              {[
                { key: 'political', label: 'Political Saga', icon: Landmark },
                { key: 'state', label: 'Political-State Saga', icon: Landmark },
                { key: 'police', label: 'Police Saga', icon: ShieldCheck },
                { key: 'super_admin', label: 'Super Admin API', icon: Shield },
              ].map(({ key, label, icon: Icon }) => {
                const sys = health?.systems?.[key];
                const up = sys?.status === 'up';
                return (
                  <div key={key} className="flex items-center justify-between py-2">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-gray-400" />
                      <span className="text-xs font-bold text-gray-800">{label}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {systemDot(up)}
                      <span className={`text-[10px] font-bold ${up ? 'text-emerald-600' : 'text-red-600'}`}>
                        {up ? 'Online' : 'Offline'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Quick Actions */}
          <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-white">
              <h2 className="font-bold text-gray-800 text-sm">Quick Actions</h2>
            </div>
            <div className="p-5 space-y-3">
              <ActionBtn icon={UserPlus} label="Create New Tenant" onClick={() => navigate('/onboarding')} primary />
              <ActionBtn icon={Building2} label="View All Tenants" onClick={() => navigate('/tenants')} />
              <ActionBtn icon={Activity} label="System Health" onClick={() => navigate('/health')} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const StatCard = ({ icon: Icon, label, value, color, trend }) => (
  <div className="bg-[#FFFAFA] border border-gray-100 rounded-2xl p-5 overflow-hidden">
    <div className="flex items-start justify-between mb-4">
      <div className="h-10 w-10 border border-gray-200 flex items-center justify-center"
        style={{ background: `${color}15` }}>
        <Icon className="h-5 w-5" style={{ color }} />
      </div>
      {trend && (
        <span className="text-[10px] font-bold px-2 py-0.5 border border-gray-200 bg-white text-gray-800">
          {trend}
        </span>
      )}
    </div>
    <p className="text-3xl font-bold text-gray-800 tracking-tight">{value}</p>
    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-2">{label}</p>
  </div>
);

const ActionBtn = ({ icon: Icon, label, onClick, primary }) => (
  <button onClick={onClick}
    className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[11px] font-bold transition-all border-2 border-gray-800
      ${primary
        ? 'text-white hover:brightness-110 active:scale-[0.98]'
        : 'text-gray-800 bg-white hover:bg-gray-50 active:scale-[0.98]'
      }`}
    style={primary ? { background: ORANGE } : {}}>
    <Icon className="h-4 w-4 flex-shrink-0" />
    {label}
  </button>
);

export default Dashboard;
