import React, { useCallback, useMemo, useState } from 'react';
import { Search, Globe, ExternalLink, Clock, Loader2, Newspaper, X, CalendarDays } from 'lucide-react';
import { format } from 'date-fns';

import api from '../../lib/api';

/**
 * WebArticlesLiveTab — the "Live" view of Mentions → RSS News.
 *
 * The stored view answers "what have we collected about us?". This one answers
 * "what is out there right now?": an operator types keywords, the backend queries
 * Google News on the spot, and the results come back unstored.
 *
 * TWO DEPARTURES FROM THE KARNATAKA CLONE, both deliberate:
 *
 * 1. NO VERDICT CHIP. The clone renders live results through RssNewsCard, the same
 *    card the stored feed uses — which draws a stance/sentiment chip. A live result
 *    has been through no pipeline at all, so that chip reads a verdict off an empty
 *    object and lands on "neutral". RULE 2: a missing value is not good news. These
 *    cards say "Not analysed" once, plainly, and show no chip.
 *
 * 2. SUGGESTED SEARCHES COME FROM THE TENANT. The clone hardcodes six Karnataka
 *    queries naming its own client's leaders. Ours are this tenant's own RSS
 *    keywords, so the chips are relevant per tenant instead of naming another
 *    state's politicians.
 *
 * The source and date-range filters run in the browser over the fetched set, as in
 * the clone: one request, then narrowing without re-querying Google.
 */

const RESULT_LIMIT = 40;
const MAX_SUGGESTIONS = 6;

const inputCls =
  'w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-400/30 focus:border-violet-400';
const selectCls =
  'text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-violet-400/30 focus:border-violet-400 bg-white';

/** One live result. Deliberately plainer than RssNewsCard — see note 1 above. */
export const LiveArticleCard = ({ article }) => (
  <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-2 hover:border-violet-300 transition-colors">
    <div className="flex items-center gap-2 flex-wrap">
      <span className="flex items-center gap-1 text-[11px] font-semibold text-violet-700">
        <Globe className="h-3 w-3" />
        {article.source || 'Unknown source'}
      </span>
      {/*
        * Stated, not implied. Without this a reader would reasonably assume these
        * results were scored like the stored ones beside them.
        */}
      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">
        Not analysed
      </span>
    </div>

    <h4 className="text-sm font-bold text-slate-900 leading-snug">{article.title}</h4>

    {article.summary && (
      <p className="text-xs text-slate-600 leading-relaxed line-clamp-3">{article.summary}</p>
    )}

    <div className="flex items-center justify-between gap-2 pt-1 mt-auto border-t border-slate-100">
      <span className="flex items-center gap-1 text-[11px] text-slate-500">
        <Clock className="h-3 w-3" />
        {/* No readable date stays "Date unknown" rather than becoming today. */}
        {article.publishedAt ? format(new Date(article.publishedAt), 'dd MMM yyyy, h:mm a') : 'Date unknown'}
      </span>
      {article.url && (
        <a
          href={article.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-[11px] font-semibold text-violet-700 hover:text-violet-900"
        >
          Open <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  </div>
);

const WebArticlesLiveTab = ({ suggestions = [] }) => {
  const [searchText, setSearchText] = useState('');
  const [articles, setArticles] = useState([]);
  const [sourceFilter, setSourceFilter] = useState('all');
  const [dateRange, setDateRange] = useState({ start: '', end: '' });
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  // Which query produced `articles`. Drives the empty state, so that "no results"
  // and "nothing searched yet" cannot be confused for one another.
  const [lastQuery, setLastQuery] = useState('');

  const quickQueries = useMemo(
    () => [...new Set(suggestions.filter(Boolean).map(String))].slice(0, MAX_SUGGESTIONS),
    [suggestions],
  );

  const runSearch = useCallback(async (overrideQuery) => {
    const query = (typeof overrideQuery === 'string' ? overrideQuery : searchText).trim();
    if (query.length < 2) {
      setErrorMessage('Enter at least two characters to search.');
      setArticles([]);
      setLastQuery('');
      return;
    }

    setIsLoading(true);
    setErrorMessage('');
    try {
      const res = await api.get('/web-articles/search', { params: { q: query, limit: RESULT_LIMIT } });
      setArticles(Array.isArray(res.data?.articles) ? res.data.articles : []);
      setSourceFilter('all');
      setLastQuery(query);
    } catch (err) {
      setArticles([]);
      setLastQuery(query);
      setErrorMessage(
        err?.response?.data?.message || 'Could not reach the news search service. Try again in a moment.',
      );
    } finally {
      setIsLoading(false);
    }
  }, [searchText]);

  const sources = useMemo(
    () => [...new Set(articles.map((a) => a.source).filter(Boolean))].sort(),
    [articles],
  );

  const visible = useMemo(() => {
    const start = dateRange.start ? new Date(`${dateRange.start}T00:00:00`) : null;
    const end = dateRange.end ? new Date(`${dateRange.end}T23:59:59.999`) : null;

    return articles.filter((a) => {
      if (sourceFilter !== 'all' && a.source !== sourceFilter) return false;
      if (!start && !end) return true;
      /*
       * A result with no readable date is EXCLUDED once a range is set, not kept.
       * Keeping it would mean the range quietly did not apply to part of the list;
       * the count below says how many are showing, so the drop is visible.
       */
      if (!a.publishedAt) return false;
      const published = new Date(a.publishedAt);
      if (start && published < start) return false;
      if (end && published > end) return false;
      return true;
    });
  }, [articles, sourceFilter, dateRange]);

  const hasFilters = sourceFilter !== 'all' || Boolean(dateRange.start) || Boolean(dateRange.end);
  const clearFilters = () => {
    setSourceFilter('all');
    setDateRange({ start: '', end: '' });
  };

  return (
    <div className="space-y-3">
      {/* ── Search + filters ── */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 space-y-3">
        <p className="text-[11px] text-slate-500">
          Searches the public web on demand. Results are shown once and not stored, so they carry no
          sentiment, stance or location.
        </p>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') runSearch(); }}
              placeholder="Search keywords across news sites..."
              className={inputCls}
            />
          </div>
          <button
            type="button"
            onClick={() => runSearch()}
            disabled={isLoading}
            className="text-xs font-semibold px-4 py-1.5 rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isLoading ? 'Searching…' : 'Search'}
          </button>
        </div>

        {quickQueries.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">
              Your keywords
            </span>
            {quickQueries.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => { setSearchText(q); runSearch(q); }}
                className="text-[11px] px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-100 hover:bg-violet-100 font-semibold"
              >
                {q}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-slate-100">
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className={selectCls}
            aria-label="Filter by source"
          >
            <option value="all">All Sources</option>
            {sources.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>

          <span className="flex items-center gap-1 text-[11px] text-slate-500">
            <CalendarDays className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="date"
              value={dateRange.start}
              onChange={(e) => setDateRange((r) => ({ ...r, start: e.target.value }))}
              className={selectCls}
              aria-label="Published from"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date"
              value={dateRange.end}
              onChange={(e) => setDateRange((r) => ({ ...r, end: e.target.value }))}
              className={selectCls}
              aria-label="Published to"
            />
          </span>

          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-violet-700 border border-slate-200 rounded-lg px-2 py-1"
            >
              <X className="h-3 w-3" /> Clear filters
            </button>
          )}

          {articles.length > 0 && (
            <span className="ml-auto text-[11px] text-slate-500">
              Showing {visible.length} of {articles.length}
            </span>
          )}
        </div>
      </div>

      {/* ── Results ── */}
      {errorMessage && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs font-semibold text-rose-700">
          {errorMessage}
        </div>
      )}

      {isLoading && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-6 flex items-center gap-2 text-xs text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
          Searching news sites…
        </div>
      )}

      {!isLoading && visible.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {visible.map((a) => <LiveArticleCard key={a.url || a.id} article={a} />)}
        </div>
      )}

      {!isLoading && !errorMessage && visible.length === 0 && (
        <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl px-4 py-12 text-center space-y-1">
          <Newspaper className="h-7 w-7 text-slate-400 mx-auto" />
          {!lastQuery ? (
            <>
              <p className="text-sm font-semibold text-slate-700">Search the web for a keyword</p>
              <p className="text-xs text-slate-500">
                {quickQueries.length > 0
                  ? 'Pick one of your keywords above or type your own.'
                  : 'Type a name, place or issue to see what is being published.'}
              </p>
            </>
          ) : articles.length === 0 ? (
            <>
              <p className="text-sm font-semibold text-slate-700">Nothing found for “{lastQuery}”.</p>
              <p className="text-xs text-slate-500">Try broader terms or drop a keyword.</p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-700">No results match these filters.</p>
              <p className="text-xs text-slate-500">
                {articles.length} result{articles.length === 1 ? '' : 's'} for “{lastQuery}” are hidden by the
                source or date filter.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default WebArticlesLiveTab;
