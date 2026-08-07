import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import {
  CheckCircle2, XCircle, RefreshCw, Landmark, ShieldCheck,
  AlertTriangle, Clock, Wifi, Server, Activity
} from 'lucide-react';
import { useRegisterRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const SYSTEMS = [
  { key: 'political', label: 'Political Saga (Single)', icon: Landmark, color: DEEP_BLUE, desc: 'Single politician / campaign monitoring' },
  { key: 'state', label: 'Political Saga (Multiple)', icon: Landmark, color: DEEP_BLUE, desc: 'State party monitoring for all candidates' },
  { key: 'police', label: 'Police Saga', icon: ShieldCheck, color: MED_BLUE, desc: 'Intelligence monitoring for law enforcement' },
  { key: 'super_admin', label: 'Super Admin API', icon: Server, color: ORANGE, desc: 'This control center backend' },
];

const Health = () => {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastChecked, setLastChecked] = useState(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const res = await axios.get(`${API_URL}/api/health`, auth());
      setHealth(res.data);
      setLastChecked(new Date());
    } catch (err) {
      setHealth({ ok: false, error: err.message, systems: {} });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(() => load(true), 30000);
    return () => clearInterval(interval);
  }, [load]);

  // Same call as the 30s poll, so an on-demand check behaves like an early tick
  // rather than tearing the cards down to skeletons.
  useRegisterRefresh(() => load(true), [load]);

  const overallUp = health?.ok;
  const upCount = health
    ? Object.values(health.systems || {}).filter((s) => s.status === 'up').length
    : 0;
  const total = Object.keys(health?.systems || {}).length;

  return (
    <div className="p-6 lg:p-8 space-y-6">
      {/* Top bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white">
            <Activity className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-gray-800">System Health</h1>
            <p className="text-[10px] text-gray-800 font-bold uppercase tracking-widest">
              {lastChecked ? `Last checked ${lastChecked.toLocaleTimeString()}` : 'Checking...'}
            </p>
          </div>
        </div>
        <button onClick={() => load(true)} disabled={refreshing || loading}
          className="flex items-center gap-2 px-4 py-2 text-[11px] font-bold text-gray-600 bg-white rounded-xl hover:bg-gray-50 transition disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Checking…' : 'Check Now'}
        </button>
      </div>

      {/* Summary banner */}
      {!loading && health && (
        <div className={`rounded-2xl p-6 flex items-center gap-5 border-2 border-gray-800 ${overallUp ? 'bg-[#FFFAFA]' : 'bg-[#FFFAFA]'}`}>
          <div className="h-14 w-14 rounded-2xl flex items-center justify-center flex-shrink-0"
            style={{ background: overallUp ? '#16a34a' : '#c62828' }}>
            {overallUp
              ? <CheckCircle2 className="h-7 w-7 text-white" />
              : <XCircle className="h-7 w-7 text-white" />}
          </div>
          <div>
            <p className="text-lg font-bold text-gray-800">
              {overallUp ? 'Platform is fully operational' : 'One or more systems are unavailable'}
            </p>
            <p className="text-xs font-bold mt-0.5 text-gray-800">
              {upCount} of {total} systems online
              {!overallUp && ' — Check individual system status below'}
            </p>
          </div>
        </div>
      )}

      {/* System cards */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-44 bg-[#FFFAFA] rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
          {SYSTEMS.map(({ key, label, icon: Icon, color, desc }) => {
            const sys = health?.systems?.[key];
            const up = sys?.status === 'up';
            const checking = !sys;
            return (
              <div key={key} className="bg-white rounded-2xl border border-gray-100 p-6 transition"
                style={{ borderColor: up ? undefined : checking ? undefined : '#ffebee' }}>
                <div className="flex items-start justify-between mb-5">
                  <div className="h-12 w-12 rounded-xl flex items-center justify-center bg-[#FFFAFA]">
                    <Icon className="h-6 w-6" style={{ color }} />
                  </div>
                  {checking ? (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white text-gray-800 text-[10px] font-bold border border-gray-100">
                      <RefreshCw className="h-3 w-3 animate-spin" /> Checking
                    </div>
                  ) : up ? (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-600 text-[10px] font-bold border border-emerald-100">
                      <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                      Online
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-red-50 text-red-600 text-[10px] font-bold border border-red-100">
                      <span className="h-2 w-2 rounded-full bg-red-500" />
                      Offline
                    </div>
                  )}
                </div>

                <h3 className="font-bold text-gray-800 mb-1">{label}</h3>
                <p className="text-[11px] text-gray-800 leading-relaxed mb-4 font-medium">{desc}</p>

                {sys?.message && (
                  <div className="text-[11px] px-3 py-2.5 rounded-xl font-bold"
                    style={{ background: up ? '#FFFAFA' : '#ffebee', color: up ? '#000' : '#c62828' }}>
                    {sys.message}
                  </div>
                )}

                {/* Uptime indicator */}
                <div className="mt-5 flex gap-1">
                  {[...Array(12)].map((_, i) => (
                    <div key={i} className="flex-1 h-1.5 rounded-full"
                      style={{ background: up ? '#a5d6a7' : i > 9 ? '#ef9a9a' : '#a5d6a7' }} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Auto-refresh notice */}
      <p className="text-[11px] text-gray-800 flex items-center gap-1.5 font-medium">
        <Wifi className="h-3.5 w-3.5" />
        Health status auto-refreshes every 30 seconds.
      </p>
    </div>
  );
};

export default Health;
