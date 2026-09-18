import React, { useState, useCallback, useEffect, useRef } from 'react';
import api from '../lib/api';
import { toast } from 'sonner';
import {
  Search, RefreshCw, Loader2, Newspaper, MapPin, Globe, Calendar,
  ExternalLink, BookOpen, Clock, AlertTriangle, Zap, Tags, Plus, X, Trash2,
} from 'lucide-react';
import { Button } from '../components/ui/button';
import { cn } from '../lib/utils';
import { format } from 'date-fns';

// ── Keyword helpers ───────────────────────────────────────────────────────────
// Exported and kept free of React so they can be unit-tested directly, the
// same way AlertCards.jsx exports its media helpers. The normalization here
// mirrors services/keywords_service.py's normalize_text(): NFKC + collapsed
// whitespace + trim, and nothing that would damage a non-Latin script. The
// server normalizes again and is the authority; this only stops an obviously
// empty or duplicate entry before it costs a round trip.

export function normalizeKeywordInput(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function keywordMatchKey(value) {
  // toLowerCase() is JavaScript's nearest equivalent to Python's casefold()
  // for this purpose, and is a no-op for Telugu/Hindi — which is correct.
  return normalizeKeywordInput(value).toLowerCase();
}

/** "ENGLISH KEYWORDS (5)" — the section heading in the reference design. */
export function keywordSectionLabel(language, count) {
  return `${String(language || '').toUpperCase()} KEYWORDS (${count ?? 0})`;
}

/** True when this language already holds an equivalent keyword. */
export function hasKeyword(section, candidate) {
  const key = keywordMatchKey(candidate);
  if (!key) return false;
  return (section?.keywords || []).some(k => keywordMatchKey(k.value) === key);
}

/** Flattens the API's language sections into the Articles Feed dropdown. */
export function flattenKeywordOptions(languages) {
  const out = [];
  (languages || []).forEach(section => {
    if (section?.enabled === false) return;  // disabled sections are not filterable
    (section.keywords || []).forEach(k => {
      out.push({ id: k.id, value: k.value, language: section.language });
    });
  });
  return out;
}

function timeAgo(date) {
  if (!date) return '';
  const diff = Date.now() - new Date(date).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ── Article Card ──────────────────────────────────────────────────────────────
const ArticleCard = ({ article, onReadMore }) => {
  const [imgError, setImgError] = useState(false);
  const locationLabel = [article.district, article.state].filter(Boolean).join(', ');
  const pubDate = article.published_at ? new Date(article.published_at) : null;

  return (
    <div
      className="bg-white rounded-2xl border border-slate-200 shadow-sm hover:shadow-lg hover:border-blue-300 hover:-translate-y-0.5 transition-all duration-200 overflow-hidden flex flex-col group cursor-pointer"
      onClick={() => onReadMore?.(article)}
    >
      {/* Image */}
      <div className="relative w-full h-44 shrink-0 overflow-hidden bg-gradient-to-br from-slate-100 to-blue-50">
        {article.image_url && !imgError ? (
          <img
            src={article.image_url} alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2">
            <Newspaper className="h-10 w-10 text-blue-200" />
            <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wider">No Image</span>
          </div>
        )}
        {article.country && (
          <span className="absolute top-2.5 left-2.5 text-[10px] font-bold px-2 py-0.5 rounded-full shadow-md bg-blue-600 text-white">
            {article.country}
          </span>
        )}
        {article.language && (
          <span className="absolute top-2.5 right-2.5 text-[10px] font-bold px-2 py-0.5 rounded-full border bg-white/90 backdrop-blur-sm text-slate-600 border-slate-200">
            {article.language}
          </span>
        )}
        {locationLabel && (
          <span className="absolute bottom-2.5 left-2.5 flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-black/50 text-white backdrop-blur-sm">
            <MapPin className="h-2.5 w-2.5" />{locationLabel}
          </span>
        )}
      </div>

      {/* Content */}
      <div className="flex flex-col flex-1 p-4 gap-2.5 min-w-0">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Globe className="h-3 w-3 text-blue-400 shrink-0" />
            <span className="text-[11px] font-semibold text-blue-700 truncate">
              {article.source || 'Unknown source'}
            </span>
          </div>
          {pubDate && (
            <span className="flex items-center gap-1 text-[10px] text-slate-400 shrink-0">
              <Clock className="h-2.5 w-2.5" />{timeAgo(pubDate)}
            </span>
          )}
        </div>

        <h3 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2 group-hover:text-blue-700 transition-colors">
          {article.title}
        </h3>

        {article.summary && (
          <p className="text-[11px] text-slate-500 leading-relaxed line-clamp-3 flex-1">
            {article.summary}
          </p>
        )}

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 mt-auto">
          {pubDate && (
            <span className="flex items-center gap-1 text-[10px] text-slate-400">
              <Calendar className="h-2.5 w-2.5" />{format(pubDate, 'dd MMM yyyy')}
            </span>
          )}
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onReadMore?.(article); }}
              className="flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-800 transition-colors"
            >
              <BookOpen className="h-2.5 w-2.5" /> Read More
            </button>
            <a
              href={article.source_url} target="_blank" rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-1 text-[11px] font-bold text-slate-400 hover:text-slate-700 transition-colors"
            >
              <ExternalLink className="h-2.5 w-2.5" /> Source
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Keywords Tab ──────────────────────────────────────────────────────────────
const SUGGESTED_LANGUAGES = [
  'English', 'Telugu', 'Hindi', 'Tamil', 'Kannada', 'Malayalam',
  'Marathi', 'Bengali', 'Gujarati', 'Urdu', 'Punjabi', 'Odia',
];

const KeywordsPanel = ({ config, loading, canManage, onReload }) => {
  const [showLanguageForm, setShowLanguageForm] = useState(false);
  const [showKeywordForm, setShowKeywordForm] = useState(false);
  const [languageInput, setLanguageInput] = useState('English');
  const [keywordLanguage, setKeywordLanguage] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [busy, setBusy] = useState(false);

  const languages = config?.languages || [];
  const existingNames = languages.map(l => l.language);
  const available = SUGGESTED_LANGUAGES.filter(
    l => !existingNames.some(e => keywordMatchKey(e) === keywordMatchKey(l)),
  );

  const openKeywordForm = () => {
    setKeywordLanguage(languages[0]?.language || '');
    setKeywordInput('');
    setShowKeywordForm(true);
  };

  const addLanguage = async () => {
    const language = normalizeKeywordInput(languageInput);
    if (!language) return toast.error('Language is required');
    if (existingNames.some(e => keywordMatchKey(e) === keywordMatchKey(language))) {
      return toast.error(`${language} already exists`);
    }
    setBusy(true);
    try {
      await api.post('/web-articles/keywords/languages', { language });
      toast.success(`${language} added`);
      setShowLanguageForm(false);
      await onReload();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to add language');
    } finally {
      setBusy(false);
    }
  };

  const addKeyword = async () => {
    const language = normalizeKeywordInput(keywordLanguage);
    const keyword = normalizeKeywordInput(keywordInput);
    if (!language) return toast.error('Select a language');
    if (!keyword) return toast.error('Keyword is required');
    const section = languages.find(l => keywordMatchKey(l.language) === keywordMatchKey(language));
    if (hasKeyword(section, keyword)) return toast.error(`"${keyword}" already exists`);

    setBusy(true);
    try {
      await api.post('/web-articles/keywords', { language, keyword });
      toast.success(`"${keyword}" added`);
      setKeywordInput('');
      setShowKeywordForm(false);
      await onReload();   // reloads the config AND the keyword-filtered feed
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to add keyword');
    } finally {
      setBusy(false);
    }
  };

  const removeKeyword = async (kw) => {
    setBusy(true);
    try {
      await api.delete(`/web-articles/keywords/${encodeURIComponent(kw.id)}`);
      toast.success(`"${kw.value}" removed`);
      await onReload();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to remove keyword');
    } finally {
      setBusy(false);
    }
  };

  const removeLanguage = async (section) => {
    // Confirmation before a destructive action, as everywhere else in the app.
    const ok = window.confirm(
      `Remove ${section.language} and its ${section.count} keyword(s)? This cannot be undone.`,
    );
    if (!ok) return;
    setBusy(true);
    try {
      await api.delete(`/web-articles/keywords/languages/${encodeURIComponent(section.language)}`);
      toast.success(`${section.language} removed`);
      await onReload();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to remove language');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 animate-pulse">
        {[...Array(2)].map((_, i) => (
          <div key={i} className="space-y-2">
            <div className="h-3 bg-slate-100 rounded w-40" />
            <div className="flex gap-2">
              {[...Array(4)].map((__, j) => <div key={j} className="h-7 w-24 bg-slate-100 rounded-full" />)}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl">
      {/* Panel header */}
      <div className="flex items-center gap-2 flex-wrap px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <Tags className="h-4 w-4 text-blue-600" />
          <h2 className="text-sm font-black text-slate-900">Keywords</h2>
          {config?.total_keywords > 0 && (
            <span className="text-[11px] text-slate-400">{config.total_keywords} total</span>
          )}
        </div>
        {canManage && (
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy}
              onClick={() => { setLanguageInput(available[0] || ''); setShowLanguageForm(true); }}
              className="h-7 gap-1.5 text-xs text-blue-600 border-blue-200 hover:bg-blue-50">
              <Plus className="h-3 w-3" /> Language
            </Button>
            <Button variant="outline" size="sm" disabled={busy || languages.length === 0}
              onClick={openKeywordForm}
              className="h-7 gap-1.5 text-xs text-blue-600 border-blue-200 hover:bg-blue-50">
              <Plus className="h-3 w-3" /> Add
            </Button>
          </div>
        )}
      </div>

      {/* Add language */}
      {showLanguageForm && (
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1.5">Select Language</label>
          <div className="flex items-center gap-2 flex-wrap">
            <input list="web-articles-language-options" value={languageInput}
              onChange={e => setLanguageInput(e.target.value)} placeholder="English"
              className="flex-1 min-w-[180px] text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30 focus:border-blue-400" />
            <datalist id="web-articles-language-options">
              {available.map(l => <option key={l} value={l} />)}
            </datalist>
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={busy}
              onClick={() => setShowLanguageForm(false)}>Cancel</Button>
            <Button size="sm" className="h-7 text-xs gap-1.5" disabled={busy} onClick={addLanguage}>
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Save
            </Button>
          </div>
        </div>
      )}

      {/* Add keyword */}
      {showKeywordForm && (
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <label className="text-[11px] font-semibold text-slate-600">Language:</label>
              <select value={keywordLanguage} onChange={e => setKeywordLanguage(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
                {languages.map(l => <option key={l.language_key} value={l.language}>{l.language}</option>)}
              </select>
            </div>
            <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
              <label className="text-[11px] font-semibold text-slate-600">Keyword:</label>
              <input value={keywordInput} onChange={e => setKeywordInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addKeyword(); }}
                placeholder="BRICS" autoFocus
                className="flex-1 text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30 focus:border-blue-400" />
            </div>
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={busy}
              onClick={() => setShowKeywordForm(false)}>Cancel</Button>
            <Button size="sm" className="h-7 text-xs gap-1.5" disabled={busy} onClick={addKeyword}>
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Save
            </Button>
          </div>
        </div>
      )}

      {/* Sections */}
      <div className="p-4 space-y-5">
        {languages.length === 0 && (
          <div className="text-center py-10">
            <Tags className="h-10 w-10 mx-auto text-slate-200 mb-2" />
            <h3 className="text-sm font-semibold text-slate-700">No keywords configured</h3>
            <p className="text-xs text-slate-400 mt-1">
              {canManage
                ? 'Add a language, then add keywords to it.'
                : 'Ask an admin to configure Web Articles keywords.'}
            </p>
          </div>
        )}

        {languages.map(section => (
          <div key={section.language_key} className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[11px] font-bold tracking-wider text-slate-500 uppercase">
                {keywordSectionLabel(section.language, section.count)}
              </h3>
              {section.enabled === false && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
                  Disabled
                </span>
              )}
              {canManage && (
                <button type="button" onClick={() => removeLanguage(section)} disabled={busy}
                  title={`Remove ${section.language}`}
                  className="ml-auto flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-red-600 transition-colors disabled:opacity-50">
                  <Trash2 className="h-3 w-3" /> Remove language
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {section.keywords.length === 0 && (
                <span className="text-xs text-slate-400">No keywords yet.</span>
              )}
              {section.keywords.map(kw => (
                <span key={kw.id}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-100">
                  {kw.value}
                  {canManage && (
                    <button type="button" onClick={() => removeKeyword(kw)} disabled={busy}
                      title={`Remove ${kw.value}`}
                      className="text-blue-400 hover:text-red-600 transition-colors disabled:opacity-50">
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// ── Main Page ─────────────────────────────────────────────────────────────────
const WebArticles = () => {
  const [articles,    setArticles]    = useState([]);
  const [loading,     setLoading]     = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pagination,  setPagination]  = useState({ page: 1, pages: 1, total: 0, limit: 20 });
  const [canScrape,     setCanScrape]     = useState(false);
  const [scrapeRunning, setScrapeRunning] = useState(false);
  const [scraping,      setScraping]      = useState(false);

  // Filters — one per query parameter the API accepts.
  // `searchInput` is what the user is typing RIGHT NOW and is the only thing
  // the text box is bound to; `search` is the debounced copy that actually
  // triggers a request. They have to be separate: binding the box to a value
  // that only updates 400ms later means every unrelated re-render (the 30s
  // poll, a finished fetch, the keyword config arriving) resets the box to
  // the stale value mid-typing, which is what made entering a keyword feel
  // like the letters were lagging or being swallowed.
  const [searchInput, setSearchInput] = useState('');
  const [search,   setSearch]   = useState('');
  const [country,  setCountry]  = useState('all');
  const [language, setLanguage] = useState('all');
  const [state,    setState]    = useState('all');
  const [district, setDistrict] = useState('all');
  const [source,   setSource]   = useState('all');
  // A SAVED keyword, picked from this tenant's configuration. Deliberately
  // separate state from `search` (the free-text box): they narrow the feed
  // together, and clearing one must not clear the other.
  const [keyword,  setKeyword]  = useState('all');

  const [sources, setSources] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [readArticle, setReadArticle] = useState(null);

  // ── Tabs + keyword configuration ──────────────────────────────────────────
  const [activeTab, setActiveTab] = useState('feed');
  const [keywordConfig, setKeywordConfig] = useState({ languages: [], total_keywords: 0 });
  const [keywordsLoading, setKeywordsLoading] = useState(false);
  const [canManageKeywords, setCanManageKeywords] = useState(false);
  // True when the server narrowed the feed to the configured keywords.
  const [keywordFiltered, setKeywordFiltered] = useState(false);

  const searchTimer = useRef(null);  // kept for the cleanup below
  const pollTimer   = useRef(null);
  const latestIdRef = useRef(null);

  const filtersActive = search || country !== 'all' || language !== 'all'
    || state !== 'all' || district !== 'all' || source !== 'all' || keyword !== 'all';

  const clearFilters = () => {
    setSearchInput(''); setSearch(''); setCountry('all'); setLanguage('all');
    setState('all'); setDistrict('all'); setSource('all'); setKeyword('all');
  };

  // Only enabled sections are offered as filters — see flattenKeywordOptions.
  const keywordOptions = flattenKeywordOptions(keywordConfig.languages);

  // Options come from the source registry, so they are populated before
  // anything has been scraped.
  const uniq = (values) => [...new Set(values.filter(Boolean))].sort();
  const countries = uniq(sources.map(s => s.country));
  const languages = uniq(sources.map(s => s.language));
  const states    = uniq(sources.map(s => s.state));

  // Narrow the (long) source list to what the other filters can still match,
  // so picking a country doesn't leave 300+ irrelevant sources listed.
  const visibleSources = sources.filter(s => (
    (country === 'all'  || s.country === country) &&
    (language === 'all' || s.language === language) &&
    (state === 'all'    || s.state === state)
  ));

  // ── Filter options (registry sources + detected districts) ────────────────
  const fetchSources = useCallback(async () => {
    try {
      const res = await api.get('/web-articles/sources');
      setSources(Array.isArray(res.data?.sources) ? res.data.sources : []);
      setDistricts(Array.isArray(res.data?.districts) ? res.data.districts : []);
    } catch (err) {
      console.error('[WebArticles] fetch sources error:', err);
    }
  }, []);

  useEffect(() => { fetchSources(); }, [fetchSources]);

  // Debounce typing -> query. The box itself is never waiting on this: it
  // renders `searchInput` immediately, and only the REQUEST is delayed.
  useEffect(() => {
    searchTimer.current = setTimeout(() => setSearch(searchInput), 400);
    return () => clearTimeout(searchTimer.current);
  }, [searchInput]);

  // ── Keyword configuration ─────────────────────────────────────────────────
  // Loaded on mount, not only when the Keywords tab opens, because the
  // Articles Feed keyword dropdown needs it too.
  const fetchKeywords = useCallback(async () => {
    setKeywordsLoading(true);
    try {
      const res = await api.get('/web-articles/keywords');
      setKeywordConfig({
        languages: Array.isArray(res.data?.languages) ? res.data.languages : [],
        total_keywords: res.data?.total_keywords || 0,
      });
      // The server decides this; the flag only drives what the UI offers.
      // Every write is authorized again by the backend regardless.
      setCanManageKeywords(!!res.data?.can_manage);
    } catch (err) {
      console.error('[WebArticles] fetch keywords error:', err);
    } finally {
      setKeywordsLoading(false);
    }
  }, []);

  useEffect(() => { fetchKeywords(); }, [fetchKeywords]);

  // ── Fetch articles ─────────────────────────────────────────────────────────
  const fetchArticles = useCallback(async (page = 1, append = false) => {
    if (page === 1) setLoading(true);
    else setLoadingMore(true);
    try {
      const res = await api.get('/web-articles', {
        params: {
          page, limit: 20,
          search:   search   || undefined,
          country:  country  !== 'all' ? country  : undefined,
          language: language !== 'all' ? language : undefined,
          state:    state    !== 'all' ? state    : undefined,
          district: district !== 'all' ? district : undefined,
          source:   source   !== 'all' ? source   : undefined,
          keyword:  keyword  !== 'all' ? keyword  : undefined,
        },
      });
      const { articles: data = [], pagination: pg, can_scrape, scrape_running,
              keyword_filtered } = res.data;
      setKeywordFiltered(!!keyword_filtered);
      setArticles(prev => append ? [...prev, ...data] : data);
      if (!append && data.length) latestIdRef.current = data[0]._id;
      setPagination(pg || { page: 1, pages: 1, total: 0, limit: 20 });
      setCanScrape(!!can_scrape);
      setScrapeRunning(!!scrape_running);
    } catch (err) {
      console.error('[WebArticles] fetch error:', err);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [search, country, language, state, district, source, keyword]);

  // The keyword set decides what the feed shows, so a change to it has to
  // refresh BOTH — otherwise adding a keyword appears to do nothing until the
  // user reloads the page.
  const reloadKeywordsAndFeed = useCallback(async () => {
    await fetchKeywords();
    await fetchArticles(1, false);
  }, [fetchKeywords, fetchArticles]);

  // Initial load + filter changes
  useEffect(() => {
    setArticles([]);
    latestIdRef.current = null;
    fetchArticles(1, false);
  }, [search, country, language, state, district, source, keyword, fetchArticles]);

  // Silent background poll every 30s — same shape as PoliceRssNews's poll
  useEffect(() => {
    pollTimer.current = setInterval(async () => {
      try {
        const res = await api.get('/web-articles', {
          params: {
            page: 1, limit: 20,
            search:   search   || undefined,
            country:  country  !== 'all' ? country  : undefined,
            language: language !== 'all' ? language : undefined,
            state:    state    !== 'all' ? state    : undefined,
            district: district !== 'all' ? district : undefined,
            source:   source   !== 'all' ? source   : undefined,
            keyword:  keyword  !== 'all' ? keyword  : undefined,
          },
        });
        const { articles: data = [], pagination: pg, can_scrape, scrape_running,
                keyword_filtered } = res.data;
        setCanScrape(!!can_scrape);
        setScrapeRunning(!!scrape_running);
        setKeywordFiltered(!!keyword_filtered);
        if (!data.length) return;
        const newestId = data[0]._id;
        if (!latestIdRef.current) { latestIdRef.current = newestId; return; }
        if (newestId === latestIdRef.current) return;
        setArticles(prev => {
          const existingIds = new Set(prev.map(a => a._id));
          const fresh = data.filter(a => !existingIds.has(a._id));
          if (!fresh.length) return prev;
          return [...fresh, ...prev];
        });
        setPagination(p => ({ ...p, total: pg?.total ?? p.total }));
        latestIdRef.current = newestId;
      } catch (_) {}
    }, 30000);
    return () => clearInterval(pollTimer.current);
  }, [search, country, language, state, district, source, keyword]);

  // ── Trigger scrape ─────────────────────────────────────────────────────────
  const handleScrapeNow = async () => {
    setScraping(true);
    try {
      const res = await api.post('/web-articles/scrape');
      toast.success(res.data?.message || 'Scrape started');
      setScrapeRunning(true);
    } catch (err) {
      const status = err?.response?.status;
      if (status === 409) toast.error('A scrape is already running');
      else if (status === 403) toast.error('Not authorized to trigger a scrape');
      else toast.error(err?.response?.data?.message || 'Failed to start scrape');
    } finally {
      setScraping(false);
    }
  };

  return (
    <div className="p-4 space-y-4 min-h-screen bg-slate-50">

      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="p-2 bg-blue-100 rounded-xl">
          <Newspaper className="h-5 w-5 text-blue-600" />
        </div>
        <div>
          <h1 className="text-lg font-black text-slate-900">Web Articles</h1>
          <p className="text-xs text-slate-500">
            {sources.length ? `${sources.length} registered sources` : 'Registered news sources'}
            {pagination.total > 0 && ` · ${pagination.total} articles`}
          </p>
        </div>
      </div>

      {/* ── Tabs ────────────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        {[
          { id: 'feed', label: 'Articles Feed', icon: Newspaper },
          { id: 'keywords', label: 'Keywords', icon: Tags },
        ].map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 -mb-px transition-colors',
              activeTab === tab.id
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-700',
            )}
          >
            <tab.icon className="h-3.5 w-3.5" />
            {tab.label}
            {tab.id === 'keywords' && keywordConfig.total_keywords > 0 && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600">
                {keywordConfig.total_keywords}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* ── Keywords Tab ────────────────────────────────────────────────────── */}
      {activeTab === 'keywords' && (
        <KeywordsPanel
          config={keywordConfig}
          loading={keywordsLoading}
          canManage={canManageKeywords}
          onReload={reloadKeywordsAndFeed}
        />
      )}

      {/* ── Articles Feed Tab ───────────────────────────────────────────────── */}
      {/* Everything below is the feed exactly as it was; only the wrapper and
          the keyword dropdown are new. */}
      {activeTab === 'feed' && (
      <>

      {/* ── Read More Modal ─────────────────────────────────────────────────── */}
      {readArticle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => setReadArticle(null)}>
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            {readArticle.image_url && (
              <div className="w-full h-56 overflow-hidden rounded-t-2xl">
                <img src={readArticle.image_url} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" onError={e => e.target.style.display='none'} />
              </div>
            )}
            <div className="p-6 space-y-4">
              <div className="flex items-center gap-2 flex-wrap">
                {readArticle.country && (
                  <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-blue-600 text-white">
                    {readArticle.country}
                  </span>
                )}
                {readArticle.language && (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
                    {readArticle.language}
                  </span>
                )}
                {(readArticle.district || readArticle.state) && (
                  <span className="flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700">
                    <MapPin className="h-3 w-3" />{[readArticle.district, readArticle.state].filter(Boolean).join(', ')}
                  </span>
                )}
              </div>
              <h2 className="text-lg font-black text-slate-900 leading-snug">{readArticle.title}</h2>
              <div className="flex items-center gap-3 text-xs text-slate-500 flex-wrap border-b border-slate-100 pb-3">
                <span className="flex items-center gap-1 font-semibold text-blue-700"><Globe className="h-3 w-3" />{readArticle.source}</span>
                {readArticle.published_at && (
                  <span className="flex items-center gap-1"><Calendar className="h-3 w-3" />{format(new Date(readArticle.published_at), 'dd MMM yyyy, h:mm a')}</span>
                )}
              </div>
              {readArticle.summary && (
                <p className="text-sm text-slate-700 font-medium leading-relaxed">{readArticle.summary}</p>
              )}
              {readArticle.content && (
                <div className="text-sm text-slate-600 leading-relaxed whitespace-pre-line border-t border-slate-100 pt-3">
                  {readArticle.content}
                </div>
              )}
              <div className="flex items-center gap-3 pt-2">
                <a href={readArticle.source_url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors">
                  <ExternalLink className="h-3.5 w-3.5" /> Open Full Article
                </a>
                <button onClick={() => setReadArticle(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 text-sm font-semibold hover:bg-slate-50 transition-colors">
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Keyword restriction notice ──────────────────────────────────────
          The feed shows only what matches the configured keywords. Saying so
          out loud is what keeps a short feed from looking like a bug. */}
      {keywordFiltered && (
        <div className="flex items-center gap-2 flex-wrap bg-blue-50 border border-blue-100 rounded-xl px-4 py-2">
          <Tags className="h-3.5 w-3.5 text-blue-600 shrink-0" />
          <span className="text-xs text-blue-900">
            Showing articles matching your{' '}
            <span className="font-bold">{keywordConfig.total_keywords}</span>{' '}
            saved keyword{keywordConfig.total_keywords === 1 ? '' : 's'}.
            <span className="text-blue-700/70"> Search to look beyond them.</span>
          </span>
          <button type="button" onClick={() => setActiveTab('keywords')}
            className="ml-auto text-xs font-bold text-blue-700 hover:text-blue-900 transition-colors">
            Manage keywords
          </button>
        </div>
      )}

      {/* ── Filter Bar ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 flex-wrap bg-white border border-slate-200 rounded-xl px-4 py-3">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
          <input
            type="text" placeholder="Search articles..." value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400/30 focus:border-blue-400"
          />
        </div>

        <select value={country} onChange={e => { setCountry(e.target.value); setSource('all'); }}
          className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
          <option value="all">All Countries</option>
          {countries.map(c => <option key={c} value={c}>{c}</option>)}
        </select>

        <select value={language} onChange={e => { setLanguage(e.target.value); setSource('all'); }}
          className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
          <option value="all">All Languages</option>
          {languages.map(l => <option key={l} value={l}>{l}</option>)}
        </select>

        <select value={state} onChange={e => { setState(e.target.value); setSource('all'); }}
          className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
          <option value="all">All States</option>
          {states.map(s => <option key={s} value={s}>{s}</option>)}
        </select>

        {/* Districts are DETECTED per article, so they only exist once
            something has been scraped — hide the control until then. */}
        {districts.length > 0 && (
          <select value={district} onChange={e => setDistrict(e.target.value)}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
            <option value="all">All Districts</option>
            {districts.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        )}

        <select value={source} onChange={e => setSource(e.target.value)}
          className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
          <option value="all">All Sources ({visibleSources.length})</option>
          {visibleSources.map(s => (
            <option key={s.source_id} value={s.source_id}>
              {s.source}{s.count ? ` (${s.count})` : ''}
            </option>
          ))}
        </select>

        {/* Saved keywords — separate from the free-text search box above. */}
        {keywordOptions.length > 0 && (
          <select value={keyword} onChange={e => setKeyword(e.target.value)}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400/30">
            <option value="all">All Keywords</option>
            {keywordOptions.map(k => (
              <option key={k.id} value={k.value}>{k.value} · {k.language}</option>
            ))}
          </select>
        )}

        <div className="ml-auto flex items-center gap-2">
          {!loading && pagination.total > 0 && (
            <span className="text-xs text-slate-500 whitespace-nowrap">
              <span className="font-semibold text-slate-700">{pagination.total}</span> articles
            </span>
          )}
          {canScrape && (
            <Button variant="outline" size="sm" onClick={handleScrapeNow} disabled={scraping || scrapeRunning}
              className="h-7 gap-1.5 text-xs text-blue-600 border-blue-200 hover:bg-blue-50">
              {scraping || scrapeRunning
                ? <><Loader2 className="h-3 w-3 animate-spin" /> Scraping…</>
                : <><Zap className="h-3 w-3" /> Scrape Now</>}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => fetchArticles(1, false)} disabled={loading}
            className="h-7 gap-1.5 text-xs text-blue-600 border-blue-200 hover:bg-blue-50">
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} /> Refresh
          </Button>
        </div>
      </div>

      {/* ── Skeleton ───────────────────────────────────────────────────────── */}
      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="bg-white rounded-2xl border border-slate-200 overflow-hidden animate-pulse">
              <div className="h-44 bg-slate-100" />
              <div className="p-4 space-y-2.5">
                <div className="h-3 bg-slate-100 rounded w-1/2" />
                <div className="h-4 bg-slate-100 rounded w-full" />
                <div className="h-4 bg-slate-100 rounded w-3/4" />
                <div className="h-3 bg-slate-100 rounded w-full" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Empty state ─────────────────────────────────────────────────────── */}
      {!loading && articles.length === 0 && (
        <div className="text-center py-16 bg-white rounded-xl border-2 border-dashed border-slate-200">
          <AlertTriangle className="h-12 w-12 mx-auto text-slate-200 mb-3" />
          <h3 className="text-sm font-semibold text-slate-700">No web articles found</h3>
          <p className="text-xs text-slate-400 mt-1">
            {keywordFiltered && !filtersActive
              ? 'No article matches your saved keywords yet. Search above to look beyond them.'
              : filtersActive
                ? 'Try clearing some filters.'
                : canScrape
                  ? 'Trigger a scrape to populate articles.'
                  : 'Ask an admin to run the Web Articles scraper.'}
          </p>
          {filtersActive ? (
            <Button variant="outline" size="sm" className="mt-3 text-xs" onClick={clearFilters}>
              Clear Filters
            </Button>
          ) : canScrape && (
            <Button variant="outline" size="sm" className="mt-3 text-xs text-blue-600 border-blue-200 hover:bg-blue-50"
              onClick={handleScrapeNow} disabled={scraping || scrapeRunning}>
              {scraping || scrapeRunning ? <><Loader2 className="h-3 w-3 animate-spin mr-1" /> Scraping…</> : <><Zap className="h-3 w-3 mr-1" /> Scrape Now</>}
            </Button>
          )}
        </div>
      )}

      {/* ── Article Grid ────────────────────────────────────────────────────── */}
      {!loading && articles.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {articles.map(article => (
              <ArticleCard
                key={article._id || article.article_id}
                article={article}
                onReadMore={setReadArticle}
              />
            ))}
          </div>

          {pagination.page < pagination.pages && (
            <div className="flex justify-center py-4">
              <Button variant="outline"
                onClick={() => {
                  const next = pagination.page + 1;
                  setPagination(p => ({ ...p, page: next }));
                  fetchArticles(next, true);
                }}
                disabled={loadingMore}
                className="gap-2 text-sm text-blue-600 border-blue-200 hover:bg-blue-50"
              >
                {loadingMore
                  ? <><Loader2 className="h-4 w-4 animate-spin" /> Loading...</>
                  : <>Load More · Page {pagination.page + 1} of {pagination.pages}</>
                }
              </Button>
            </div>
          )}
        </>
      )}

      </>
      )}
    </div>
  );
};

export default WebArticles;
