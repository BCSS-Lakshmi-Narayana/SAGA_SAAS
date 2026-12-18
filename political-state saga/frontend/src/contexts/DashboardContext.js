import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import api from '../lib/api';
import { toast } from 'sonner';
import { useTenant } from '../context/TenantContext';
import { useAuth } from './AuthContext';

const DashboardContext = createContext(null);

const CACHE_DURATION = 30 * 1000; // 30 seconds
const CACHE_KEY = 'dashboardCache_v3';

export const DashboardProvider = ({ children }) => {
  const { tenant } = useTenant();
  const { user } = useAuth();
  const [dashboardData, setDashboardData] = useState(null);
  const [lastFetchTime, setLastFetchTime] = useState(null);
  const [loading, setLoading] = useState(false);

  // Keyed by user as well as tenant: these figures are now cut to the profiles,
  // keywords and constituencies the signed-in user was assigned, so a key shared
  // across accounts on one browser would show one user another's numbers.
  const tenantCacheKey = tenant?.id
    ? `${CACHE_KEY}_${tenant.id}_${user?.id || 'anon'}`
    : CACHE_KEY;

  // Restore from localStorage on mount and when tenant changes
  useEffect(() => {
    try {
      const cached = localStorage.getItem(tenantCacheKey);
      if (!cached) {
        setDashboardData(null);
        setLastFetchTime(null);
        return;
      }
      const parsed = JSON.parse(cached);
      if (parsed?.data && parsed?.ts) {
        setDashboardData(parsed.data);
        setLastFetchTime(parsed.ts);
      }
    } catch (error) {
      console.error('Failed to read dashboard cache:', error);
      setDashboardData(null);
      setLastFetchTime(null);
    }
  }, [tenantCacheKey]);

  const fetchDashboardData = useCallback(async (forceRefresh = false) => {
    // Return cached data if available and not expired
    if (!forceRefresh && dashboardData && lastFetchTime) {
      const timeSinceLastFetch = Date.now() - lastFetchTime;
      if (timeSinceLastFetch < CACHE_DURATION) {
        return dashboardData;
      }
    }

    // Prevent multiple simultaneous fetches
    if (loading) return dashboardData;

    const isColdStart = !dashboardData;
    if (isColdStart) setLoading(true);

    try {
      // Each block loads on its own: a module this user may not open (403) or a
      // slow endpoint leaves its card empty instead of blanking the whole page.
      const settle = (req) => req.catch((error) => ({ data: null, error }));
      const [dashStatsRes, reportsStatsRes, grievancesStatsRes, sentimentRes, categoryAnalyticsRes, constituencyRes] = await Promise.all([
        settle(api.get('/alerts/dashboard-stats')),
        settle(api.get('/reports/stats')),
        settle(api.get('/grievances/dashboard-stats')),
        settle(api.get('/grievances/sentiment-analytics')),
        settle(api.get('/grievances/category-analytics')),
        // Single source of truth for the tenant's whole-constituency totals shown
        // on both /dashboard and /telangana-map. Tenant-dynamic: no location_city
        // param → the backend summarizes the whole tenant constituency, so numbers
        // cannot diverge between the two screens for ANY tenant.
        settle(api.get('/grievances/location-summary'))
      ]);

      const results = [dashStatsRes, reportsStatsRes, grievancesStatsRes, sentimentRes, categoryAnalyticsRes, constituencyRes];
      // Only a failure that is not a permission refusal is worth telling the user about.
      const broken = results.filter((r) => r.error && r.error.response?.status !== 403);
      if (broken.length === results.length) throw broken[0].error;
      if (broken.length) console.error('[Dashboard] some blocks failed to load:', broken.map((r) => r.error?.config?.url));

      const { byPlatform = {}, pendingByPlatform = {}, viralByPlatform = {} } = dashStatsRes.data || {};

      // Build alertData in the format the dashboard expects: { active: { all: N, twitter: N, ... }, ... }
      const statuses = ['active', 'acknowledged', 'escalated', 'false_positive'];
      const alertData = {};
      statuses.forEach(status => {
        alertData[status] = {};
        Object.keys(byPlatform).forEach(plat => {
          alertData[status][plat] = byPlatform[plat]?.[status] || 0;
        });
      });

      // Viral counts
      alertData.viral = viralByPlatform;

      // Pending report counts
      const alertPendingReportData = pendingByPlatform;

      // Reports from lightweight backend stats
      const reportData = reportsStatsRes.data?.byPlatform || {};

      // Grievances from lightweight backend stats
      const grievanceData = grievancesStatsRes.data?.byPlatform || {};

      // The constituency summary is the canonical number shown across the
      // app. Synthesise the dashboard's "Sentiment Analysis" payload from
      // it so the Sentiment card and the Constituency Map card always agree.
      const constituency = constituencyRes?.data || null;
      const sentimentAnalytics = constituency
        ? {
            distribution: {
              positive: constituency.positive || 0,
              negative: constituency.negative || 0,
              neutral:  constituency.neutral  || 0
            },
            topNegative: (sentimentRes?.data?.topNegative) || [],
            total: constituency.total || 0,
            scope: 'constituency'
          }
        : (sentimentRes?.data || null);

      const newData = {
        alertData,
        alertPendingReportData,
        reportData,
        grievanceData,
        constituencySummary: constituency,
        sentimentAnalytics,
        categoryAnalytics: categoryAnalyticsRes.data || null
      };

      setDashboardData(newData);
      setLastFetchTime(Date.now());
      try {
        localStorage.setItem(tenantCacheKey, JSON.stringify({ data: newData, ts: Date.now() }));
      } catch (error) {
        console.error('Failed to write dashboard cache:', error);
      }
      return newData;
    } catch (error) {
      toast.error('Failed to load dashboard data');
      console.error(error);
      return dashboardData; // Return cached data on error
    } finally {
      if (isColdStart) setLoading(false);
    }
  }, [dashboardData, lastFetchTime, loading, tenantCacheKey]);

  const refreshDashboard = useCallback(() => {
    return fetchDashboardData(true);
  }, [fetchDashboardData]);

  return (
    <DashboardContext.Provider value={{
      dashboardData,
      loading,
      fetchDashboardData,
      refreshDashboard,
      hasCachedData: !!dashboardData
    }}>
      {children}
    </DashboardContext.Provider>
  );
};

export const useDashboard = () => {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboard must be used within a DashboardProvider');
  }
  return context;
};

export default DashboardContext;
