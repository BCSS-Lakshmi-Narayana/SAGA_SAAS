import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { Card } from '../components/ui/card';
import { useRegisterRefresh } from '../components/PageRefresh';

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

  // Custom dashboard data hook managing all APIs and states
  const {
    filters,
    updateFilters,
    data,
    loading,
    refresh
  } = useDashboardData();

  // { name, level } — level is 'ac' | 'district', so the side panel can label
  // itself with the unit the user actually clicked.
  const [activeConstituency, setActiveConstituency] = useState(null);

  // Every widget on this screen is fed by useDashboardData, so its own refresh()
  // (a re-run of the whole parallel fetchAll) is exactly what the header button
  // needs. refresh's identity changes whenever `filters` changes — listing it
  // keeps the registered closure sending the dates/district the user picked.
  //
  // Registered above the `embedded` early return, so this component contributes
  // exactly one loader either way: one on the standalone /andhra-pradesh-map
  // route, and one when DashboardNew embeds it for a state-party tenant. In the
  // embedded case that entry sits alongside DashboardNew's own — the registry is
  // keyed per instance, so the two coexist instead of overwriting each other,
  // which is what used to leave the map showing its page-open shading.
  useRegisterRefresh(refresh, [refresh]);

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
                onConstituencyClick={(name, level) => setActiveConstituency({ name, level })}
              />
            </div>
            {/* Slide-in side panel on click */}
            {activeConstituency && (
              <APConstituencyPanel
                constituencyName={activeConstituency.name}
                level={activeConstituency.level}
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
