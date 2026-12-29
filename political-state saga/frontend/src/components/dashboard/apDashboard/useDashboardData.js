/**
 * useDashboardData — Central data hook for AP Political Intelligence Dashboard
 * Manages all fetch calls, filter state, and refresh logic.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import api from '../../../lib/api';

const formatLocalYYYYMMDD = (d) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const defaultFrom = () => {
  const d = new Date();
  d.setDate(d.getDate() - 6); // 7 days total including today
  return formatLocalYYYYMMDD(d);
};

const defaultTo = () => formatLocalYYYYMMDD(new Date());

export function useDashboardData() {
  const [filters, setFilters] = useState({
    from: defaultFrom(),
    to: defaultTo(),
    district: '',
    sentiment: '',
    platform: '',
    party: ''
  });

  const [data, setData] = useState({
    kpis: null,
    sentimentTrend: null,
    mentionTrend: null,
    sourceDistribution: null,
    districtPerformance: null,
    topTopics: null,
    alertsSummary: null,
    recentActivity: null,
    mapData: null,
    aiInsights: null,
    geoHighlights: null
  });

  const [loading, setLoading] = useState({
    kpis: true,
    sentimentTrend: true,
    mentionTrend: true,
    sourceDistribution: true,
    districtPerformance: true,
    topTopics: true,
    alertsSummary: true,
    recentActivity: true,
    mapData: true,
    aiInsights: true,
    geoHighlights: true
  });

  const [errors, setErrors] = useState({});
  // The newest request of each section: a slow answer for earlier dates must not replace it.
  const latestRef = useRef({});

  const buildParams = useCallback((extra = {}) => {
    const p = {};
    if (filters.from) p.from = filters.from;
    if (filters.to)   p.to   = filters.to;
    if (filters.district)  p.district  = filters.district;
    if (filters.sentiment) p.sentiment = filters.sentiment;
    if (filters.platform)  p.platform  = filters.platform;
    return { ...p, ...extra };
  }, [filters]);

  const fetchSection = useCallback(async (key, endpoint, params = {}) => {
    const id = (latestRef.current[key] || 0) + 1;
    latestRef.current[key] = id;
    const isLatest = () => latestRef.current[key] === id;
    setLoading(prev => ({ ...prev, [key]: true }));
    try {
      const res = await api.get(endpoint, { params: buildParams(params) });
      if (!isLatest()) return;
      setData(prev => ({ ...prev, [key]: res.data }));
      setErrors(prev => ({ ...prev, [key]: null }));
    } catch (err) {
      if (isLatest()) setErrors(prev => ({ ...prev, [key]: err.message }));
    } finally {
      if (isLatest()) setLoading(prev => ({ ...prev, [key]: false }));
    }
  }, [buildParams]);

  // Returns a promise that settles only once every section has landed — the
  // header's Refresh awaits this loader, and an un-awaited fan-out would let it
  // stamp "Just now" while eleven requests were still in flight.
  const fetchAll = useCallback(() => {
    // Critical path — fetch in parallel
    const critical = [
      fetchSection('kpis',               '/dashboard/ap-kpis'),
      fetchSection('sentimentTrend',     '/dashboard/ap-sentiment-trend'),
      fetchSection('mentionTrend',       '/dashboard/ap-mention-trend'),
      fetchSection('sourceDistribution', '/dashboard/ap-source-distribution'),
      fetchSection('districtPerformance','/dashboard/ap-district-performance'),
      fetchSection('topTopics',          '/dashboard/ap-top-topics', { limit: 10 }),
      fetchSection('alertsSummary',      '/dashboard/ap-alerts-summary'),
      fetchSection('recentActivity',     '/dashboard/ap-recent-activity', { limit: 8 }),
      fetchSection('mapData',            '/dashboard/ap-map-data'),
      fetchSection('geoHighlights',      '/dashboard/ap-geo-highlights')
    ];
    // AI insights — lazy, still fired 800ms late so it doesn't compete with the
    // critical path; the timer is wrapped in a promise (resolve adopts
    // fetchSection's own promise) so awaiting fetchAll covers this one too.
    const aiInsights = new Promise((resolve) => {
      setTimeout(() => resolve(fetchSection('aiInsights', '/dashboard/ap-ai-insights')), 800);
    });
    // fetchSection swallows its own errors, so this never rejects.
    return Promise.all([...critical, aiInsights]);
  }, [fetchSection]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  const refresh = useCallback(() => fetchAll(), [fetchAll]);

  return {
    filters,
    updateFilters,
    data,
    loading,
    errors,
    refresh
  };
}
