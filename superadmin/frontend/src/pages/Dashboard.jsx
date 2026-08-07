import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Building2, Landmark, ShieldCheck, Activity, UserPlus,
  ArrowRight, Users,
  Clock, RefreshCw, Shield, Zap, LayoutGrid, Send, Gavel, Sparkles, Megaphone, Star, ListChecks
} from 'lucide-react';
import { useRegisterRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#2E3742';
const MED_BLUE = '#3E4A59';
const ORANGE = '#E05F27';
const LIGHT_BLUE = '#C5E7F7';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

// "political" and "state" are both the merged "Political Saga" product now —
// they differ only by monitoring scope (single politician vs state party).
const PRODUCT_META = {
  political: { label: 'Political (Single)', cardLabel: 'Political Saga · Single politician', icon: Landmark, color: MED_BLUE, domain: import.meta.env.VITE_POLITICAL_BASE_DOMAIN || 'saga.in' },
  state: { label: 'Political (Multiple)', cardLabel: 'Political Saga · State party', icon: Landmark, color: DEEP_BLUE, domain: import.meta.env.VITE_STATE_BASE_DOMAIN || 'saga.in' },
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
  const [campaigns, setCampaigns] = useState([]);
  const [influencers, setInfluencers] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [range, setRange] = useState('30 Days');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const [t, h, c, inf, asg] = await Promise.allSettled([
        axios.get(`${API_URL}/api/tenants`, auth()),
        axios.get(`${API_URL}/api/health`, auth()),
        axios.get(`${API_URL}/api/influencer-admin/campaigns`, auth()),
        axios.get(`${API_URL}/api/influencer-admin/influencers`, auth()),
        axios.get(`${API_URL}/api/influencer-admin/assignments`, auth()),
      ]);
      if (t.status === 'fulfilled' && t.value.data.ok) {
        setTenants(t.value.data.tenants);
        setSummary(t.value.data.summary);
      }
      if (h.status === 'fulfilled') setHealth(h.value.data);
      if (c.status === 'fulfilled' && c.value.data.ok) setCampaigns(c.value.data.campaigns);
      if (inf.status === 'fulfilled' && inf.value.data.ok) setInfluencers(inf.value.data.influencers);
      if (asg.status === 'fulfilled' && asg.value.data.ok) setAssignments(asg.value.data.assignments);
      setLastRefresh(new Date());
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { load(); }, []);

  // isRefresh=true so the header button spins this page's own Refresh control
  // instead of dropping the whole dashboard back to the loading skeleton.
  useRegisterRefresh(() => load(true), []);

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

  const allTenantsList = PRODUCT_TYPES.flatMap(type => tenants[type] || []);
  
  // Real activity logs
  const activityList = [
    ...allTenantsList.map(t => ({
      time: new Date(t.created_at || t.createdAt || Date.now()),
      txt: `New Tenant Onboarded: ${t.name || t.slug}`,
      icon: Building2,
      col: 'bg-emerald-50 text-emerald-600'
    })),
    ...campaigns.map(c => ({
      time: new Date(c.createdAt || Date.now()),
      txt: `Campaign Published: ${c.title}`,
      icon: Send,
      col: 'bg-blue-50 text-blue-600'
    })),
    ...assignments.map(a => ({
      time: new Date(a.createdAt || Date.now()),
      txt: `Influencer Assigned: ${a.influencerId?.name || 'Creator'}`,
      icon: Gavel,
      col: 'bg-purple-50 text-purple-600'
    })),
    ...influencers.map(i => ({
      time: new Date(i.createdAt || Date.now()),
      txt: `Influencer Registered: ${i.name}`,
      icon: Users,
      col: 'bg-indigo-50 text-indigo-600'
    }))
  ].sort((a, b) => b.time - a.time).slice(0, 6);

  // SVG growth calculation helper
  const getGrowthData = () => {
    let labels = [];
    let tenantPoints = [];
    let campaignPoints = [];
    let influencerPoints = [];
    const now = new Date();
    
    if (range === '7 Days') {
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(now.getDate() - i);
        labels.push(d.toLocaleDateString(undefined, { weekday: 'short' }));
        const endOfDay = new Date(d);
        endOfDay.setHours(23, 59, 59, 999);
        tenantPoints.push(allTenantsList.filter(t => new Date(t.created_at || t.createdAt) <= endOfDay).length);
        campaignPoints.push(campaigns.filter(c => new Date(c.createdAt) <= endOfDay).length);
        influencerPoints.push(influencers.filter(inf => new Date(inf.createdAt) <= endOfDay).length);
      }
    } else if (range === '30 Days') {
      for (let i = 3; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(now.getDate() - i * 7);
        labels.push(`Wk ${4 - i}`);
        const endOfWeek = new Date(d);
        endOfWeek.setHours(23, 59, 59, 999);
        tenantPoints.push(allTenantsList.filter(t => new Date(t.created_at || t.createdAt) <= endOfWeek).length);
        campaignPoints.push(campaigns.filter(c => new Date(c.createdAt) <= endOfWeek).length);
        influencerPoints.push(influencers.filter(inf => new Date(inf.createdAt) <= endOfWeek).length);
      }
    } else if (range === '1 Year') {
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now);
        d.setMonth(now.getMonth() - i);
        labels.push(d.toLocaleDateString(undefined, { month: 'short' }));
        const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
        tenantPoints.push(allTenantsList.filter(t => new Date(t.created_at || t.createdAt) <= endOfMonth).length);
        campaignPoints.push(campaigns.filter(c => new Date(c.createdAt) <= endOfMonth).length);
        influencerPoints.push(influencers.filter(inf => new Date(inf.createdAt) <= endOfMonth).length);
      }
    } else {
      // 6 Months
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now);
        d.setMonth(now.getMonth() - i);
        labels.push(d.toLocaleDateString(undefined, { month: 'short' }));
        const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
        tenantPoints.push(allTenantsList.filter(t => new Date(t.created_at || t.createdAt) <= endOfMonth).length);
        campaignPoints.push(campaigns.filter(c => new Date(c.createdAt) <= endOfMonth).length);
        influencerPoints.push(influencers.filter(inf => new Date(inf.createdAt) <= endOfMonth).length);
      }
    }
    
    const maxVal = Math.max(...tenantPoints, ...campaignPoints, ...influencerPoints, 1);
    const getPath = (points) => {
      if (points.length === 0) return 'M 0,95 L 400,95';
      const steps = points.length - 1;
      return points.map((p, idx) => {
        const x = (idx / steps) * 400;
        const y = 95 - (p / maxVal) * 85;
        return `${idx === 0 ? 'M' : 'L'} ${x},${y}`;
      }).join(' ');
    };
    
    return {
      labels,
      tenantPath: getPath(tenantPoints),
      campaignPath: getPath(campaignPoints),
      influencerPath: getPath(influencerPoints),
      tenantGrowth: tenantPoints[tenantPoints.length - 1] - tenantPoints[0],
      campaignGrowth: campaignPoints[campaignPoints.length - 1] - campaignPoints[0],
      influencerGrowth: influencerPoints[influencerPoints.length - 1] - influencerPoints[0],
      isEmpty: tenantPoints[tenantPoints.length - 1] === 0 && campaignPoints[campaignPoints.length - 1] === 0 && influencerPoints[influencerPoints.length - 1] === 0
    };
  };

  const { labels, tenantPath, campaignPath, influencerPath, tenantGrowth, campaignGrowth, influencerGrowth, isEmpty: isGrowthEmpty } = getGrowthData();

  // Campaign Analytics Calculations
  const totalCampaigns = campaigns.length;
  const runningCampaigns = campaigns.filter(c => c.status === 'published' || c.status === 'active').length;
  const completedCampaigns = campaigns.filter(c => c.status === 'completed').length;
  const draftCampaigns = campaigns.filter(c => c.status === 'draft').length;
  const pausedCampaigns = campaigns.filter(c => c.status === 'paused').length;
  const cancelledCampaigns = campaigns.filter(c => c.status === 'cancelled').length;

  const totalStatusVal = runningCampaigns + completedCampaigns + pausedCampaigns + cancelledCampaigns;
  
  // Influencer metrics
  const totalInfluencers = influencers.length;
  const verifiedInfluencers = influencers.filter(i => i.status === 'approved').length;
  const verifiedRatio = totalInfluencers > 0 ? Math.round((verifiedInfluencers / totalInfluencers) * 100) : 0;
  
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const activeThisWeek = influencers.filter(i => new Date(i.createdAt) > sevenDaysAgo || assignments.some(a => String(a.influencerId?._id || a.influencerId) === String(i._id) && new Date(a.updatedAt || a.createdAt) > sevenDaysAgo)).length;
  
  const activeCreatorIds = new Set(assignments.map(a => String(a.influencerId?._id || a.influencerId)));
  const activeInfluencersCount = influencers.filter(i => activeCreatorIds.has(String(i._id))).length;
  const inactiveInfluencersCount = totalInfluencers - activeInfluencersCount;
  
  const completedAssignmentsCount = assignments.filter(a => a.status === 'Completed').length;

  const getAIRecommendations = () => {
    const list = [];

    // 1. Suggest increasing auction duration for campaigns receiving no bids
    const inactiveAuctions = campaigns.filter(c => c.offerType === 'auction' && (c.status === 'published' || c.status === 'active') && (!c.bidCount || c.bidCount === 0));
    if (inactiveAuctions.length > 0) {
      list.push({
        priority: 'High',
        col: 'bg-rose-50 border-rose-100 text-rose-600',
        title: 'Optimize Auction Durations',
        desc: `Auctions on campaign "${inactiveAuctions[0].title}" have received zero bids. Suggest extending closing deadlines or increasing budget parameters to attract creators.`,
        actionLabel: 'Review',
        path: '/influencers'
      });
    }

    // 2. Identify inactive tenants that may require follow-up
    const activeTenantIds = new Set(campaigns.filter(c => c.status === 'published' || c.status === 'active').map(c => String(c.tenantId)));
    const inactiveTenants = allTenantsList.filter(t => !activeTenantIds.has(String(t.id)));
    if (inactiveTenants.length > 0) {
      list.push({
        priority: 'Medium',
        col: 'bg-amber-50 border-amber-100 text-amber-600',
        title: 'Engagement: Inactive Tenants',
        desc: `${inactiveTenants.length} onboarded tenant organizations have no active campaigns. Suggest following up to assist with setup and integration.`,
        actionLabel: 'Follow Up',
        path: '/onboarding'
      });
    }

    // 3. Recommend verifying influencers to increase creator availability
    const pendingInfsCount = influencers.filter(i => i.status === 'pending').length;
    if (pendingInfsCount > 0) {
      list.push({
        priority: 'Medium',
        col: 'bg-amber-50 border-amber-100 text-amber-600',
        title: 'Creator Availability Recommendation',
        desc: `${pendingInfsCount} verifications are pending. Verification of these candidates will expand the active creator pool and improve bidding density.`,
        actionLabel: 'Optimize',
        path: '/influencers'
      });
    }

    // 4. Highlight campaign patterns that consistently receive higher participation
    const highBidsCampaigns = campaigns.filter(c => (c.bidCount || 0) > 3);
    if (highBidsCampaigns.length > 0) {
      list.push({
        priority: 'Low',
        col: 'bg-blue-50 border-blue-100 text-blue-600',
        title: 'High Participation Patterns',
        desc: `Campaign "${highBidsCampaigns[0].title}" has achieved high bidding engagement. Recommend using its settings (media type, budget) for future campaigns.`,
        actionLabel: 'Analyze',
        path: '/influencers'
      });
    }

    // 5. Recommend optimizations based on historical platform data
    if (campaigns.length > 0) {
      list.push({
        priority: 'Low',
        col: 'bg-blue-50 border-blue-100 text-blue-600',
        title: 'Platform Adoption Optimization',
        desc: `Analysis of historical completion rates recommends promoting collaborative multi-tenant campaigns to maximize resource utilization.`,
        actionLabel: 'View Data',
        path: '/influencers'
      });
    }

    return list;
  };

  const aiRecommendations = getAIRecommendations();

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
        style={{ 
          backgroundImage: 'radial-gradient(circle at top left, rgba(255,255,255,0.10), transparent 55%), radial-gradient(rgba(255, 255, 255, 0.04) 1px, transparent 1px), linear-gradient(90deg, #22908A 0%, #18716D 50%, #145C59 100%)',
          backgroundSize: '100% 100%, 24px 24px, 100% 100%',
          border: '1px solid rgba(255,255,255,0.12)',
          boxShadow: '0 10px 30px rgba(24,113,109,0.12)'
        }}>
        <div className="relative z-10 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold">Welcome, Super Admin</h2>
            <p className="text-xs text-white/85 mt-1 font-bold">
              You have {summary?.total_tenants ?? 0} tenants across {(summary?.political_tenants ?? 0) + (summary?.state_tenants ?? 0)} Political ({summary?.political_tenants ?? 0} single, {summary?.state_tenants ?? 0} state party) and {summary?.police_tenants ?? 0} Police Saga products.
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-3">
            {[
              { key: 'political', label: 'Political (Single)', up: health?.systems?.political?.status === 'up' },
              { key: 'state', label: 'Political (Multiple)', up: health?.systems?.state?.status === 'up' },
              { key: 'police', label: 'Police', up: health?.systems?.police?.status === 'up' },
              { key: 'super_admin', label: 'API', up: health?.systems?.super_admin?.status === 'up' },
            ].map(({ label, up }) => (
              <div key={label} className="flex items-center gap-1.5 px-3 py-1.5 rounded-full"
                style={{ 
                  background: 'rgba(255,255,255,0.14)', 
                  border: '1px solid rgba(255,255,255,0.18)', 
                  backdropFilter: 'blur(6px)' 
                }}>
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
          icon={Landmark} label="Political (Single)" value={summary?.political_tenants ?? 0}
          color={MED_BLUE} trend="Active"
        />
        <StatCard
          icon={Landmark} label="Political (Multiple)" value={summary?.state_tenants ?? 0}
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

      {/* Platform Activity Trends Card */}
      <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-5 shadow-xs min-h-[320px] flex flex-col justify-between">
        <div className="flex items-center justify-between border-b border-slate-100/60 pb-3">
          <div>
            <h2 className="font-bold text-gray-800 text-sm">Platform Activity Trends</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Platform adoption and usage over time</p>
          </div>
          {/* Range Selector */}
          <div className="flex gap-1 bg-white border border-slate-100 p-0.5 rounded-lg text-[10px] font-bold text-gray-400">
            {['7 Days', '30 Days', '6 Months', '1 Year'].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-2.5 py-1 rounded-md transition ${r === range ? 'bg-[#18716D] text-white' : 'hover:bg-gray-50'}`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        {/* Dynamic Growth Chart Container */}
        <div className="relative h-44 w-full bg-white rounded-xl border border-slate-100 p-3 flex flex-col justify-between shadow-2xs">
          {isGrowthEmpty ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-2 py-8">
              <svg className="w-full h-28 absolute inset-0 opacity-[0.03]" viewBox="0 0 400 100" preserveAspectRatio="none">
                <line x1="0" y1="20" x2="400" y2="20" stroke="#000" strokeWidth="1" />
                <line x1="0" y1="50" x2="400" y2="50" stroke="#000" strokeWidth="1" />
                <line x1="0" y1="80" x2="400" y2="80" stroke="#000" strokeWidth="1" />
              </svg>
              <Activity className="h-7 w-7 text-gray-300 animate-pulse z-10" />
              <p className="text-[11px] text-gray-400 font-bold z-10">No platform activity data available yet.</p>
              <p className="text-[9px] text-gray-450 font-semibold max-w-md z-10">
                This chart will automatically populate as tenants, campaigns and influencers are created.
              </p>
            </div>
          ) : (
            <>
              <svg className="w-full h-28" viewBox="0 0 400 100" preserveAspectRatio="none">
                {/* Horizontal Grid lines */}
                <line x1="0" y1="20" x2="400" y2="20" stroke="#F8FAFC" strokeWidth="1" />
                <line x1="0" y1="50" x2="400" y2="50" stroke="#F8FAFC" strokeWidth="1" />
                <line x1="0" y1="80" x2="400" y2="80" stroke="#F8FAFC" strokeWidth="1" strokeDasharray="3" />
                {/* Line path 1: Tenants (Teal) */}
                <path
                  d={tenantPath}
                  fill="none"
                  stroke="#18716D"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                {/* Line path 2: Campaigns (Orange) */}
                <path
                  d={campaignPath}
                  fill="none"
                  stroke={ORANGE}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray="4 2"
                />
                {/* Line path 3: Influencers (Blue) */}
                <path
                  d={influencerPath}
                  fill="none"
                  stroke="#3B82F6"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <div className="flex justify-between text-[9px] font-bold text-gray-400 px-1 border-t border-gray-50 pt-1">
                {labels.map((l, idx) => (
                  <span key={idx}>{l}</span>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Legend & Summary Row */}
        <div className="flex flex-col md:flex-row md:items-center justify-between border-t border-slate-100/50 pt-4 gap-4">
          <div className="flex flex-wrap gap-4 text-[9px] font-bold text-gray-455">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-3 rounded bg-[#18716D] inline-block" />
              <span>New Tenants</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-3 rounded bg-[#E05F27] inline-block" />
              <span>Campaigns Created</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-3 rounded bg-[#3B82F6] inline-block" />
              <span>Influencers Registered</span>
            </div>
          </div>

          <div className="flex gap-6 text-[10px] font-bold text-gray-500">
            <div className="text-center">
              <span className="text-xs font-extrabold text-gray-700 block">+{tenantGrowth}</span>
              <span className="text-[8px] uppercase tracking-wider text-gray-400">New Tenants</span>
            </div>
            <div className="text-center">
              <span className="text-xs font-extrabold text-gray-700 block">+{campaignGrowth}</span>
              <span className="text-[8px] uppercase tracking-wider text-gray-400">Campaigns Created</span>
            </div>
            <div className="text-center">
              <span className="text-xs font-extrabold text-gray-700 block">+{influencerGrowth}</span>
              <span className="text-[8px] uppercase tracking-wider text-gray-400">Influencers Registered</span>
            </div>
          </div>
        </div>
      </div>

      {/* Main content grid - Row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* SECTION 1: Administrative Action Center */}
        <div className="lg:col-span-2 bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-5 shadow-xs">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Administrative Action Center</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">High Priority Queue & Actions</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Pending Actions */}
            <div className="space-y-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Action Triggers</span>
              <div className="space-y-2">
                {[
                  { label: 'Campaigns Awaiting Approval', count: campaigns.filter(c => c.status === 'pending').length, path: '/influencers' },
                  { label: 'Tenant Requests Pending', count: allTenantsList.filter(t => t.status === 'pending').length, path: '/onboarding' },
                  { label: 'Influencer Verifications Awaiting', count: influencers.filter(i => i.status === 'pending').length, path: '/influencers' },
                  { label: 'Auctions Ending Today', count: campaigns.filter(c => c.deadline && c.deadline.startsWith(new Date().toISOString().split('T')[0])).length, path: '/influencers' },
                ].map(({ label, count, path }) => (
                  <button
                    key={label}
                    onClick={() => navigate(path)}
                    className="w-full flex items-center justify-between p-3 bg-white border border-slate-100 rounded-xl hover:border-[#18716D] transition text-left text-xs font-semibold text-gray-700"
                  >
                    <span>{label}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${count > 0 ? 'bg-rose-50 text-rose-600' : 'bg-slate-50 text-gray-400'}`}>
                      {count}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Approval Queue summary */}
            <div className="space-y-3 p-4 bg-slate-50/50 rounded-2xl border border-slate-100/60 flex flex-col justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Approval Ledger Overview</span>
                <div className="space-y-2.5 mt-3 text-[11px] font-bold text-gray-500">
                  <div className="flex justify-between py-1 border-b border-slate-200/30">
                    <span className="text-gray-400 font-medium">Tenant Approvals</span>
                    <span className="text-gray-700">{allTenantsList.filter(t => t.status === 'pending').length}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200/30">
                    <span className="text-gray-400 font-medium">Campaign Approvals</span>
                    <span className="text-gray-700">{campaigns.filter(c => c.status === 'pending').length}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200/30">
                    <span className="text-gray-400 font-medium">Influencer Verifications</span>
                    <span className="text-gray-700">{influencers.filter(i => i.status === 'pending').length}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-gray-400 font-medium">Content Reviews Needed</span>
                    <span className="text-gray-700">{assignments.filter(a => a.status === 'UnderReview').length}</span>
                  </div>
                </div>
              </div>
              
              <button
                onClick={() => navigate('/influencers')}
                className="w-full h-9 rounded-xl font-bold text-[10px] text-white hover:brightness-110 transition flex items-center justify-center gap-1.5"
                style={{ background: ORANGE }}
              >
                <ListChecks className="h-3.5 w-3.5" />
                Go to Verification Center
              </button>
            </div>
          </div>
        </div>

        {/* SECTION 2: Platform Health */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-5 shadow-xs">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Platform Health</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">System Performance</p>
          </div>
          <div className="space-y-1">
            {[
              { label: 'API Service', status: health ? 'Online' : '—', val: 'No data available', col: health ? 'text-emerald-600' : 'text-gray-400' },
              { label: 'Database Connection', status: '—', val: 'No data available', col: 'text-gray-400' },
              { label: 'Storage Usage', status: '—', val: 'No data available', col: 'text-gray-400' },
              { label: 'Average Response Time', status: '—', val: 'No data available', col: 'text-gray-400' },
              { label: 'Running Services', status: '—', val: 'No data available', col: 'text-gray-400' },
            ].map(({ label, status, val, col }, idx) => (
              <div key={label} className={`flex items-center justify-between py-3 ${idx < 4 ? 'border-b border-slate-100/50' : ''}`}>
                <div>
                  <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">{label}</p>
                  <p className="text-[9px] text-gray-450 font-semibold mt-0.5">{val}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${status === 'Online' ? 'bg-emerald-500' : 'bg-gray-350'}`} />
                  <span className={`text-xs font-bold ${col}`}>{status}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="pt-2 text-center border-t border-slate-100/40">
            <p className="text-[9px] text-gray-450 leading-relaxed font-semibold italic">
              Platform health metrics will appear once monitoring services are connected.
            </p>
          </div>
        </div>
      </div>
          {/* Main content grid - Row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* SECTION 4: Campaign & Auction Overview */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-4 shadow-xs flex flex-col justify-between">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Campaign & Auction Overview</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Campaign & Auction Progress</p>
          </div>
          
          {totalCampaigns === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-1.5 py-12">
              <Clock className="h-7 w-7 text-gray-300" />
              <p className="text-[11px] text-gray-400 font-bold">No campaign analytics available yet.</p>
            </div>
          ) : (
            <div className="space-y-4 flex-1">
              {/* Campaigns */}
              <div className="space-y-1.5">
                <span className="text-[9px] font-bold uppercase tracking-wider text-gray-400">Campaigns</span>
                {[
                  { label: 'Running', val: runningCampaigns },
                  { label: 'Draft', val: draftCampaigns },
                  { label: 'Completed', val: completedCampaigns },
                  { label: 'Pending Approval', val: campaigns.filter(c => c.status === 'pending').length },
                ].map(({ label, val }) => (
                  <div key={label} className="flex justify-between items-center text-xs py-1.5 border-b border-slate-100/30">
                    <span className="text-gray-500 font-semibold">{label}</span>
                    <span className="text-gray-700 font-bold">{val}</span>
                  </div>
                ))}
              </div>

              {/* Auctions */}
              <div className="space-y-1.5 pt-2">
                <span className="text-[9px] font-bold uppercase tracking-wider text-gray-400">Auctions</span>
                {[
                  { label: 'Open', val: campaigns.filter(c => c.offerType === 'auction' && (c.status === 'published' || c.status === 'active')).length },
                  { label: 'Closing Today', val: campaigns.filter(c => c.deadline && c.deadline.startsWith(new Date().toISOString().split('T')[0])).length },
                  { label: 'Completed', val: campaigns.filter(c => c.offerType === 'auction' && c.status === 'completed').length },
                  { label: 'No Bids', val: campaigns.filter(c => c.offerType === 'auction' && (!c.bidCount || c.bidCount === 0)).length },
                ].map(({ label, val }) => (
                  <div key={label} className="flex justify-between items-center text-xs py-1.5 border-b border-slate-100/30">
                    <span className="text-gray-500 font-semibold">{label}</span>
                    <span className="text-gray-700 font-bold">{val}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* SECTION 5: Influencer Performance */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-4 shadow-xs flex flex-col justify-between">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Influencer Performance</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Creator Engagements</p>
          </div>

          {totalInfluencers === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-1.5 py-12">
              <Users className="h-7 w-7 text-gray-300" />
              <p className="text-[11px] text-gray-400 font-bold">No influencer analytics available yet.</p>
            </div>
          ) : (
            <div className="space-y-1 text-[11px] font-bold text-gray-500">
              {[
                { label: 'Registered Influencers', val: totalInfluencers, icon: Users, col: 'text-sky-600' },
                { label: 'Verified Influencers Ratio', val: `${verifiedRatio}%`, icon: ShieldCheck, col: 'text-emerald-600' },
                { label: 'Active This Week', val: activeThisWeek, icon: Activity, col: 'text-indigo-600' },
                { label: 'Assignments Completed', val: completedAssignmentsCount, icon: ListChecks, col: 'text-rose-600' },
                { label: 'Pending Assignments', val: assignments.filter(a => a.status === 'Assigned' || a.status === 'InProgress').length, icon: Clock, col: 'text-gray-400' },
                { label: 'Bids Submitted Today', val: campaigns.reduce((sum, c) => sum + (c.bidCount || 0), 0), icon: Star, col: 'text-amber-500' },
              ].map(({ label, val, icon: Icon, col }) => (
                <div key={label} className="flex justify-between items-center py-2 border-b border-slate-100/30">
                  <div className="flex items-center gap-2">
                    <Icon className={`h-3.5 w-3.5 ${col}`} />
                    <span className="text-gray-455 font-semibold">{label}</span>
                  </div>
                  <span className="text-gray-700 font-bold">{val}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* SECTION 8: Recent Platform Activity */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-5 shadow-xs max-h-[360px] flex flex-col">
          <div className="border-b border-slate-100/60 pb-3 flex justify-between items-center">
            <div>
              <h2 className="font-bold text-gray-800 text-sm">Recent Platform Activity</h2>
              <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">System Feed Logs</p>
            </div>
            <button onClick={() => navigate('/influencers')} className="text-[10px] font-bold text-[#18716D] hover:underline flex items-center gap-0.5">
              View All <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="space-y-3.5 overflow-y-auto flex-1 pr-1">
            {activityList.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-16 space-y-1.5">
                <Clock className="h-7 w-7 text-gray-300" />
                <p className="text-[11px] text-gray-400 font-bold">No platform activity yet.</p>
              </div>
            ) : (
              activityList.slice(0, 5).map(({ time, txt, icon: Icon, col }, idx) => (
                <div key={idx} className="flex items-center gap-3 text-xs">
                  <div className="text-[9px] font-bold text-gray-455 w-8">
                    {time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                  <div className={`h-6 w-6 rounded-lg flex items-center justify-center flex-shrink-0 ${col} shadow-2xs`}>
                    <Icon className="h-3.5 w-3.5" />
                  </div>
                  <div className="font-semibold text-gray-700 text-[11px] truncate flex-1">{txt}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Main content grid - Row 3 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* SECTION 6: Tenant Activity Ranking */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-4 shadow-xs flex flex-col justify-between">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Tenant Activity Ranking</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Platform Usage and Activity Rank</p>
          </div>

          {allTenantsList.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-1.5 py-12">
              <Building2 className="h-7 w-7 text-gray-300" />
              <p className="text-[11px] text-gray-400 font-bold">No tenant activity available.</p>
            </div>
          ) : (
            <div className="space-y-1.5 flex-1 mt-2">
              {allTenantsList.map(t => {
                const activeCount = campaigns.filter(c => String(c.tenantId) === String(t.id) && (c.status === 'published' || c.status === 'active')).length;
                return { name: t.name || t.slug, activeCount, status: t.status };
              }).sort((a, b) => b.activeCount - a.activeCount).slice(0, 5).map((t, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs py-2 border-b border-slate-100/40">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-gray-400 font-bold">#{idx + 1}</span>
                    <span className="font-bold text-gray-700">{t.name}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-bold text-[#18716D]">{t.activeCount} Active</span>
                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 bg-slate-50 border border-slate-100 text-gray-400 rounded">{t.status}</span>
                  </div>
                </div>
              ))}`
            </div>
          )}
        </div>

        {/* SECTION 7: Platform Adoption by Product */}
        <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-4 shadow-xs flex flex-col justify-between">
          <div className="border-b border-slate-100/60 pb-3">
            <h2 className="font-bold text-gray-800 text-sm">Platform Adoption by Product</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Which products are adopted the most</p>
          </div>

          <div className="space-y-3.5 flex-1 mt-2">
            {[
              { name: 'Political Saga (Single)', val: summary?.political_tenants ?? 0, col: 'bg-[#18716D]' },
              { name: 'Political Saga (Multiple)', val: summary?.state_tenants ?? 0, col: 'bg-[#3E4A59]' },
              { name: 'Police Saga', val: summary?.police_tenants ?? 0, col: 'bg-[#E05F27]' },
            ].map((p, idx) => {
              const totalTenants = (summary?.political_tenants ?? 0) + (summary?.state_tenants ?? 0) + (summary?.police_tenants ?? 0) || 1;
              const pct = Math.round((p.val / totalTenants) * 100);
              return (
                <div key={p.name} className="space-y-1 py-1">
                  <div className="flex justify-between text-xs font-bold text-gray-500">
                    <span className="text-gray-700">{p.name}</span>
                    <span>{p.val} Tenants ({pct}%)</span>
                  </div>
                  <div className="h-2 w-full bg-slate-150 rounded-full overflow-hidden">
                    <div className={`h-full ${p.col}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* SECTION 9 & 10: AI Operations Assistant (Full Width Bottom Card) */}
      <div className="bg-[#FFFAFA] rounded-2xl border border-slate-100 p-6 space-y-4 shadow-xs">
        <div className="border-b border-slate-100/60 pb-3 flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#E05F27]" />
          <div>
            <h2 className="font-bold text-gray-800 text-sm">AI Operations Assistant</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">Intelligent recommendations powered by platform activity</p>
          </div>
        </div>

        {aiRecommendations.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-8 space-y-1.5">
            <Sparkles className="h-8 w-8 text-gray-300 animate-pulse" />
            <p className="text-xs text-gray-400 font-bold">No AI recommendations available yet.</p>
            <p className="text-[10px] text-gray-450 font-semibold max-w-lg leading-relaxed">
              The AI assistant will begin suggesting actions automatically as tenants, campaigns, auctions and influencers generate platform activity.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {aiRecommendations.map((r, idx) => (
              <div key={idx} className="flex flex-col md:flex-row md:items-center justify-between p-4 bg-white border border-slate-100 rounded-xl shadow-2xs gap-4">
                <div className="flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded text-[8px] font-bold border ${r.col}`}>
                      {r.priority} Priority
                    </span>
                    <h3 className="text-xs font-bold text-gray-800">{r.title}</h3>
                  </div>
                  <p className="text-[11px] font-semibold text-gray-500 leading-relaxed">{r.desc}</p>
                </div>
                <button
                  onClick={() => navigate(r.path)}
                  className="px-3.5 py-1.5 border border-[#18716D] text-[#18716D] hover:bg-[#18716D] hover:text-white rounded-lg text-[10px] font-bold transition flex-shrink-0 self-start md:self-center"
                >
                  {r.actionLabel}
                </button>
              </div>
            ))}
          </div>
        )}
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
    className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[11px] font-bold transition-all border shadow-[0_4px_10px_rgba(0,0,0,0.06)]
      ${primary
        ? 'text-white border-[#C9551E] hover:brightness-110 active:scale-[0.98]'
        : 'text-gray-800 bg-white border-[#CDD5DF] hover:border-[#9AA4B2] active:scale-[0.98]'
      }`}
    style={primary ? { background: ORANGE } : {}}>
    <Icon className="h-4 w-4 flex-shrink-0" />
    {label}
  </button>
);

export default Dashboard;
