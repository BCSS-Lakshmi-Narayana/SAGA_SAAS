import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  ArrowLeft, Landmark, ShieldCheck, ExternalLink, Trash2,
  Users, MessageSquare, Bell, FileText, Hash, Activity,
  Settings2, Clock, AlertTriangle, CheckCircle2, RefreshCw,
  Globe, Edit3, Save, X, SlidersHorizontal, UserSquare2, CalendarDays, Gauge, Scale,
  Radar, Phone, Brain, Send, Share2, Newspaper, Database, KeyRound
} from 'lucide-react';
import ProfilesManager from '../components/ProfilesManager';
import CandidatesManager from '../components/CandidatesManager';
import BoothDataManager from '../components/BoothDataManager';
import KeywordsManager from '../components/KeywordsManager';
import EventsManager from '../components/EventsManager';
import GrievancesManager from '../components/GrievancesManager';
import ThresholdsManager from '../components/ThresholdsManager';
import RosterManager from '../components/RosterManager';
import AccessManager from '../components/AccessManager';
import TemplatesManager from '../components/TemplatesManager';
import PoliciesManager from '../components/PoliciesManager';
import PlatformsManager from '../components/PlatformsManager';
import TenantDatabaseCard from '../components/TenantDatabaseCard';
import TenantConfigCard from '../components/TenantConfigCard';
import TenantAccountCard from '../components/TenantAccountCard';
import BrandingManager from '../components/BrandingManager';
import TenantMapCard from '../components/TenantMapCard';
import SegmentVocabularyCard from '../components/SegmentVocabularyCard';
import TenantPromptsCard from '../components/TenantPromptsCard';
import { useRegisterRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

// Base domain each app's tenant subdomains live under (per deployment env).
const BASE_DOMAINS = {
  political: import.meta.env.VITE_POLITICAL_BASE_DOMAIN || 'saga.in',
  state: import.meta.env.VITE_STATE_BASE_DOMAIN || 'saga.in',
  police: import.meta.env.VITE_POLICE_BASE_DOMAIN || 'saga.in',
};
const PRODUCT_META = {
  political: { label: 'Political (Single)', icon: Landmark, badge: { background: '#ede7f6', color: '#5e35b1', borderColor: '#ce93d8' } },
  state: { label: 'Political (Multiple)', icon: Landmark, badge: { background: '#e0f2fe', color: '#075985', borderColor: '#7dd3fc' } },
  police: { label: 'Police', icon: ShieldCheck, badge: { background: '#fff3e0', color: '#ef6c00', borderColor: '#ffcc80' } },
};
const sanitizeSlug = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const SLUG_RE = /^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?$/;

const TABS = ['Overview', 'Config', 'Stats', 'Activity', 'Manage'];

const STATUS_STYLE = {
  active: { bg: '#e8f5e9', text: '#2e7d32', border: '#a5d6a7' },
  trial: { bg: '#e3f2fd', text: '#1565c0', border: '#90caf9' },
  suspended: { bg: '#fff3e0', text: '#ef6c00', border: '#ffcc80' },
  terminated: { bg: '#ffebee', text: '#c62828', border: '#ef9a9a' },
};

const TenantDetail = () => {
  const { tenantId, type } = useParams();
  const navigate = useNavigate();
  const [tenant, setTenant] = useState(null);
  const [stats, setStats] = useState(null);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('Overview');
  const [configTab, setConfigTab] = useState('configuration');
  const [statusLoading, setStatusLoading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [toast, setToast] = useState(null);
  const [moduleFilters, setModuleFilters] = useState({});   // { [moduleKey]: { ...filters } }
  const [loadingModule, setLoadingModule] = useState(null); // moduleKey currently refetching
  const [editingSlug, setEditingSlug] = useState(false);
  const [slugDraft, setSlugDraft] = useState('');
  const [slugSaving, setSlugSaving] = useState(false);

  const base = `${API_URL}/api/tenants/${tenantId}/${type}`;

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => { load(); }, [tenantId, type]);

  // Re-fetches /stats and then re-applies whichever per-module filters are on
  // screen. Filtering is server-side state held in `moduleFilters`, but the base
  // /stats call is unfiltered and replaces every module wholesale — so without
  // this second pass a refresh would repaint a filtered tile with all-platform
  // numbers while its <select> still reads the filter.
  const fetchStats = async (filters = {}) => {
    try {
      const r = await axios.get(`${base}/stats`, auth());
      if (!r.data?.ok) return;
      let next = r.data.stats;
      const active = Object.entries(filters).filter(
        ([, f]) => f && Object.values(f).some((v) => v && v !== 'all')
      );
      if (active.length > 0 && Array.isArray(next.modules)) {
        const results = await Promise.allSettled(active.map(([key, f]) =>
          axios.get(`${base}/stats`, { ...auth(), params: { only: key, ...f } })
        ));
        const byKey = {};
        results.forEach((res, i) => {
          const mod = res.status === 'fulfilled' && res.value.data?.ok && res.value.data.stats?.modules?.[0];
          if (mod) byKey[active[i][0]] = mod;
        });
        // Merged into ONE setStats: a two-step update would flash the unfiltered
        // numbers into the filtered tiles before correcting them.
        next = { ...next, modules: next.modules.map((m) => byKey[m.key] || m) };
      }
      setStats(next);
    } catch (_) { /* leave previous data in place */ }
  };

  const load = async (isRefresh = false) => {
    // A refresh keeps the tenant on screen instead of swapping it for the
    // skeleton at the bottom of this component (same pattern as Tenants.jsx and
    // Dashboard.jsx) — the operator is still reading the page it re-fetches.
    if (!isRefresh) setLoading(true);
    try {
      const d = await axios.get(base, auth());
      if (d.data.ok) setTenant(d.data.tenant);
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to load tenant';
      // The `error` branch replaces the whole page, which on a refresh would
      // blank the tenant already rendered — toast it instead.
      if (isRefresh) showToast(msg, 'error'); else setError(msg);
    } finally { if (!isRefresh) setLoading(false); }
    // Awaited, not fire-and-forget: the header stamps "Updated just now" as soon
    // as this resolves, so it must not resolve with numbers still in flight.
    await Promise.allSettled([
      fetchStats(moduleFilters),
      axios.get(`${base}/activity`, auth()).then((r) => r.data.ok && setActivity(r.data.activity || [])).catch(() => {}),
    ]);
  };

  // Registered below `load` rather than beside the effect above: `load` is a const,
  // so naming it any earlier in the body would hit its temporal dead zone.
  // moduleFilters is a dep because `load` closes over it — omit it and the header
  // would keep calling the first render's closure and refresh with no filters.
  useRegisterRefresh(() => load(true), [tenantId, type, moduleFilters]);

  // Re-slice ONLY one module when the operator changes its filter (server-side,
  // via the `only=<key>` fast path — keeps the numbers tenant-synced).
  const applyModuleFilter = async (key, next) => {
    setModuleFilters((prev) => ({ ...prev, [key]: next }));
    setLoadingModule(key);
    try {
      const r = await axios.get(`${base}/stats`, { ...auth(), params: { only: key, ...next } });
      const mod = r.data?.ok && r.data.stats?.modules?.[0];
      if (mod) {
        setStats((prev) => (prev && Array.isArray(prev.modules)
          ? { ...prev, modules: prev.modules.map((m) => (m.key === key ? mod : m)) }
          : prev));
      }
    } catch (_) { /* leave previous data in place */ }
    finally { setLoadingModule(null); }
  };

  const changeStatus = async (s) => {
    setStatusLoading(true);
    try {
      const r = await axios.put(`${base}/status`, { status: s }, auth());
      if (r.data.ok) { setTenant(r.data.tenant); showToast(`Status changed to ${s}`); }
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update status', 'error');
    } finally { setStatusLoading(false); }
  };

  const startEditSlug = () => { setSlugDraft(tenant.slug || ''); setEditingSlug(true); };

  const saveSlug = async () => {
    const s = sanitizeSlug(slugDraft);
    if (!SLUG_RE.test(s)) {
      showToast('Invalid subdomain — 3–40 lowercase letters, numbers, hyphens (no leading/trailing hyphen).', 'error');
      return;
    }
    if (s === tenant.slug) { setEditingSlug(false); return; }
    setSlugSaving(true);
    try {
      const r = await axios.put(base, { slug: s }, auth());
      if (r.data.ok) {
        setTenant((t) => ({ ...t, slug: r.data.tenant?.slug || s }));
        setEditingSlug(false);
        if (r.data.dns && !r.data.dns.ok) showToast(`Subdomain updated. ${r.data.dns.message}`, 'error');
        else showToast(`Subdomain updated — share the new URL with the client.${r.data.dns ? ` ${r.data.dns.message}` : ''}`);
      }
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update subdomain', 'error');
    } finally { setSlugSaving(false); }
  };

  const handleDelete = async () => {
    setDeleteLoading(true);
    try {
      const r = await axios.delete(`${base}?purge=true`, auth());
      // An alert, not a toast: this page is left at once and the message needs action.
      if (r.data.dns && !r.data.dns.ok) window.alert(`Tenant deleted. ${r.data.dns.message}`);
      if (r.data.ok) { navigate('/tenants'); }
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete tenant', 'error');
      setDeleteLoading(false);
      setDeleteConfirm(false);
    }
  };

  const baseDomain = BASE_DOMAINS[type] || 'saga.in';
  const ProductIcon = PRODUCT_META[type]?.icon || ShieldCheck;

  if (loading) {
    return (
      <div className="p-6 lg:p-8 space-y-5">
        <div className="h-40 bg-[#FFFAFA] rounded-2xl animate-pulse" />
        <div className="h-16 bg-[#FFFAFA] rounded-2xl animate-pulse" />
        <div className="h-72 bg-[#FFFAFA] rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 lg:p-8">
        <div className="p-5 bg-red-50 border border-red-100 rounded-2xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500 flex-shrink-0" />
          <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      </div>
    );
  }

  if (!tenant) return null;

  return (
    <div className="p-6 lg:p-8 space-y-6 relative">
      {/* Toast */}
      {toast && (
        <div className={`fixed top-6 right-6 z-50 flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium transition-all
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error'
            ? <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            : <CheckCircle2 className="h-4 w-4 flex-shrink-0" />}
          {toast.msg}
        </div>
      )}

      {/* Back */}
      <button onClick={() => navigate('/tenants')}
        className="flex items-center gap-2 text-sm text-gray-800 hover:text-gray-700 transition">
        <ArrowLeft className="h-4 w-4" /> Back to Tenants
      </button>

      {/* Hero card */}
      <div className="rounded-2xl overflow-hidden border border-gray-100">
        <div className="px-6 py-5 flex flex-wrap items-center justify-between gap-4"
          style={{ background: `linear-gradient(135deg, ${DEEP_BLUE} 0%, ${MED_BLUE} 100%)` }}>
          <div className="flex items-center gap-4">
            <div className="h-14 w-14 rounded-2xl ring-2 ring-white/20 flex items-center justify-center flex-shrink-0"
              style={{ background: 'rgba(255,255,255,0.12)' }}>
              <ProductIcon className="h-7 w-7 text-white" />
            </div>
            <div>
              <h1 className="text-xl lg:text-2xl font-bold text-white leading-tight">{tenant.name}</h1>
              {editingSlug ? (
                <div className="mt-1 flex items-center gap-1">
                  <input
                    autoFocus
                    value={slugDraft}
                    onChange={(e) => setSlugDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveSlug(); if (e.key === 'Escape') setEditingSlug(false); }}
                    className="px-2 py-0.5 rounded-md text-xs font-mono text-gray-800 bg-white/95 outline-none w-40"
                    placeholder="subdomain"
                  />
                  <span className="text-xs text-white/60 font-mono">.{baseDomain}</span>
                  <button onClick={saveSlug} disabled={slugSaving}
                    className="ml-1 p-1 rounded-md bg-white/15 hover:bg-white/25 text-white disabled:opacity-50" title="Save">
                    <Save className="h-3.5 w-3.5" />
                  </button>
                  <button onClick={() => setEditingSlug(false)} disabled={slugSaving}
                    className="p-1 rounded-md bg-white/15 hover:bg-white/25 text-white disabled:opacity-50" title="Cancel">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button onClick={startEditSlug}
                  className="mt-0.5 flex items-center gap-1.5 text-xs text-white/60 hover:text-white/90 font-medium transition group"
                  title="Edit subdomain">
                  <span className="font-mono">{tenant.slug}.{baseDomain}</span>
                  <Edit3 className="h-3 w-3 opacity-0 group-hover:opacity-100 transition" />
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {(() => {
              const st = STATUS_STYLE[tenant.status] || { bg: '#f5f5f5', text: '#616161', border: '#e0e0e0' };
              return (
                <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] font-bold tracking-wide"
                  style={{ background: st.bg, color: st.text, border: `1px solid ${st.border}` }}>
                  {(tenant.status || '—').toUpperCase()}
                </span>
              );
            })()}
            <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] font-bold border capitalize"
              style={PRODUCT_META[type]?.badge || PRODUCT_META.police.badge}>
              {PRODUCT_META[type]?.label || type}
            </span>
            <a href={`https://${tenant.slug}.${baseDomain}`} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold border border-white/20 text-white/70 hover:bg-white/10 transition">
              <ExternalLink className="h-3 w-3" /> Visit
            </a>
          </div>
        </div>

        {/* Meta strip */}
        <div className="px-6 py-3.5 grid grid-cols-2 lg:grid-cols-4 gap-4 text-sm bg-[#FFFAFA] border-t border-gray-100">
          <MetaCell label="Plan" value={<span className="capitalize">{tenant.plan || '—'}</span>} />
          <MetaCell label="Client Email" value={tenant.client_email || '—'} />
          <MetaCell label="Created" value={tenant.created_at ? new Date(tenant.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} />
          <MetaCell label="Tenant ID" value={<span className="font-mono text-[10px]">{tenant.id}</span>} />
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-gray-100">
        <nav className="-mb-px flex gap-1">
          {TABS.map((tab) => (
            <button key={tab} onClick={() => setActiveTab(tab)}
              className={`px-5 py-3 text-xs font-bold border-b-2 transition whitespace-nowrap uppercase tracking-widest
                ${activeTab === tab
                  ? 'text-[#E05F27] border-[#E05F27]'
                  : 'text-gray-400 border-transparent hover:text-gray-800 hover:border-gray-200'}`}>
              {tab}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab content */}
      {activeTab === 'Overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <InfoCard title="Branding">
            <Row label="App Name" value={tenant.branding?.app_name} />
            <Row label="Tagline" value={tenant.branding?.tagline} />
            <Row label="Primary Color" value={tenant.branding?.primary_color && (
              <span className="flex items-center gap-2">
                <span className="h-4 w-4 rounded border border-gray-200"
                  style={{ background: tenant.branding.primary_color }} />
                {tenant.branding.primary_color}
              </span>
            )} />
          </InfoCard>

          <InfoCard title="Onboarding State">
            <BoolRow label="Wizard Completed" value={tenant.onboarding?.wizard_completed} />
            <BoolRow label="Branding Set" value={tenant.onboarding?.branding_set} />
            <BoolRow label="First Login Done" value={tenant.onboarding?.first_login_done} />
          </InfoCard>

          {tenant.feature_flags && Object.keys(tenant.feature_flags).length > 0 && (
            <InfoCard title="Feature Flags">
              <div className="flex flex-wrap gap-2">
                {Object.entries(tenant.feature_flags).map(([k, on]) => (
                  <span key={k}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${on ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-gray-50 text-gray-800 border-gray-200'}`}>
                    {k.replace('enable_', '').replace(/_/g, ' ')}
                  </span>
                ))}
              </div>
            </InfoCard>
          )}
        </div>
      )}

      {activeTab === 'Config' && (
        <div className="space-y-6">
          {/* Config submodule navigation */}
          <div className="flex items-center gap-2 flex-wrap">
            {[
              { key: 'configuration', label: 'Configuration', icon: SlidersHorizontal },
              // Candidate management is the STATE product's core (party candidates + geo).
              ...(type === 'state' ? [{ key: 'candidates', label: 'Candidates', icon: UserSquare2 }] : []),
              // Booth-level ECI rolls, keyed by constituency rather than by
              // candidate — so political tenants get this too, not just state.
              ...(['state', 'political'].includes(type)
                ? [{ key: 'booth-rolls', label: 'Booth Rolls', icon: Database }] : []),
              { key: 'profiles', label: 'Profiles', icon: UserSquare2 },
              { key: 'keywords', label: 'Keywords', icon: Hash },
              // The stance roster — the entities sentiment analysis recognises, and each
              // one's camp. Political-state saga only; police has no stance pipeline.
              ...(['state', 'political'].includes(type)
                ? [{ key: 'roster', label: 'Stance Roster', icon: Users }] : []),
              { key: 'events', label: 'Events', icon: CalendarDays },
              { key: 'grievances', label: 'Grievances', icon: MessageSquare },
              { key: 'thresholds', label: 'Thresholds', icon: Gauge },
              { key: 'platforms', label: 'BluGate Keys', icon: KeyRound },
              ...(['state', 'political'].includes(type)
                ? [{ key: 'database', label: 'Database', icon: Database }] : []),
              { key: 'access', label: 'Access', icon: ShieldCheck },
              // Report templates + Policy Manager are police-saga features.
              ...(type === 'police' ? [{ key: 'templates', label: 'Report Templates', icon: FileText }] : []),
              ...(type === 'police' ? [{ key: 'policies', label: 'Policy Manager', icon: Scale }] : []),
              // AI Prompts tab for BOTH sagas (police = classification only; political = classification + sentiment).
              { key: 'prompts', label: 'AI Classification', icon: MessageSquare },
            ].map(({ key, label, icon: Icon }) => {
              const active = configTab === key;
              return (
                <button key={key} onClick={() => setConfigTab(key)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold border transition
                    ${active ? 'bg-[#033A66] text-white border-[#033A66]' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              );
            })}
          </div>

          {configTab === 'configuration' && (
            <div className="space-y-6">
              <TenantAccountCard tenant={tenant} apiBase={base} onSaved={load} showToast={showToast} />
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <TenantConfigCard tenant={tenant} type={type} apiBase={base} onSaved={load} showToast={showToast} />

              <InfoCard title="Trial & Billing">
                <Row label="Plan" value={<span className="capitalize">{tenant.plan}</span>} />
                <Row label="Status" value={<span className="capitalize">{tenant.status}</span>} />
                {tenant.trial_ends_at && (
                  <Row label="Trial Ends" value={new Date(tenant.trial_ends_at).toLocaleDateString('en-IN')} />
                )}
              </InfoCard>
              </div>
              {type === 'political' && (
                <TenantMapCard tenant={tenant} type={type} onSaved={load} showToast={showToast} />
              )}
              {/* Also for 'state': a whole-state tenant has the most assembly
                  segments of anybody, so it needs this most — unlike the map
                  card above, which assigns a single seat. */}
              {(type === 'political' || type === 'state') && (
                <SegmentVocabularyCard tenant={tenant} type={type} showToast={showToast} />
              )}
              {/* AI Prompts moved to its own "AI Prompts" sub-tab (see below). */}
              <BrandingManager tenant={tenant} type={type} apiBase={base} onSaved={load} showToast={showToast} />
            </div>
          )}

          {configTab === 'candidates' && type === 'state' && (
            <CandidatesManager tenantId={tenant.id} type={type}
              stateSlug={tenant?.state_config?.state_slug}
              stateName={tenant?.state_config?.state} />
          )}

          {configTab === 'booth-rolls' && ['state', 'political'].includes(type) && (
            <BoothDataManager tenantId={tenant.id} type={type} />
          )}

          {configTab === 'profiles' && (
            <ProfilesManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'keywords' && (
            <KeywordsManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'roster' && ['state', 'political'].includes(type) && (
            <RosterManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'events' && (
            <EventsManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'grievances' && (
            <GrievancesManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'thresholds' && (
            <ThresholdsManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'platforms' && (
            <PlatformsManager tenantId={tenant.id} type={type} />
          )}

          {configTab === 'database' && (
            <TenantDatabaseCard apiBase={base} showToast={showToast} />
          )}

          {configTab === 'access' && (
            <AccessManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'templates' && type === 'police' && (
            <TemplatesManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'policies' && type === 'police' && (
            <PoliciesManager tenantId={tenant.id} type={type} tenant={tenant} />
          )}

          {configTab === 'prompts' && (
            <TenantPromptsCard tenant={tenant} type={type} apiBase={base} onSaved={load} showToast={showToast} />
          )}
        </div>
      )}

      {activeTab === 'Stats' && (
        <div>
          {!stats ? (
            <div className="flex items-center justify-center py-16 gap-3 text-gray-800">
              <RefreshCw className="h-5 w-5 animate-spin" />
              <span className="text-sm font-medium">Loading stats…</span>
            </div>
          ) : (
            <StatsView
              stats={stats}
              moduleFilters={moduleFilters}
              onModuleFilter={applyModuleFilter}
              loadingModule={loadingModule}
              onRefresh={() => fetchStats(moduleFilters)}
            />
          )}
        </div>
      )}

      {activeTab === 'Activity' && (
        <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 overflow-hidden">
          <div className="flex items-center gap-2 px-6 py-4 border-b border-gray-100 bg-white">
            <div className="h-8 w-8 rounded-xl flex items-center justify-center" style={{ background: `${DEEP_BLUE}12` }}>
              <Clock className="h-4 w-4" style={{ color: DEEP_BLUE }} />
            </div>
            <h2 className="font-bold text-gray-800 text-sm">Recent Activity</h2>
          </div>
          {activity.length === 0 ? (
            <div className="py-16 text-center">
              <Clock className="h-8 w-8 text-gray-300 mx-auto mb-2" />
              <p className="text-sm text-gray-800 font-medium">No activity recorded yet.</p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-50">
              {activity.map((a, i) => (
                <li key={i} className="flex items-start gap-4 px-6 py-4">
                  <span className="mt-1.5 h-2 w-2 rounded-full flex-shrink-0" style={{ background: ORANGE }} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-gray-800 font-bold">
                      {a.action || a.event || a.type || 'Activity'}
                      {a.resource && <span className="text-gray-400 font-normal"> · {a.resource}</span>}
                    </p>
                    {a.user_email && <p className="text-[11px] text-gray-400 font-medium">{a.user_email}</p>}
                  </div>
                  <p className="text-[11px] text-gray-400 flex-shrink-0 whitespace-nowrap font-medium">
                    {(a.created_at || a.timestamp)
                      ? new Date(a.created_at || a.timestamp).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                      : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {activeTab === 'Manage' && (
        <div className="space-y-6">
          {/* Status control */}
          <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
            <h2 className="font-bold text-gray-800 mb-1">Tenant Status</h2>
            <p className="text-xs text-gray-800 mb-5 font-medium">Change the operational status of this tenant.</p>
            <div className="flex flex-wrap gap-3">
              {[
                { s: 'active', label: 'Set Active', cls: 'bg-emerald-50 text-emerald-700 border-emerald-100 hover:bg-emerald-100' },
                { s: 'trial', label: 'Set Trial', cls: 'bg-blue-50 text-blue-700 border-blue-100 hover:bg-blue-100' },
                { s: 'suspended', label: 'Suspend', cls: 'bg-amber-50 text-amber-700 border-amber-100 hover:bg-amber-100' },
                { s: 'terminated', label: 'Terminate', cls: 'bg-red-50 text-red-700 border-red-100 hover:bg-red-100' },
              ].map(({ s, label, cls }) => (
                <button key={s} onClick={() => changeStatus(s)}
                  disabled={statusLoading || tenant.status === s}
                  className={`px-5 py-2.5 rounded-xl text-xs font-bold border transition disabled:opacity-40 disabled:cursor-not-allowed ${tenant.status === s ? 'ring-2 ring-offset-1' : ''} ${cls}`}>
                  {statusLoading && tenant.status !== s ? '' : label}
                  {tenant.status === s && ' (current)'}
                </button>
              ))}
            </div>
          </div>

          {/* Danger zone */}
          <div className="bg-[#FFFAFA] rounded-2xl border border-red-100 p-6">
            <div className="flex items-center gap-2 mb-1">
              <AlertTriangle className="h-5 w-5 text-red-500" />
              <h2 className="font-bold text-red-600">Danger Zone</h2>
            </div>
            <p className="text-xs text-gray-800 mb-5 font-medium">
              Permanently deletes this tenant and purges all associated data. This action cannot be undone.
            </p>

            {!deleteConfirm ? (
              <button onClick={() => setDeleteConfirm(true)}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold text-white bg-red-500 hover:bg-red-600 transition">
                <Trash2 className="h-3.5 w-3.5" /> Delete & Purge Tenant
              </button>
            ) : (
              <div className="bg-red-50 border border-red-100 rounded-2xl p-5">
                <p className="text-xs font-bold text-red-700 mb-4">
                  Are you absolutely sure? This will permanently delete <strong>{tenant.name}</strong> and all its data.
                </p>
                <div className="flex gap-3">
                  <button onClick={handleDelete} disabled={deleteLoading}
                    className="flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-bold text-white bg-red-500 hover:bg-red-600 transition disabled:opacity-60">
                    {deleteLoading
                      ? <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Deleting…</>
                      : <><Trash2 className="h-3.5 w-3.5" /> Yes, Delete Permanently</>}
                  </button>
                  <button onClick={() => setDeleteConfirm(false)} disabled={deleteLoading}
                    className="flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-bold text-gray-800 border border-gray-200 hover:bg-gray-100 transition disabled:opacity-60">
                    <X className="h-3.5 w-3.5" /> Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// Maps a module's `icon` string (set by the backend tenantStatsService) to a
// lucide icon + accent colour. Falls back to a neutral activity icon.
const MODULE_ICONS = {
  alert: { icon: Bell, color: ORANGE },
  radar: { icon: Radar, color: '#0ea5e9' },
  users: { icon: Users, color: DEEP_BLUE },
  message: { icon: MessageSquare, color: MED_BLUE },
  newspaper: { icon: Newspaper, color: '#7c3aed' },
  calendar: { icon: CalendarDays, color: '#0891b2' },
  phone: { icon: Phone, color: '#dc2626' },
  brain: { icon: Brain, color: '#db2777' },
  share: { icon: Share2, color: '#2563eb' },
  file: { icon: FileText, color: '#16a34a' },
  send: { icon: Send, color: '#0284c7' },
  scale: { icon: Scale, color: '#9333ea' },
  history: { icon: Clock, color: '#6b7280' },
};

const fmtNum = (n) => (Number(n) || 0).toLocaleString('en-IN');

// Coloured bar list for a single breakdown distribution.
const BreakdownBlock = ({ title, items, color }) => {
  if (!items || items.length === 0) return null;
  const max = Math.max(...items.map((i) => Number(i.value) || 0), 1);
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">{title}</p>
      <div className="space-y-1.5">
        {items.map((it) => (
          <div key={it.label} className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-gray-700 w-28 truncate capitalize" title={it.label}>
              {String(it.label).replace(/_/g, ' ')}
            </span>
            <div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden">
              <div className="h-full rounded-full" style={{ width: `${((Number(it.value) || 0) / max) * 100}%`, background: color }} />
            </div>
            <span className="text-[11px] font-bold text-gray-800 w-12 text-right tabular-nums">{fmtNum(it.value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

// A matrix table (e.g. Alerts: rows = sentiment, columns = Total + statuses).
const StatTable = ({ table, color }) => {
  if (!table || !table.rows || table.rows.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">{table.title}</p>
      <div className="overflow-x-auto rounded-lg border border-gray-200">
        <table className="w-full text-[11px] border-collapse">
          <thead>
            <tr className="bg-gray-50">
              <th className="text-left px-2 py-1.5 font-bold text-gray-600 border border-gray-200 whitespace-nowrap">{table.rowHeader || ''}</th>
              {table.columns.map((c) => (
                <th key={c} className="text-center px-1.5 py-1.5 font-bold text-gray-600 border border-gray-200 leading-tight">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.label} className={r.total ? 'bg-gray-50 font-bold' : ''}>
                <td className="px-2 py-1 font-semibold text-gray-800 border border-gray-200 whitespace-nowrap">
                  {!r.total && <span className="h-1.5 w-1.5 rounded-full inline-block mr-1.5 align-middle" style={{ background: color }} />}
                  {r.label}
                </td>
                {r.values.map((v, i) => (
                  <td key={i} className="px-1.5 py-1 text-center tabular-nums text-gray-700 border border-gray-200">
                    {fmtNum(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// Plain chip list (e.g. an event's configured keywords) — no metrics.
const ChipList = ({ title, items, color }) => {
  if (!items || items.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map((it, i) => (
          <span key={`${it}-${i}`} className="text-[11px] font-semibold px-2.5 py-1 rounded-full border"
            style={{ color, borderColor: `${color}40`, background: `${color}10` }}>
            {it}
          </span>
        ))}
      </div>
    </div>
  );
};

// Compact <select> used by the Alerts filter bar.
const FilterSelect = ({ value, onChange, options }) => (
  <select
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className="text-[11px] font-bold text-gray-700 bg-white border border-gray-200 rounded-lg pl-2.5 pr-6 py-1.5 outline-none focus:border-[#2E6893] cursor-pointer max-w-[200px] truncate"
  >
    {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
  </select>
);

// One module section: headline total + filter bar + cards + tables + breakdown bars.
// Filters are data-driven: the backend sends `m.filterControls = [{ key, options }]`
// and a fast-path refetch (`only=<moduleKey>`) re-slices just this module.
const StatModule = ({ module: m, filters, onFilter, loading, wide = false }) => {
  const meta = MODULE_ICONS[m.icon] || { icon: Activity, color: '#6b7280' };
  const Icon = meta.icon;
  // Pack status tiles densely so a 5-card set (e.g. Alerts) sits on ONE uniform
  // row instead of 4+1; grid cells are equal-size by default.
  const cardGrid = 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-5';
  const barGrid = wide ? 'md:grid-cols-2' : 'grid-cols-1';
  const tables = (m.tables || []).filter((t) => t.rows && t.rows.length);
  const breakdowns = (m.breakdowns || []).filter((b) => b.items && b.items.length);
  const lists = (m.lists || []).filter((l) => l.items && l.items.length);
  const controls = (m.filterable && onFilter && Array.isArray(m.filterControls)) ? m.filterControls : [];
  const cur = filters || {};
  const anyFilter = controls.some((c) => (cur[c.key] || 'all') !== 'all');
  const clearAll = () => onFilter(Object.fromEntries(controls.map((c) => [c.key, 'all'])));

  return (
    <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-5 flex flex-col lg:h-[300px]">
      <div className="flex items-center gap-3 mb-3 pb-3 border-b border-gray-100 shrink-0">
        <div className="h-8 w-8 rounded-xl flex items-center justify-center" style={{ background: `${meta.color}14` }}>
          <Icon className="h-4 w-4" style={{ color: meta.color }} />
        </div>
        <h3 className="font-bold text-gray-800 text-sm">{m.label}</h3>
        {controls.length > 0 && (
          <div className="flex items-center gap-2 ml-2 flex-wrap">
            {controls.map((c) => (
              <FilterSelect
                key={c.key}
                value={cur[c.key] || 'all'}
                onChange={(v) => onFilter({ ...cur, [c.key]: v })}
                options={c.options || []}
              />
            ))}
            {anyFilter && (
              <button onClick={clearAll}
                className="text-[11px] font-bold text-gray-400 hover:text-gray-700" title="Clear filters">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin text-gray-400" />}
          </div>
        )}
        <span className="ml-auto text-2xl font-bold text-gray-800 tracking-tight tabular-nums">{fmtNum(m.total)}</span>
      </div>

      <div className={`flex-1 min-h-0 overflow-y-auto -mr-1 pr-1 ${loading ? 'opacity-50' : ''} transition-opacity`}>
        {m.cards && m.cards.length > 0 && (
          <div className={`grid ${cardGrid} gap-2 mb-3`}>
            {m.cards.map((c) => (
              <div key={c.label} className="rounded-lg border border-gray-100 bg-white px-2.5 py-1.5">
                <p className="text-[9px] font-bold text-gray-500 uppercase tracking-wide leading-tight" title={c.label}>{c.label}</p>
                <p className="text-base font-bold text-gray-800 mt-0.5 tabular-nums">{fmtNum(c.value)}</p>
              </div>
            ))}
          </div>
        )}

        {tables.length > 0 && breakdowns.length > 0 ? (
          // table on the left, distribution bars on the right
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-4">
            <div className="space-y-4">
              {tables.map((t) => <StatTable key={t.title} table={t} color={meta.color} />)}
            </div>
            <div className="space-y-4 self-start">
              {breakdowns.map((b) => (
                <BreakdownBlock key={b.title} title={b.title} items={b.items} color={meta.color} />
              ))}
            </div>
          </div>
        ) : tables.length > 0 ? (
          // table only → span the full tile width
          <div className="space-y-4">
            {tables.map((t) => <StatTable key={t.title} table={t} color={meta.color} />)}
          </div>
        ) : breakdowns.length > 0 && (
          <div className={`grid ${barGrid} gap-x-8 gap-y-4`}>
            {breakdowns.map((b) => (
              <BreakdownBlock key={b.title} title={b.title} items={b.items} color={meta.color} />
            ))}
          </div>
        )}

        {lists.length > 0 && (
          <div className="space-y-4 mt-4">
            {lists.map((l) => <ChipList key={l.title} title={l.title} items={l.items} color={meta.color} />)}
          </div>
        )}
      </div>
    </div>
  );
};

// Full Stats tab: KPI summary strip + every module section. Handles both the
// new module-wise shape and the legacy flat { key: count } shape (back-compat).
const StatsView = ({ stats, onRefresh, moduleFilters = {}, onModuleFilter, loadingModule }) => {
  const isModular = stats && Array.isArray(stats.modules);

  if (!isModular) {
    const entries = Object.entries(stats || {});
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        {entries.map(([k, v]) => (
          <div key={k} className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-5">
            <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest capitalize">{k}</span>
            <p className="text-3xl font-bold text-gray-800 tracking-tight mt-2">{fmtNum(v)}</p>
          </div>
        ))}
      </div>
    );
  }

  const summaryItems = [
    { label: 'Total Records', value: stats.summary?.total_records, icon: Database, color: DEEP_BLUE },
    { label: 'Alerts', value: stats.summary?.alerts, icon: Bell, color: ORANGE },
    { label: 'Content', value: stats.summary?.content, icon: FileText, color: '#0ea5e9' },
    { label: 'Users', value: stats.summary?.users, icon: Users, color: MED_BLUE },
    { label: 'Grievances', value: stats.summary?.grievances, icon: MessageSquare, color: '#16a34a' },
    stats.summary?.news != null
      ? { label: 'News', value: stats.summary?.news, icon: Newspaper, color: '#7c3aed' }
      : { label: 'Dial 100', value: stats.summary?.incidents, icon: Phone, color: '#dc2626' },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {summaryItems.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="h-7 w-7 rounded-lg flex items-center justify-center" style={{ background: `${s.color}14` }}>
                  <Icon className="h-3.5 w-3.5" style={{ color: s.color }} />
                </div>
                <span className="text-[9px] font-bold text-gray-500 uppercase tracking-widest truncate">{s.label}</span>
              </div>
              <p className="text-2xl font-bold text-gray-800 tracking-tight tabular-nums">{fmtNum(s.value)}</p>
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between px-1">
        <p className="text-[11px] text-gray-400 font-medium">
          {stats.generated_at ? `Updated ${new Date(stats.generated_at).toLocaleString('en-IN')}` : ''}
        </p>
        <button onClick={onRefresh} className="flex items-center gap-1.5 text-[11px] font-bold text-[#033A66] hover:underline">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start grid-flow-row-dense">
        {stats.modules.map((m) => (
          <div key={m.key} className={m.wide ? 'lg:col-span-2' : ''}>
            <StatModule
              module={m}
              wide={!!m.wide}
              filters={moduleFilters[m.key]}
              onFilter={onModuleFilter ? (next) => onModuleFilter(m.key, next) : undefined}
              loading={loadingModule === m.key}
            />
          </div>
        ))}
      </div>
    </div>
  );
};

const MetaCell = ({ label, value }) => (
  <div>
    <p className="text-[10px] text-gray-800 font-bold uppercase tracking-widest">{label}</p>
    <p className="text-sm font-bold text-gray-800 mt-0.5 break-all">{value}</p>
  </div>
);

const InfoCard = ({ title, children }) => (
  <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
    <h2 className="font-bold text-gray-800 text-sm mb-4 pb-3 border-b border-gray-100">{title}</h2>
    <dl className="space-y-3">{children}</dl>
  </div>
);

const Row = ({ label, value }) => (
  <div className="flex items-start justify-between gap-4 text-sm">
    <dt className="text-gray-800 font-bold flex-shrink-0 text-xs uppercase tracking-wider">{label}</dt>
    <dd className="font-bold text-gray-800 text-right">{value || '—'}</dd>
  </div>
);

const BoolRow = ({ label, value }) => (
  <div className="flex items-center justify-between gap-4 text-sm">
    <dt className="text-gray-800 font-bold text-xs uppercase tracking-wider">{label}</dt>
    <dd>
      {value
        ? <CheckCircle2 className="h-4 w-4 text-emerald-500" />
        : <span className="h-4 w-4 rounded-full bg-gray-100 inline-block" />}
    </dd>
  </div>
);

export default TenantDetail;
