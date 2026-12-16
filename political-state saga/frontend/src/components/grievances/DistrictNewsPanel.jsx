import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Newspaper, Loader2, MapPin, ArrowRight, X, AlertTriangle } from 'lucide-react';

import api from '../../lib/api';
import { RssNewsCard } from './RssNewsCard';

/**
 * DistrictNewsPanel — newspaper coverage of the district a seat sits in.
 *
 * Answers "which paper is writing about our area, and what are they saying?":
 * a per-outlet breakdown across the whole district, and clicking an outlet shows
 * exactly its articles as the proof behind its row.
 *
 * The seat → district mapping is the backend's (it reads this tenant's own
 * location_config), so this component never guesses one.
 *
 * ── ONE DEPARTURE FROM THE KARNATAKA CLONE ────────────────────────────────────
 * The clone's bars split on article TONE — positive/moderate/negative text. This
 * one splits on the CLIENT-relative reading and shows what is unscored as its own
 * grey segment, because those are different questions: "CM's rival charged with
 * fraud" is negative text and good news for the client opposing that rival. See
 * THE ONE RULE. When most of a district's rows predate the stance pipeline the
 * panel says so rather than presenting legacy tone as a client verdict.
 */

const PAGE_SIZE = 6;
const LOW_COVERAGE_PCT = 50;

const selectCls =
  'text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-violet-400/30 focus:border-violet-400 bg-white';

/**
 * District totals from the per-outlet buckets.
 *
 * Exported because this is where THE ONE RULE is either kept or broken in the UI:
 * `unscored` is derived as the remainder and carried as its own number, so a row
 * the pipeline never read cannot be drawn as neutral.
 */
export const sumOutlets = (outlets = []) => outlets.reduce((acc, o) => {
  const c = o.client || {};
  const unscored = Math.max(0, (o.count || 0) - (c.positive || 0) - (c.neutral || 0) - (c.negative || 0));
  return {
    total: acc.total + (o.count || 0),
    positive: acc.positive + (c.positive || 0),
    neutral: acc.neutral + (c.neutral || 0),
    negative: acc.negative + (c.negative || 0),
    unscored: acc.unscored + unscored,
    fromClient: acc.fromClient + ((o.coverage && o.coverage.from_client_sentiment) || 0),
  };
}, { total: 0, positive: 0, neutral: 0, negative: 0, unscored: 0, fromClient: 0 });

/** What share of a set carries a real client-relative verdict. */
export const clientRelativeShare = (totals) => (
  totals.total ? Math.round((totals.fromClient / totals.total) * 100) : 0
);

const pctWidth = (n, total) => `${((n || 0) / (total || 1)) * 100}%`;

/** Client-relative split for one outlet row, with unscored kept visible. */
const OutletBar = ({ client, unscored, total }) => (
  <div className="w-20 sm:w-28 h-2 rounded-full overflow-hidden flex bg-slate-100 shrink-0">
    <div style={{ width: pctWidth(client.positive, total), background: '#22c55e' }} />
    <div style={{ width: pctWidth(client.neutral, total), background: '#94a3b8' }} />
    <div style={{ width: pctWidth(client.negative, total), background: '#f43f5e' }} />
    {/* Not folded into neutral: "we have not scored this" is not "this is neutral". */}
    <div style={{ width: pctWidth(unscored, total), background: '#e2e8f0' }} />
  </div>
);

const DistrictNewsPanel = ({ constituencies = [], canDelete = false, onReadMore }) => {
  const [seat, setSeat] = useState('');
  /*
   * Permission comes from THIS endpoint's own answer, not from whether the
   * articles feed happened to be opened first. The prop is only the starting
   * value, and false is the safe one to start from.
   */
  const [canDeleteHere, setCanDeleteHere] = useState(canDelete);
  const [district, setDistrict] = useState(null);
  const [districtResolved, setDistrictResolved] = useState(true);
  const [outlets, setOutlets] = useState([]);
  const [articles, setArticles] = useState([]);
  const [activeSource, setActiveSource] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, pages: 0, total: 0 });
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Default to the first seat this user may open, once the list arrives.
  useEffect(() => {
    if (!seat && constituencies.length > 0) setSeat(constituencies[0]);
  }, [constituencies, seat]);

  const fetchNews = useCallback(async (page = 1, append = false) => {
    if (!seat) return;
    if (append) setLoadingMore(true); else setLoading(true);
    setErrorMessage('');
    try {
      const params = { page, limit: PAGE_SIZE };
      if (activeSource) params.source = activeSource;
      const res = await api.get(`/news/constituency/${encodeURIComponent(seat)}`, { params });

      setDistrict(res.data?.district ?? null);
      setDistrictResolved(res.data?.district_resolved !== false);
      if (typeof res.data?.can_delete === 'boolean') setCanDeleteHere(res.data.can_delete);
      // District-wide, so it stays put when one outlet is selected.
      setOutlets(Array.isArray(res.data?.outlets) ? res.data.outlets : []);
      setArticles((prev) => (append ? [...prev, ...(res.data?.articles || [])] : (res.data?.articles || [])));
      setPagination(res.data?.pagination || { page: 1, pages: 0, total: 0 });
    } catch (err) {
      if (!append) {
        setArticles([]);
        setOutlets([]);
      }
      setErrorMessage(
        err?.response?.status === 403
          ? 'This constituency is outside your assigned scope.'
          : (err?.response?.data?.message || 'Could not load district news.'),
      );
    } finally {
      if (append) setLoadingMore(false); else setLoading(false);
    }
  }, [seat, activeSource]);

  useEffect(() => { fetchNews(1, false); }, [fetchNews]);

  const handleDelete = async (article) => {
    const id = article?._id;
    if (!id) return;
    try {
      await api.delete(`/news/${id}`);
      setArticles((prev) => prev.filter((a) => a._id !== id));
      // Refetch so the outlet counts follow the deletion instead of going stale.
      fetchNews(1, false);
    } catch (err) {
      setErrorMessage('Could not delete that article.');
    }
  };

  const totals = useMemo(() => sumOutlets(outlets), [outlets]);

  const clientRelativePct = clientRelativeShare(totals);

  return (
    <div className="space-y-3">
      {/* ── Header + seat picker ── */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-bold text-slate-800 flex items-center gap-2 flex-wrap">
            District News Coverage
            {district && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-full px-2 py-0.5">
                <MapPin className="h-3 w-3" /> {district} district
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500">
            Which newspapers cover this seat&rsquo;s district — click a paper to read what it published.
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={seat}
            onChange={(e) => { setSeat(e.target.value); setActiveSource(null); }}
            className={selectCls}
            aria-label="Constituency"
          >
            {constituencies.length === 0 && <option value="">No constituencies available</option>}
            {constituencies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {totals.total > 0 && (
            <span className="text-[11px] text-slate-400 whitespace-nowrap">
              {totals.total} article{totals.total === 1 ? '' : 's'}
            </span>
          )}
        </div>
      </div>

      {errorMessage && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs font-semibold text-rose-700">
          {errorMessage}
        </div>
      )}

      {/* A seat whose district is unknown is said out loud — it is a configuration
          gap, not an absence of coverage. */}
      {!loading && !errorMessage && seat && !districtResolved && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            No district is recorded for <span className="font-semibold">{seat}</span>, so its coverage cannot be
            grouped. Set the district on this seat in the tenant&rsquo;s location settings.
          </span>
        </div>
      )}

      {/* ── Coverage by outlet ── */}
      {!loading && outlets.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wide flex items-center gap-1">
              <Newspaper className="h-3 w-3" /> Coverage by outlet · {district || 'district'}
            </div>
            <div className="flex items-center gap-2.5 text-[10px] font-semibold">
              <span className="text-emerald-600">{totals.positive} good for us</span>
              <span className="text-slate-500">{totals.neutral} neutral</span>
              <span className="text-rose-600">{totals.negative} against us</span>
              {totals.unscored > 0 && <span className="text-slate-400">{totals.unscored} unscored</span>}
            </div>
          </div>

          <div className="h-2 rounded-full overflow-hidden flex bg-slate-100">
            <div style={{ width: pctWidth(totals.positive, totals.total), background: '#22c55e' }} />
            <div style={{ width: pctWidth(totals.neutral, totals.total), background: '#94a3b8' }} />
            <div style={{ width: pctWidth(totals.negative, totals.total), background: '#f43f5e' }} />
            <div style={{ width: pctWidth(totals.unscored, totals.total), background: '#e2e8f0' }} />
          </div>

          {/* The one case where these numbers should not be read as client-relative. */}
          {totals.total > 0 && clientRelativePct < LOW_COVERAGE_PCT && (
            <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1">
              Only {clientRelativePct}% of these articles carry a client-relative verdict; the rest fall back to
              the tone of the headline.
            </p>
          )}

          <div className="space-y-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => setActiveSource(null)}
              className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 border text-left transition-colors ${
                activeSource === null ? 'border-violet-300 bg-violet-50' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <span className="text-xs font-semibold text-slate-700 flex-1">All papers</span>
              <span className="text-[10px] font-bold text-slate-500 w-8 text-right">{totals.total}</span>
            </button>

            {outlets.map((o) => {
              const c = o.client || {};
              const count = o.count || 0;
              const unscored = Math.max(0, count - (c.positive || 0) - (c.neutral || 0) - (c.negative || 0));
              const isActive = activeSource === o.source_name;
              return (
                <button
                  key={o.source_name}
                  type="button"
                  onClick={() => setActiveSource(isActive ? null : o.source_name)}
                  title={`Show ${count} article${count === 1 ? '' : 's'} from ${o.source_name}`}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 border text-left transition-colors ${
                    isActive ? 'border-slate-900 bg-slate-50' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <span className="text-xs font-semibold text-slate-700 flex-1 min-w-0 truncate">{o.source_name}</span>
                  {c.negative > 0 && (
                    <span className="text-[10px] font-bold text-rose-600 shrink-0">{c.negative} against</span>
                  )}
                  <OutletBar client={c} unscored={unscored} total={count || 1} />
                  <span className="text-[10px] font-bold text-slate-500 w-6 text-right shrink-0">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── The articles behind the rows ── */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 flex items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
        </div>
      ) : articles.length === 0 ? (
        !errorMessage && (
          <div className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col items-center gap-2 text-center">
            <Newspaper className="h-8 w-8 text-slate-300" />
            <div className="text-sm font-medium text-slate-600">
              No district news collected yet{district ? ` for ${district}` : ''}.
            </div>
          </div>
        )
      ) : (
        <>
          {activeSource && (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span>
                Showing <span className="font-semibold text-slate-800">{pagination.total}</span> from{' '}
                <span className="font-semibold text-slate-800">{activeSource}</span>
              </span>
              <button
                type="button"
                onClick={() => setActiveSource(null)}
                className="inline-flex items-center gap-1 text-violet-600 hover:text-violet-700 font-medium"
              >
                <X className="h-3 w-3" /> clear
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {articles.map((a, i) => (
              <RssNewsCard
                key={a._id || a.source_url || i}
                article={a}
                canDelete={canDeleteHere}
                onDelete={handleDelete}
                onReadMore={onReadMore}
              />
            ))}
          </div>

          {pagination.page < pagination.pages && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => fetchNews(pagination.page + 1, true)}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 px-4 py-2 text-xs font-semibold hover:bg-violet-100 transition-colors disabled:opacity-50"
              >
                {loadingMore
                  ? (<><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</>)
                  : (<>Load more <ArrowRight className="h-3.5 w-3.5" /></>)}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default DistrictNewsPanel;
