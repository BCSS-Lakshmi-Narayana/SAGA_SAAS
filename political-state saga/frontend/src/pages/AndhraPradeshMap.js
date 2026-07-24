import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../context/TenantContext';
import api from '../lib/api';
import { Card } from '../components/ui/card';

// Standard short-form abbreviations for Indian states/UTs — used to keep the
// dashboard title generic ("HP Political Intelligence Dashboard" etc.)
// instead of hardcoding "AP" for every tenant regardless of their actual state.
const STATE_ABBREVIATIONS = {
  'andhra pradesh': 'AP', 'arunachal pradesh': 'AR', 'assam': 'AS', 'bihar': 'BR',
  'chhattisgarh': 'CG', 'goa': 'GA', 'gujarat': 'GJ', 'haryana': 'HR',
  'himachal pradesh': 'HP', 'jharkhand': 'JH', 'karnataka': 'KA', 'kerala': 'KL',
  'madhya pradesh': 'MP', 'maharashtra': 'MH', 'manipur': 'MN', 'meghalaya': 'ML',
  'mizoram': 'MZ', 'nagaland': 'NL', 'odisha': 'OD', 'punjab': 'PB',
  'rajasthan': 'RJ', 'sikkim': 'SK', 'tamil nadu': 'TN', 'telangana': 'TG',
  'tripura': 'TR', 'uttar pradesh': 'UP', 'uttarakhand': 'UK', 'west bengal': 'WB',
  'delhi': 'DL', 'jammu and kashmir': 'JK', 'ladakh': 'LA', 'puducherry': 'PY',
  'chandigarh': 'CH',
};

const abbreviateState = (stateName) => {
  const key = String(stateName || '').trim().toLowerCase();
  if (!key) return '';
  if (STATE_ABBREVIATIONS[key]) return STATE_ABBREVIATIONS[key];
  const words = key.split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.map((w) => w[0]).join('').toUpperCase();
  return key.slice(0, 2).toUpperCase();
};

// Revamped Dashboard Component imports
import { useDashboardData } from '../components/dashboard/apDashboard/useDashboardData';
import APDashboardHeader from '../components/dashboard/apDashboard/APDashboardHeader';
import APFeaturedLeaders from '../components/dashboard/apDashboard/APFeaturedLeaders';
import APKpiRow from '../components/dashboard/apDashboard/APKpiRow';
import APMap from '../components/dashboard/apDashboard/APMap';
import APSentimentChart from '../components/dashboard/apDashboard/APSentimentChart';
import APMentionTrendChart from '../components/dashboard/apDashboard/APMentionTrendChart';
import APSourceDistributionChart from '../components/dashboard/apDashboard/APSourceDistributionChart';
import APTopTopics from '../components/dashboard/apDashboard/APTopTopics';
import APDistrictPerformance from '../components/dashboard/apDashboard/APDistrictPerformance';
import APAIInsights from '../components/dashboard/apDashboard/APAIInsights';
import APAlertsWidget from '../components/dashboard/apDashboard/APAlertsWidget';
import APRecentActivity from '../components/dashboard/apDashboard/APRecentActivity';
import APGeographicHighlights from '../components/dashboard/apDashboard/APGeographicHighlights';
import APConstituencyPanel from '../components/dashboard/apDashboard/APConstituencyPanel';

const AndhraPradeshMap = ({ embedded = false }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { tenant } = useTenant();

  // Custom dashboard data hook managing all APIs and states
  const {
    filters,
    updateFilters,
    data,
    loading,
    refresh
  } = useDashboardData();

  const [activeConstituency, setActiveConstituency] = useState(null);
  const stateName = tenant?.state_config?.state || tenant?.political_config?.state || '';
  const stateAbbr = abbreviateState(stateName);

  // Total assembly-constituency count for the tenant's actual state (was
  // hardcoded to AP's 175 seats) — read from the same map-reference states
  // list the onboarding MapPicker already uses, no new backend endpoint needed.
  const [totalConstituencies, setTotalConstituencies] = useState(null);
  useEffect(() => {
    const slug = tenant?.state_config?.state_slug;
    if (!slug) return;
    let cancelled = false;
    api.get('/map-reference/states', { skipCandidateScope: true })
      .then((res) => {
        if (cancelled) return;
        const match = (res.data?.states || []).find((s) => s.slug === slug);
        setTotalConstituencies(match?.ac_count || null);
      })
      .catch(() => { if (!cancelled) setTotalConstituencies(null); });
    return () => { cancelled = true; };
  }, [tenant?.state_config?.state_slug]);



  const isGlobalLoading = Object.values(loading).some(Boolean);

  const getCompareLabel = () => {
    if (!filters.from || !filters.to) return 'vs Last 7 days';
    const start = new Date(filters.from);
    const end = new Date(filters.to);
    const diffTime = Math.abs(end - start);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return `vs Last ${diffDays} days`;
  };

  if (embedded) {
    return (
      <div className="h-full w-full">
        <APMap
          mapData={data.mapData}
          loadingGeo={loading.mapData}
          statsLoading={loading.mapData}
          onConstituencyClick={(name) => {
            navigate(`/constituency-map?location=${encodeURIComponent(name)}`);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto p-1">
      {/* Featured Leaders — its own row, above the header */}
      <APFeaturedLeaders />

      {/* Top Banner Row: Header */}
      <div className="flex flex-col gap-3 items-stretch">
        <APDashboardHeader
          filters={filters}
          onFiltersChange={updateFilters}
          onRefresh={refresh}
          loading={isGlobalLoading}
          stateName={stateName}
          stateAbbr={stateAbbr}
          totalConstituencies={totalConstituencies}
        />
      </div>

      {/* KPI Summary Strip */}
      <APKpiRow data={data.kpis} loading={loading.kpis} compareLabel={getCompareLabel()} />

      {/* Primary Command Center Row: Map + Alerts (Height 580px) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left Side: Map Widget */}
        <div className="lg:col-span-8 flex flex-col">
          <div className="flex h-[580px] rounded-xl overflow-hidden border border-slate-200 shadow-sm bg-white relative">
            <div className="flex-1 h-full">
              <APMap
                mapData={data.mapData}
                loading={loading.mapData}
                filters={filters}
                onConstituencyClick={(name) => setActiveConstituency(name)}
              />
            </div>
            {/* Slide-in side panel on click */}
            {activeConstituency && (
              <APConstituencyPanel
                constituencyName={activeConstituency}
                fromDate={filters.from}
                toDate={filters.to}
                onClose={() => setActiveConstituency(null)}
              />
            )}
          </div>
        </div>

        {/* Right Side: Alerts Summary */}
        <div className="lg:col-span-4 flex flex-col h-[580px]">
          <APAlertsWidget data={data.alertsSummary} loading={loading.alertsSummary} />
        </div>
      </div>

      {/* Analytics Charts Row (3 fill horizontally) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <APSentimentChart data={data.sentimentTrend} loading={loading.sentimentTrend} />
        <APMentionTrendChart data={data.mentionTrend} loading={loading.mentionTrend} />
        <APSourceDistributionChart data={data.sourceDistribution} loading={loading.sourceDistribution} />
      </div>

      {/* AI Insights + Geographic Highlights + Recent Activity (3 fill horizontally) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
        <APAIInsights data={data.aiInsights} loading={loading.aiInsights} />
        <APGeographicHighlights data={data.geoHighlights} loading={loading.geoHighlights} />
        <APRecentActivity data={data.recentActivity} loading={loading.recentActivity} />
      </div>

      {/* Topics & Leaders Leaderboard (2 fill horizontally, scrollable) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <APDistrictPerformance data={data.districtPerformance} loading={loading.districtPerformance} filters={filters} />
        <APTopTopics data={data.topTopics} loading={loading.topTopics} />
      </div>
    </div>
  );
};

export default AndhraPradeshMap;
