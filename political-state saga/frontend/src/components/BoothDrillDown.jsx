import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Search, X, Users, MessageSquare, AlertTriangle, MapPin } from 'lucide-react';
import api from '../lib/api';

/**
 * BoothDrillDown — one booth's electors and what is being said near it.
 *
 * The roll has been imported and stored since the booth importer shipped
 * (~250k rows per seat in `booth_voters`) and nothing ever served it:
 * `/booths` returns the BOOTH rows — part, locality, polling station, elector
 * counts — which is booth metrics, not the roster. These two endpoints are new.
 *
 * `?ac=` is always sent. A booth request can land on an AREA name (a whole
 * state, a PC), and part 42 exists in every constituency — so the backend
 * refuses to guess with `AC_REQUIRED` rather than answering with a different
 * seat's booth. `selected_seat` from the parent's `/booths` payload is the seat
 * actually on screen.
 */

const fmtNum = (n) => (n || n === 0 ? Number(n).toLocaleString('en-IN') : '—');

const PAGE_SIZE = 50;

const GENDERS = [
  ['', 'All'],
  ['male', 'Male'],
  ['female', 'Female'],
  ['third', 'Third'],
  ['other', 'Other'],
];

/**
 * What the sentiment figure actually measures. The backend reports this because
 * there is no booth id on a grievance: posts are placed to a constituency, so a
 * booth figure only exists when a post names the booth's locality.
 *
 * Shown as a label on the number, never hidden — a seat-wide figure presented
 * as a booth figure is a confident wrong answer.
 */
export const SCOPE_NOTE = {
  locality: (on) => `Posts mentioning ${on}`,
  constituency: (on) => `No post mentions this locality — showing all of ${on}`,
  none: () => 'This booth has no locality recorded, so nothing can be matched to it',
};

export const Bar = ({ label, value, total, className }) => {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <span className="text-[10px] w-14 shrink-0 text-slate-500">{label}</span>
      <div className="h-1.5 flex-1 rounded-full bg-slate-100 overflow-hidden">
        <div className={`h-full ${className}`} style={{ width: `${pct}%` }} />
      </div>
      {/* The count AND the share. A bare percentage of 4 posts reads like a trend. */}
      <span className="text-[10px] tabular-nums text-slate-600 w-16 text-right shrink-0">
        {fmtNum(value)} · {total > 0 ? `${pct}%` : '—'}
      </span>
    </div>
  );
};

export default function BoothDrillDown({ constituency, part, ac, year, locality, onClose }) {
  const [voters, setVoters] = useState(null);
  const [sentiment, setSentiment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [gender, setGender] = useState('');

  // Debounced, because every keystroke is a query against the booth.
  useEffect(() => {
    const t = setTimeout(() => { setDebounced(search); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const params = useMemo(() => {
    const p = { ac, page, pageSize: PAGE_SIZE };
    if (year) p.year = year;
    if (debounced) p.search = debounced;
    if (gender) p.gender = gender;
    return p;
  }, [ac, year, page, debounced, gender]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const base = `/voter-profiles/${encodeURIComponent(constituency)}/booths/${part}`;
    try {
      // Sentiment is requested alongside but must never block the roster: it
      // aggregates grievances and can legitimately find nothing.
      const [v, s] = await Promise.allSettled([
        api.get(`${base}/voters`, { params }),
        api.get(`${base}/sentiment`, { params: { ac, ...(year ? { year } : {}), days: 90 } }),
      ]);
      if (v.status === 'fulfilled') setVoters(v.value.data);
      else setError(v.reason?.response?.data?.message || 'Failed to load the voter roll');
      setSentiment(s.status === 'fulfilled' ? s.value.data : null);
    } finally {
      setLoading(false);
    }
  }, [constituency, part, ac, year, params]);

  useEffect(() => { load(); }, [load]);

  const rows = voters?.voters || [];
  const pages = voters?.pages || 1;
  const filtering = !!debounced || !!gender;

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-3.5 mt-1">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <div className="text-xs font-bold text-slate-800">Part {part}</div>
          <div className="flex items-start gap-1 text-[11px] text-slate-500">
            <MapPin className="h-3 w-3 mt-0.5 shrink-0 text-slate-300" />
            <span className="truncate">{locality || 'Unknown locality'}</span>
          </div>
        </div>
        <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 shrink-0">
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* ── what is being said near this booth ── */}
      {sentiment && (
        <div className="rounded-lg border border-slate-200 bg-white p-3 mb-3">
          <div className="flex items-center gap-1.5 mb-1">
            <MessageSquare className="h-3.5 w-3.5 text-violet-500" />
            <span className="text-[11px] font-bold text-slate-700">Sentiment · last 90 days</span>
          </div>
          {/* The scope note comes FIRST, so the number is never read before the
              caveat on what it covers. */}
          <div className={`flex items-start gap-1 text-[10px] mb-2 ${sentiment.scope === 'locality' ? 'text-slate-500' : 'text-amber-600'}`}>
            {sentiment.scope !== 'locality' && <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />}
            <span>{(SCOPE_NOTE[sentiment.scope] || SCOPE_NOTE.none)(sentiment.matched_on)}</span>
          </div>
          {sentiment.total > 0 ? (
            <div className="space-y-1.5">
              <Bar label="Positive" value={sentiment.positive} total={sentiment.total} className="bg-emerald-500" />
              <Bar label="Negative" value={sentiment.negative} total={sentiment.total} className="bg-red-500" />
              <Bar label="Neutral" value={sentiment.neutral} total={sentiment.total} className="bg-slate-400" />
              {sentiment.topics?.length > 0 && (
                <div className="flex items-center gap-1 flex-wrap pt-1.5">
                  {sentiment.topics.map((t) => (
                    <span key={t.topic} className="text-[9px] bg-slate-100 text-slate-600 rounded-full px-2 py-0.5">
                      {t.topic} · {t.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            // Not "0% negative": no posts means nothing was measured.
            <div className="text-[11px] text-slate-400">No posts placed here in this window.</div>
          )}
        </div>
      )}

      {/* ── the roll ── */}
      <div className="flex items-center gap-1.5 mb-2">
        <Users className="h-3.5 w-3.5 text-violet-500" />
        <span className="text-[11px] font-bold text-slate-700">Electors</span>
        {voters && (
          <span className="text-[10px] text-slate-400 ml-auto tabular-nums">
            {/* Both totals while filtering, or the booth looks like it shrank. */}
            {filtering
              ? `${fmtNum(voters.total)} of ${fmtNum(voters.total_unfiltered)}`
              : fmtNum(voters.total_unfiltered)}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 mb-2 flex-wrap">
        <div className="relative flex-1 min-w-[150px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, relation, house no. or voter ID…"
            className="w-full rounded-md border border-slate-200 bg-white pl-8 pr-2 py-1.5 text-xs outline-none focus:border-violet-300 focus:ring-2 focus:ring-violet-100"
          />
        </div>
        <select
          value={gender}
          onChange={(e) => { setGender(e.target.value); setPage(1); }}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-600 outline-none focus:border-violet-300"
        >
          {GENDERS.map(([v, l]) => <option key={v || 'all'} value={v}>{l}</option>)}
        </select>
      </div>

      {loading && (
        <div className="flex items-center gap-2 text-xs text-slate-500 py-6 justify-center">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      )}

      {!loading && error && (
        <div className="text-xs text-red-600 py-4">{error}</div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="text-xs text-slate-400 py-6 text-center">
          {filtering ? 'No elector matches this filter.' : 'No electors stored for this booth.'}
        </div>
      )}

      {!loading && !error && rows.length > 0 && (
        <>
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-50">
              {rows.map((v, i) => (
                <div key={`${v.voter_id || 'x'}-${v.sl ?? i}`} className="px-2.5 py-1.5 flex items-center gap-2 text-[11px]">
                  <span className="text-slate-400 tabular-nums w-8 shrink-0">{v.sl ?? '—'}</span>
                  <span className="min-w-0 flex-1">
                    {/* Em dash for a blank name: ~1,900 rows per seat have one in
                        the ECI export, and a blank cell reads as a render bug. */}
                    <span className="block font-semibold text-slate-700 truncate">{v.name || '—'}</span>
                    {v.relation && <span className="block text-slate-400 truncate">c/o {v.relation}</span>}
                  </span>
                  <span className="text-slate-500 w-14 truncate shrink-0" title={v.house_no}>{v.house_no || '—'}</span>
                  <span className="text-slate-500 tabular-nums w-7 text-right shrink-0">{v.age ?? '—'}</span>
                  <span className="text-slate-400 w-10 truncate shrink-0">{v.gender || '—'}</span>
                </div>
              ))}
            </div>
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-between gap-2 mt-2 text-[11px]">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded-md border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-slate-400 tabular-nums">Page {page} of {pages}</span>
              <button
                type="button"
                disabled={page >= pages}
                onClick={() => setPage((p) => Math.min(pages, p + 1))}
                className="px-2.5 py-1 rounded-md border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const helpers = { SCOPE_NOTE, fmtNum, PAGE_SIZE, GENDERS };
