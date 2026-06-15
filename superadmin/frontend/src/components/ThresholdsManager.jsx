import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import {
  RefreshCw, Save, AlertTriangle, CheckCircle2, Loader2,
  Activity, ShieldAlert, Zap, Radio, MessageSquare, Youtube, Facebook, Instagram
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const PRIMARY = '#033A66';

// Inline X (Twitter) logo — lucide has no brand mark for X.
const XLogo = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

const MON_PLATFORMS = [
  { key: 'x', label: 'X', Icon: XLogo },
  { key: 'instagram', label: 'Instagram', Icon: Instagram },
  { key: 'facebook', label: 'Facebook', Icon: Facebook },
  { key: 'youtube', label: 'YouTube', Icon: Youtube }
];
const MON_CATEGORIES = [
  { key: 'political', label: 'Political' },
  { key: 'communal', label: 'Communal' },
  { key: 'trouble_makers', label: 'Trouble Makers' },
  { key: 'defamation', label: 'Defamation' },
  { key: 'narcotics', label: 'Narcotics' },
  { key: 'history_sheeters', label: 'History Sheeters' },
  { key: 'others', label: 'Others' }
];
const GRIEVANCE_PLATFORMS = [
  { key: 'x', label: 'X', Icon: XLogo },
  { key: 'facebook', label: 'Facebook', Icon: Facebook }
];
const VIRAL_PLATFORMS = [
  { platform: 'x', name: 'X', Icon: XLogo },
  { platform: 'instagram', name: 'Instagram', Icon: Instagram },
  { platform: 'facebook', name: 'Facebook', Icon: Facebook },
  { platform: 'youtube', name: 'YouTube', Icon: Youtube }
];

const toHrs = (min) => Math.round((min ?? 0) / 60);
const digits = (v) => v.replace(/[^0-9]/g, '');

/* Switch-style toggle (the super-admin app has no shadcn Switch). */
const Toggle = ({ checked, onChange }) => (
  <button type="button" onClick={() => onChange(!checked)}
    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${checked ? 'bg-[#033A66]' : 'bg-gray-300'}`}>
    <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
  </button>
);

const Card = ({ children }) => (
  <div className="rounded-xl border border-gray-200 bg-white shadow-sm">{children}</div>
);
const CardHead = ({ icon: Icon, iconClass, title, right }) => (
  <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100">
    <div className="flex items-center gap-2">
      <Icon className={`h-4 w-4 ${iconClass}`} />
      <h3 className="text-sm font-bold text-gray-800">{title}</h3>
    </div>
    {right}
  </div>
);

const NumInput = ({ value, onChange, disabled, className = '' }) => (
  <input type="text" inputMode="numeric" value={value} disabled={disabled}
    onChange={(e) => onChange(digits(e.target.value))}
    className={`border border-gray-200 rounded-lg text-xs text-center outline-none focus:border-[#2E6893] disabled:bg-gray-100 ${className}`} />
);

const ThresholdsManager = ({ tenantId, type }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const [settings, setSettings] = useState(null);
  const [thresholds, setThresholds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [monPlatform, setMonPlatform] = useState('x');
  const [toast, setToast] = useState(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchAll = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    setError('');
    try {
      const [sRes, tRes] = await Promise.all([
        axios.get(`${apiBase}/settings`, { headers: authHeaders }),
        axios.get(`${apiBase}/alert-thresholds`, { headers: authHeaders })
      ]);
      setSettings(sRes.data?.settings ?? sRes.data ?? null);
      const list = tRes.data?.thresholds ?? tRes.data ?? [];
      setThresholds(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load configuration');
    } finally {
      setLoading(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // ── api_config setters ──
  const setMonFreq = (platform, cat, hrs) => setSettings((prev) => ({
    ...prev,
    api_config: {
      ...prev?.api_config,
      monitoring: {
        ...prev?.api_config?.monitoring,
        frequencies: {
          ...prev?.api_config?.monitoring?.frequencies,
          [platform]: { ...prev?.api_config?.monitoring?.frequencies?.[platform], [cat]: hrs * 60 }
        }
      }
    }
  }));
  const setMonEnabled = (checked) => setSettings((prev) => ({
    ...prev, api_config: { ...prev?.api_config, monitoring: { ...prev?.api_config?.monitoring, enabled: checked } }
  }));
  const setEventsField = (key, val) => setSettings((prev) => ({
    ...prev, api_config: { ...prev?.api_config, events: { ...prev?.api_config?.events, [key]: val } }
  }));
  const setGrievField = (key, val) => setSettings((prev) => ({
    ...prev, api_config: { ...prev?.api_config, grievances: { ...prev?.api_config?.grievances, [key]: val } }
  }));

  const updateThreshold = (platform, field, value) => {
    setThresholds((prev) => prev.map((t) => t.platform === platform ? { ...t, [field]: parseInt(value) || 0 } : t));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await Promise.all([
        axios.put(`${apiBase}/settings`, settings, { headers: authHeaders }),
        axios.put(`${apiBase}/alert-thresholds/bulk`, { thresholds }, { headers: authHeaders })
      ]);
      showToast('Configuration saved');
      fetchAll(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 gap-3 text-gray-500">
        <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading configuration…</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
        <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
      </div>
    );
  }

  const ac = settings?.api_config || {};
  const monEnabled = ac.monitoring?.enabled !== false;
  const eventsEnabled = ac.events?.enabled !== false;
  const grievEnabled = ac.grievances?.enabled !== false;
  const riskHigh = settings?.risk_threshold_high ?? 70;
  const riskMed = settings?.risk_threshold_medium ?? 40;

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
          <h3 className="text-lg font-bold text-gray-800">Thresholds</h3>
          <p className="text-xs text-gray-500">Monitoring frequencies, risk levels, viral alerts and event/grievance intervals — applied to this tenant's fetching services.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchAll(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button onClick={handleSave} disabled={saving} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} {saving ? 'Saving…' : 'Save All Changes'}
          </button>
        </div>
      </div>

      {/* Row 1: Profile Monitoring + Risk Levels + Viral Alerts */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* Profile Monitoring */}
        <Card>
          <CardHead icon={Activity} iconClass="text-[#033A66]" title="Profile Monitoring"
            right={<Toggle checked={monEnabled} onChange={setMonEnabled} />} />
          <div className="p-4 space-y-3">
            <div className="flex gap-0.5 bg-gray-100 p-0.5 rounded-md">
              {MON_PLATFORMS.map(({ key, label, Icon }) => (
                <button key={key} onClick={() => setMonPlatform(key)}
                  className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition
                    ${monPlatform === key ? 'bg-[#033A66] text-white shadow-sm font-semibold' : 'text-gray-500 hover:text-gray-700'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              {MON_CATEGORIES.map(({ key, label }) => (
                <div key={key} className="flex items-center justify-between">
                  <span className="text-xs text-gray-700">{label}</span>
                  <div className="flex items-center gap-1.5">
                    <NumInput
                      value={toHrs(ac.monitoring?.frequencies?.[monPlatform]?.[key])}
                      onChange={(raw) => setMonFreq(monPlatform, key, raw === '' ? 0 : parseInt(raw))}
                      disabled={!monEnabled}
                      className="h-7 w-16 py-1"
                    />
                    <span className="text-[10px] text-gray-400">hrs</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>

        {/* Risk Levels */}
        <Card>
          <CardHead icon={ShieldAlert} iconClass="text-red-500" title="Risk Levels" />
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs flex items-center gap-1.5 text-gray-700"><span className="h-2 w-2 rounded-full bg-red-500" /> High Risk</span>
              <span className="text-[10px] text-red-500 font-medium">{riskHigh} – 100</span>
            </div>
            <NumInput value={riskHigh} onChange={(raw) => setSettings({ ...settings, risk_threshold_high: raw === '' ? 0 : parseInt(raw) })} className="h-8 w-full px-2" />
            <div className="flex items-center justify-between">
              <span className="text-xs flex items-center gap-1.5 text-gray-700"><span className="h-2 w-2 rounded-full bg-amber-500" /> Medium Risk</span>
              <span className="text-[10px] text-amber-500 font-medium">{riskMed} – {riskHigh - 1}</span>
            </div>
            <NumInput value={riskMed} onChange={(raw) => setSettings({ ...settings, risk_threshold_medium: raw === '' ? 0 : parseInt(raw) })} className="h-8 w-full px-2" />
            <div className="flex items-center justify-between">
              <span className="text-xs flex items-center gap-1.5 text-gray-700"><span className="h-2 w-2 rounded-full bg-green-500" /> Low Risk</span>
              <span className="text-[10px] text-green-600 font-medium">0 – {riskMed - 1}</span>
            </div>
          </div>
        </Card>

        {/* Viral Alerts */}
        <Card>
          <CardHead icon={Zap} iconClass="text-purple-500" title="Viral Alerts"
            right={<Toggle checked={settings?.velocity_alerts_enabled ?? true} onChange={(c) => setSettings({ ...settings, velocity_alerts_enabled: c })} />} />
          <div className="p-4">
            <div className="rounded border border-gray-200 overflow-hidden">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-gray-50">
                    <th className="text-left font-medium px-2 py-1.5 text-gray-400"></th>
                    <th className="text-center font-medium px-1 py-1.5 text-green-600">Low</th>
                    <th className="text-center font-medium px-1 py-1.5 text-amber-600">Med</th>
                    <th className="text-center font-medium px-1 py-1.5 text-red-600">High</th>
                    <th className="text-center font-medium px-1 py-1.5 text-gray-400">Hrs</th>
                  </tr>
                </thead>
                <tbody>
                  {VIRAL_PLATFORMS.map(({ platform, name, Icon }) => {
                    const t = thresholds.find((th) => th.platform === platform);
                    if (!t) return null;
                    return (
                      <tr key={platform} className="border-t border-gray-100">
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <Icon className="h-3.5 w-3.5 text-gray-400" />
                            <span className="font-medium text-gray-700">{name}</span>
                          </div>
                        </td>
                        <td className="px-0.5 py-1.5"><NumInput value={t.low_threshold} onChange={(raw) => updateThreshold(platform, 'low_threshold', raw === '' ? 0 : raw)} className="h-6 w-full px-1" /></td>
                        <td className="px-0.5 py-1.5"><NumInput value={t.medium_threshold} onChange={(raw) => updateThreshold(platform, 'medium_threshold', raw === '' ? 0 : raw)} className="h-6 w-full px-1" /></td>
                        <td className="px-0.5 py-1.5"><NumInput value={t.high_threshold} onChange={(raw) => updateThreshold(platform, 'high_threshold', raw === '' ? 0 : raw)} className="h-6 w-full px-1" /></td>
                        <td className="px-0.5 py-1.5"><NumInput value={toHrs(t.time_window_minutes)} onChange={(raw) => updateThreshold(platform, 'time_window_minutes', (raw === '' ? 0 : parseInt(raw)) * 60)} className="h-6 w-full px-1" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </Card>
      </div>

      {/* Row 2: Events + Grievance */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* Events Monitoring */}
        <Card>
          <CardHead icon={Radio} iconClass="text-amber-500" title="Events Monitoring"
            right={<Toggle checked={eventsEnabled} onChange={(c) => setEventsField('enabled', c)} />} />
          <div className="p-4 space-y-2">
            {MON_PLATFORMS.map(({ key, label, Icon }) => (
              <div key={key} className="flex items-center justify-between">
                <div className="flex items-center gap-2"><Icon className="h-3.5 w-3.5 text-gray-400" /><span className="text-xs text-gray-700">{label}</span></div>
                <div className="flex items-center gap-1.5">
                  <NumInput value={toHrs(ac.events?.[key])} onChange={(raw) => setEventsField(key, (raw === '' ? 0 : parseInt(raw)) * 60)} disabled={!eventsEnabled} className="h-7 w-16 py-1" />
                  <span className="text-[10px] text-gray-400">hrs</span>
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* Grievance Monitoring */}
        <Card>
          <CardHead icon={MessageSquare} iconClass="text-emerald-500" title="Grievance Monitoring"
            right={<Toggle checked={grievEnabled} onChange={(c) => setGrievField('enabled', c)} />} />
          <div className="p-4 space-y-2">
            {GRIEVANCE_PLATFORMS.map(({ key, label, Icon }) => (
              <div key={key} className="flex items-center justify-between">
                <div className="flex items-center gap-2"><Icon className="h-3.5 w-3.5 text-gray-400" /><span className="text-xs text-gray-700">{label}</span></div>
                <div className="flex items-center gap-1.5">
                  <NumInput value={toHrs(ac.grievances?.[key])} onChange={(raw) => setGrievField(key, (raw === '' ? 0 : parseInt(raw)) * 60)} disabled={!grievEnabled} className="h-7 w-16 py-1" />
                  <span className="text-[10px] text-gray-400">hrs</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="flex justify-end">
        <button onClick={handleSave} disabled={saving} className="flex items-center gap-1.5 px-6 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save All Changes'}
        </button>
      </div>
    </div>
  );
};

export default ThresholdsManager;
