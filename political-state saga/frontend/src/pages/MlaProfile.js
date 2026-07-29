import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, MapPin, Loader2, Calendar, ExternalLink, Swords } from 'lucide-react';
import VoterProfilePanel from '../components/VoterProfilePanel';
import SocialNarrativePanel from '../components/SocialNarrativePanel';
import CompareModal from '../components/compare/CompareModal';
import { getMlaByConstituency } from '../data/apMLAs';
import api, { resolveMediaUrl } from '../lib/api';
import { getTenantScope, describeScope, normAC } from '../lib/tenantScope';
import { Card } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs';
import { GrievanceCard } from '../components/grievances/GrievanceCard';
import GrievanceAnalysisModal from '../components/grievances/GrievanceAnalysisModal';
import { useAuth } from '../contexts/AuthContext';
import { useCandidate } from '../context/CandidateContext';
import { useTenant } from '../context/TenantContext';
import { canManageRestrictedGrievanceUi } from '../lib/grievanceUiPermissions';
import { toast } from 'sonner';

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || 'http://localhost:8000';

const PARTY_STYLES = {
  TDP: 'bg-yellow-100 text-yellow-800 border-yellow-300',
  JSP: 'bg-red-100 text-red-700 border-red-300',
  BJP: 'bg-orange-100 text-orange-700 border-orange-300',
  YSRCP: 'bg-blue-100 text-blue-700 border-blue-300',
};

const titleCase = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();

const getProxiedMediaUrl = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  if (rawUrl.startsWith('/api/media/stream') || rawUrl.startsWith('/api/media/proxy'))
    return `${BACKEND_URL}${rawUrl}`;
  if (rawUrl.startsWith('/') || rawUrl.startsWith(BACKEND_URL)) return rawUrl;
  const needsProxy =
    rawUrl.includes('twimg.com') ||
    rawUrl.includes('fbcdn.net') ||
    rawUrl.includes('cdninstagram.com') ||
    rawUrl.includes('fbsbx.com') ||
    rawUrl.includes('googleusercontent.com');
  if (needsProxy) return `${BACKEND_URL}/api/media/stream?url=${encodeURIComponent(rawUrl)}`;
  return rawUrl;
};

const AlertItem = ({ alert }) => {
  const sev = String(alert.severity || alert.risk_level || 'medium').toLowerCase();
  const sevColor =
    sev === 'critical' || sev === 'high'
      ? 'bg-red-100 text-red-700 border-red-300'
      : sev === 'medium'
      ? 'bg-amber-100 text-amber-700 border-amber-300'
      : 'bg-slate-100 text-slate-700 border-slate-300';
  const title = alert.title || alert.description || alert.content_data?.text || 'Alert';
  return (
    <div className="rounded-md border border-slate-200 bg-white p-3 hover:bg-slate-50 transition">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-800 line-clamp-2">{title}</div>
          <div className="flex items-center gap-2 mt-1 text-[11px] text-slate-500">
            <Badge className={`border ${sevColor} text-[10px] py-0`}>{sev.toUpperCase()}</Badge>
            {alert.platform && <span>{alert.platform}</span>}
            {alert.created_at && (
              <span className="flex items-center gap-1">
                <Calendar className="h-3 w-3" />
                {new Date(alert.created_at).toLocaleDateString()}
              </span>
            )}
          </div>
        </div>
        <Link
          to={`/alerts?search=${encodeURIComponent(alert.id || alert._id || '')}`}
          className="text-blue-600 hover:text-blue-800"
        >
          <ExternalLink className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
};

const NegativeMentionItem = ({ item }) => (
  <div className="rounded-md border border-red-100 bg-red-50/40 p-3">
    <div className="text-sm text-slate-800 line-clamp-3">{item.text || '—'}</div>
    <div className="flex items-center gap-2 mt-1.5 text-[11px] text-slate-500">
      {item.display_name && <span className="font-medium">{item.display_name}</span>}
      {item.handle && <span>@{item.handle}</span>}
      {item.platform && <span>· {item.platform}</span>}
      {item.post_date && <span>· {new Date(item.post_date).toLocaleDateString()}</span>}
    </div>
  </div>
);

const MlaProfile = () => {
  const { constituency } = useParams();
  const navigate = useNavigate();
  const decoded = decodeURIComponent(constituency || '');
  const { candidates } = useCandidate() || {};
  const { tenant } = useTenant() || {};

  // The tenant's own geography. On a single-politician ('political') tenant this
  // IS the seat being viewed — there are no candidate records to look up.
  const scope = useMemo(() => getTenantScope(tenant), [tenant]);
  const isOwnSeat = useMemo(() => (
    !!scope.label && normAC(scope.label) === normAC(decoded)
  ), [scope.label, decoded]);

  const mla = useMemo(() => {
    const cand = candidates?.find(c => c.constituency?.selected_constituency?.toLowerCase() === decoded?.toLowerCase());
    if (cand) {
      // Static AP_MLAS reference supplies the canonical constituency name + key
      // that the head-to-head compare picker/endpoint match on.
      const ref = getMlaByConstituency(decoded);
      return {
        mla: cand.name,
        party: cand.party_name,
        alliance: cand.party_name === tenant?.political_config?.party_name ? 'Ruling' : 'Opposition',
        constituency: ref?.constituency || decoded,
        key: ref?.key || null,
        photo_url: cand.photo_url || null,
      };
    }
    // Single-politician tenants keep their leader on political_config instead of
    // the Candidate collection, so fall back to it for their own seat.
    if (isOwnSeat && tenant?.political_config?.politician_name) {
      return {
        mla: tenant.political_config.politician_name,
        party: tenant.political_config.party_name || '',
        alliance: scope.seatTitle || '',
        constituency: scope.label || decoded,
        key: null,
        photo_url: tenant?.branding?.politician_photo_url || null,
      };
    }
    return null;
  }, [candidates, tenant, decoded, isOwnSeat, scope]);
  // A statewide leader (CM) covers the whole state but still holds one assembly
  // seat. Their own seat is what they want to see first, so open on it and offer
  // a toggle out to the full state.
  const statewideLeader = useMemo(() => (candidates || []).find((c) => (
    c.constituency?.constituency_level === 'state'
    && normAC(c.constituency?.selected_constituency) === normAC(decoded)
  )), [candidates, decoded]);
  const homeSeat = statewideLeader?.constituency?.home_constituency || '';

  const [scopeMode, setScopeMode] = useState('own'); // 'own' | 'state'
  useEffect(() => { setScopeMode('own'); }, [decoded]);

  // Every panel on this page keys off one name, so switching scope switches the
  // whole page — voter profile, booths, intel, grievances and alerts together.
  const viewingSeat = (homeSeat && scopeMode === 'own') ? homeSeat : (mla?.constituency || decoded);

  const { user, isScoped, isSuperAdmin, assignedConstituency, canAccessConstituency } = useAuth();
  const canManageSpecialGrievanceUi = canManageRestrictedGrievanceUi(user);

  // RBAC guard: scoped users (MLA / MP / Nara Lokesh) can't view other seats —
  // bounce them back to their own constituency on URL manipulation.
  useEffect(() => {
    if (isScoped && !isSuperAdmin && !canAccessConstituency(decoded)) {
      if (assignedConstituency) {
        navigate(`/mla/${encodeURIComponent(titleCase(assignedConstituency))}`, { replace: true });
      } else {
        navigate('/constituency-map', { replace: true });
      }
    }
  }, [decoded, isScoped, isSuperAdmin, assignedConstituency, canAccessConstituency, navigate]);

  const [topIssues, setTopIssues] = useState([]);
  const [recentNegative, setRecentNegative] = useState([]);
  const [grievances, setGrievances] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [alertsLoading, setAlertsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [voterProfile, setVoterProfile] = useState(null);
  const [voterProfileLoading, setVoterProfileLoading] = useState(true);

  // A Parliamentary seat's grievances are tagged with the ASSEMBLY SEGMENT they
  // came from, never the PC name, so filtering by the PC would match nothing.
  // On the tenant's own multi-segment seat every record already belongs to it
  // (queries are tenant-scoped), so we fetch seat-wide instead of by name.
  // Drilled into ONE assembly seat inside a multi-segment area — filter by that
  // seat rather than falling back to the whole area's records.
  const drilledIntoOwnSeat = Boolean(homeSeat && scopeMode === 'own');
  const seatWide = isOwnSeat && scope.isMultiSegment && !drilledIntoOwnSeat;

  useEffect(() => {
    let cancelled = false;
    const constName = viewingSeat;

    setLoading(true);
    setAlertsLoading(true);
    setError(null);
    setVoterProfileLoading(true);

    // Fire every request in PARALLEL so the fast static voter profile isn't
    // blocked behind the slower grievance/alert aggregations. Each response
    // updates its own slice + loading flag as soon as it arrives.

    // Voter profile — static ECI data, fastest; drives the left panel.
    api.get(`/voter-profiles/${encodeURIComponent(constName)}`)
      .then((res) => { if (!cancelled) setVoterProfile(res.data?.data || null); })
      .catch(() => { if (!cancelled) setVoterProfile(null); })
      .finally(() => { if (!cancelled) setVoterProfileLoading(false); });

    // Constituency intel — top issues + recent negative mentions.
    api.get(`/constituency-intel/${encodeURIComponent(constName)}`, { params: { days: 365 } })
      .then((res) => {
        if (cancelled) return;
        setTopIssues(res.data?.top_issues || []);
        setRecentNegative(res.data?.recent_negative || []);
      })
      .catch(() => { if (!cancelled) { setTopIssues([]); setRecentNegative([]); } });

    // Grievances for the constituency (seat-wide on a multi-segment own seat).
    api.get('/grievances', { params: { ...(seatWide ? {} : { location_city: constName }), limit: 100 } })
      .then((res) => { if (!cancelled) setGrievances(Array.isArray(res.data?.grievances) ? res.data.grievances : []); })
      .catch(() => { if (!cancelled) setError('Could not load grievances for this constituency.'); })
      .finally(() => { if (!cancelled) setLoading(false); });

    // Alerts mentioning the constituency.
    api.get('/alerts', { params: { ...(seatWide ? {} : { search: constName }), limit: 50, status: 'all' } })
      .then((res) => {
        if (cancelled) return;
        const list = res.data?.alerts || res.data?.data || (Array.isArray(res.data) ? res.data : []) || [];
        setAlerts(list);
      })
      .catch(() => { if (!cancelled) setAlerts([]); })
      .finally(() => { if (!cancelled) setAlertsLoading(false); });

    return () => {
      cancelled = true;
    };
  }, [decoded, viewingSeat, seatWide]);

  const [analysisGrievance, setAnalysisGrievance] = useState(null);
  const [isAnalysisOpen, setIsAnalysisOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);

  const handleAction = useCallback(async (action, payload) => {
    const g = payload?.grievance;
    if (action === 'view') {
      const url = g?.tweet_url || g?.url;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    } else if (action === 'view_analysis') {
      setAnalysisGrievance(g || null);
      setIsAnalysisOpen(true);
    } else if (action === 'delete') {
      if (!canManageSpecialGrievanceUi) {
        toast.error('You do not have access to delete grievances');
        return;
      }
      if (!g?.id) return;
      try {
        await api.delete(`/grievances/${g.id}`);
        setGrievances((prev) => prev.filter((item) => item.id !== g.id));
        toast.success('Grievance deleted successfully');
      } catch (err) {
        toast.error(err?.response?.data?.message || 'Failed to delete grievance');
      }
    }
  }, [canManageSpecialGrievanceUi]);

  // Risk-level / sentiment overrides on the analysis modal — same
  // /risk-level endpoint the main Grievances page uses, gated behind the
  // same whitelisted-admin-email check.
  const handleRiskLevelChange = useCallback(async (g, newLevel) => {
    try {
      const res = await api.put(`/grievances/${g.id}/risk-level`, { risk_level: newLevel });
      const updatedAnalysis = res?.data?.analysis;
      if (!updatedAnalysis) throw new Error('No analysis returned');
      const patch = { ...updatedAnalysis, risk_level: newLevel };
      setGrievances((prev) => prev.map((item) => (
        item.id === g.id ? { ...item, analysis: { ...(item.analysis || {}), ...patch } } : item
      )));
      setAnalysisGrievance((prev) => (
        prev && prev.id === g.id ? { ...prev, analysis: { ...(prev.analysis || {}), ...patch } } : prev
      ));
      toast.success(`Risk level updated to ${newLevel.toUpperCase()} (${updatedAnalysis.risk_score}%)`);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update risk level');
      throw err;
    }
  }, []);

  const handleSentimentChange = useCallback(async (g, newSentiment) => {
    try {
      const res = await api.put(`/grievances/${g.id}/risk-level`, { sentiment: newSentiment });
      const updatedAnalysis = res?.data?.analysis;
      if (!updatedAnalysis) throw new Error('No analysis returned');
      const patch = { ...updatedAnalysis, sentiment: newSentiment };
      setGrievances((prev) => prev.map((item) => (
        item.id === g.id ? { ...item, analysis: { ...(item.analysis || {}), ...patch } } : item
      )));
      setAnalysisGrievance((prev) => (
        prev && prev.id === g.id ? { ...prev, analysis: { ...(prev.analysis || {}), ...patch } } : prev
      ));
      toast.success(`Sentiment updated to ${newSentiment.toUpperCase()}`);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update sentiment');
      throw err;
    }
  }, []);

  const partyStyle = mla ? PARTY_STYLES[mla.party] || 'bg-slate-100 text-slate-700 border-slate-300' : '';

  // Head-to-head is a MULTI-candidate (state-party) feature only: it pits two of
  // the tenant's tracked candidates against each other, and the opponent picker
  // is fed from the candidate roster. A single-politician tenant has exactly one
  // leader and no rival to pick, so the button stays off there by design — not
  // merely because its candidate count happens to be zero.
  const isSingleSeatTenant = tenant?.type === 'political' && scope.level !== 'state';
  const canCompare = !!mla && !isSingleSeatTenant && (candidates?.length || 0) > 1;

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate('/dashboard')}
          className="flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" /> Back to dashboard
        </button>
        <span className="text-slate-300">/</span>
        <span className="text-sm text-slate-500">{scope.stateName || 'State'}</span>
        <span className="text-slate-300">/</span>
        <span className="text-sm font-medium text-slate-700">{titleCase(decoded)}</span>
      </div>

      {/* Compact leader identity header — portrait + seat + level */}
      <Card className="p-4 border border-slate-200">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            {mla?.photo_url && (
              <img
                src={resolveMediaUrl(mla.photo_url)}
                alt={mla.mla}
                referrerPolicy="no-referrer"
                className="h-14 w-14 rounded-xl object-cover object-top ring-2 ring-slate-100 shrink-0"
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-slate-500 text-xs flex-wrap">
                <MapPin className="h-3.5 w-3.5" />
                <span className="uppercase tracking-wide">
                  {titleCase(decoded)} {isOwnSeat ? scope.levelLabel : 'Constituency'}
                </span>
                {isOwnSeat && describeScope(scope) && (
                  <span className="text-slate-400 normal-case">· {describeScope(scope)}</span>
                )}
                {homeSeat && (
                  <span className="text-violet-600 normal-case font-medium">
                    · viewing {titleCase(viewingSeat)}
                  </span>
                )}
              </div>
              <h1 className="text-xl font-bold text-slate-900 mt-0.5">
                {mla ? mla.mla : 'No leader on record'}
              </h1>
            </div>
          </div>
          {/* A statewide leader gets both views: their own seat (the default —
              it is what they look at first) and the whole state. */}
          {homeSeat && (
            <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-semibold">
              {[
                { key: 'own', label: titleCase(homeSeat), hint: 'Own constituency' },
                { key: 'state', label: titleCase(scope.stateName || decoded), hint: 'All constituencies' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  title={opt.hint}
                  onClick={() => setScopeMode(opt.key)}
                  className={`px-3 py-1.5 transition-colors ${
                    scopeMode === opt.key
                      ? 'bg-violet-600 text-white'
                      : 'bg-white text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          {mla && (
            <div className="flex items-center gap-2">
              {mla.party && <Badge className={`border ${partyStyle}`}>{mla.party}</Badge>}
              {mla.alliance && <Badge variant="outline" className="border-slate-300 text-slate-600">{mla.alliance}</Badge>}
              {/* Head-to-head needs a rival seat to compare against — a
                  single-politician tenant has none. */}
              {canCompare && (
                <button
                  type="button"
                  onClick={() => setCompareOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-br from-indigo-600 to-violet-600 text-white px-3 py-1.5 text-sm font-semibold shadow-sm hover:from-indigo-500 hover:to-violet-500 transition-all active:scale-95"
                >
                  <Swords className="h-4 w-4" /> Draw Comparison
                </button>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Voter Profiling (left) + Social Media Narrative (right).
          Side-by-side on wide screens (xl+), stacks on smaller. */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
        <div className="min-w-0">
          <VoterProfilePanel
            dense
            sectionNumber={1}
            profile={voterProfile}
            loading={voterProfileLoading}
            topIssues={topIssues}
            constituencyDisplayName={titleCase(viewingSeat)}
          />
        </div>
        <div className="min-w-0">
          <SocialNarrativePanel
            dense
            sectionNumber={2}
            constituency={viewingSeat}
          />
        </div>
      </div>

      {/* Detail tabs — grievances / alerts / negative mentions for this seat */}
      <Card className="p-4 border border-slate-200">
        <Tabs defaultValue="grievances" className="w-full">
          <TabsList className="grid w-full grid-cols-3 max-w-xl">
            <TabsTrigger value="grievances">Grievances ({grievances.length})</TabsTrigger>
            <TabsTrigger value="alerts">Alerts ({alerts.length})</TabsTrigger>
            <TabsTrigger value="negative">Negative Mentions</TabsTrigger>
          </TabsList>

          <TabsContent value="grievances" className="mt-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-xs text-slate-500">
                Citizen grievances + social-media reports detected for{' '}
                <span className="font-medium text-slate-700">{titleCase(viewingSeat)}</span>
              </div>
              <Link
                to={`/grievances?location=${encodeURIComponent(titleCase(viewingSeat))}`}
                className="text-xs text-blue-600 hover:underline"
              >
                Open in Grievances →
              </Link>
            </div>

            {loading ? (
              <div className="h-40 flex items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
              </div>
            ) : error ? (
              <div className="text-sm text-red-600 py-8 text-center">{error}</div>
            ) : grievances.length === 0 ? (
              <div className="text-sm text-slate-500 py-10 text-center">
                No social-media content detected for this constituency yet.
              </div>
            ) : (
              // Masonry (Pinterest-style) layout: CSS columns let each card keep
              // its natural height instead of a rigid row-grid stretching every
              // card to match its tallest neighbour.
              <div className="columns-1 md:columns-2 xl:columns-3 gap-3 [column-fill:_balance]">
                {grievances.map((g) => (
                  <div key={g._id || g.id} className="break-inside-avoid mb-3">
                    <GrievanceCard
                      grievance={g}
                      onAction={handleAction}
                      getProxiedMediaUrl={getProxiedMediaUrl}
                      compact
                    />
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="alerts" className="mt-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-xs text-slate-500">
                Security & political alerts referencing{' '}
                <span className="font-medium text-slate-700">{titleCase(viewingSeat)}</span>
              </div>
              <Link
                to={`/alerts?search=${encodeURIComponent(titleCase(viewingSeat))}`}
                className="text-xs text-blue-600 hover:underline"
              >
                Open in Alerts →
              </Link>
            </div>

            {alertsLoading ? (
              <div className="h-40 flex items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
              </div>
            ) : alerts.length === 0 ? (
              <div className="text-sm text-slate-500 py-10 text-center">
                No alerts mention this constituency in the active window.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {alerts.slice(0, 30).map((a) => (
                  <AlertItem key={a.id || a._id} alert={a} />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="negative" className="mt-4">
            <div className="text-xs text-slate-500 mb-3">
              Most recent negative public mentions for{' '}
              <span className="font-medium text-slate-700">{titleCase(viewingSeat)}</span>
            </div>

            {recentNegative.length === 0 ? (
              <div className="text-sm text-slate-500 py-10 text-center">
                No negative mentions captured in the active window.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {recentNegative.map((item, idx) => (
                  <NegativeMentionItem key={idx} item={item} />
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </Card>

      <GrievanceAnalysisModal
        open={isAnalysisOpen}
        onClose={() => setIsAnalysisOpen(false)}
        grievance={analysisGrievance}
        onRiskLevelChange={canManageSpecialGrievanceUi ? handleRiskLevelChange : undefined}
        onSentimentChange={canManageSpecialGrievanceUi ? handleSentimentChange : undefined}
      />

      {canCompare && (
        <CompareModal
          open={compareOpen}
          onClose={() => setCompareOpen(false)}
          me={mla}
        />
      )}
    </div>
  );
};

export default MlaProfile;
