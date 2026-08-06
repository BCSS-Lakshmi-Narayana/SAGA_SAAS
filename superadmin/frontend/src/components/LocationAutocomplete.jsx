import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Loader2 } from 'lucide-react';

// The suggestion list is the same reference data on both panels and rarely
// changes, so it is fetched once per caller and cached at module level — opening
// the form repeatedly does not refetch it.
const cache = {};
const inFlight = {};

const loadLocations = (cacheKey, fetchLocations) => {
  if (cache[cacheKey]) return Promise.resolve(cache[cacheKey]);
  if (!inFlight[cacheKey]) {
    inFlight[cacheKey] = Promise.resolve()
      .then(fetchLocations)
      .then((list) => {
        cache[cacheKey] = Array.isArray(list) ? list : [];
        return cache[cacheKey];
      })
      .catch(() => [])
      .finally(() => { delete inFlight[cacheKey]; });
  }
  return inFlight[cacheKey];
};

const MAX_SUGGESTIONS = 50;

/**
 * Searchable location field shared by the super-admin influencer form and the
 * creator portal profile. Replaces free-text entry: typing filters the reference
 * list and the value is picked from the suggestions. A value that matches nothing
 * is still kept (existing records may hold a location outside the reference list),
 * and the field says so rather than silently discarding it.
 *
 * `fetchLocations` returns the string list for the panel in use (each panel calls
 * its own authenticated endpoint); `cacheKey` keeps those lists apart.
 */
const LocationAutocomplete = ({
  value,
  onChange,
  className,
  fetchLocations,
  cacheKey = 'default',
  placeholder = 'Search city, district or state…',
}) => {
  const [options, setOptions] = useState(cache[cacheKey] || []);
  const [loading, setLoading] = useState(!cache[cacheKey]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value || '');
  const [highlight, setHighlight] = useState(0);
  const boxRef = useRef(null);

  useEffect(() => {
    let alive = true;
    loadLocations(cacheKey, fetchLocations).then((list) => {
      if (!alive) return;
      setOptions(list);
      setLoading(false);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  // Keep the visible text in sync when the parent resets the form.
  useEffect(() => { setQuery(value || ''); }, [value]);

  useEffect(() => {
    const onClickOutside = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, MAX_SUGGESTIONS);
    // Prefixes first ("Kup" → "Kuppam, …" before "…, Kupwara"), then contains.
    const starts = [];
    const contains = [];
    for (const o of options) {
      const lower = o.toLowerCase();
      if (lower.startsWith(q)) starts.push(o);
      else if (lower.includes(q)) contains.push(o);
      if (starts.length >= MAX_SUGGESTIONS) break;
    }
    return [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
  }, [options, query]);

  const exactMatch = options.some((o) => o.toLowerCase() === query.trim().toLowerCase());

  const select = (loc) => {
    onChange(loc);
    setQuery(loc);
    setOpen(false);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setHighlight((h) => {
        const next = e.key === 'ArrowDown' ? h + 1 : h - 1;
        if (next < 0) return matches.length - 1;
        if (next >= matches.length) return 0;
        return next;
      });
    } else if (e.key === 'Enter') {
      if (open && matches[highlight]) {
        e.preventDefault();
        select(matches[highlight]);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="relative" ref={boxRef}>
      <div className="relative">
        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
        <input
          className={`${className} pl-9`}
          value={query}
          placeholder={loading ? 'Loading locations…' : placeholder}
          autoComplete="off"
          onChange={(e) => {
            setQuery(e.target.value);
            onChange(e.target.value);
            setHighlight(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {loading && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300 animate-spin" />}
      </div>

      {open && !loading && (
        <div className="absolute z-30 mt-1.5 w-full bg-white dark:bg-[#162033] border border-gray-100 dark:border-slate-700 rounded-xl shadow-lg overflow-hidden">
          <div className="max-h-56 overflow-y-auto py-1">
            {matches.length === 0 ? (
              <p className="px-3 py-2.5 text-xs text-gray-400">
                No matching location{query.trim() ? ` for “${query.trim()}”` : ''}.
              </p>
            ) : (
              matches.map((o, i) => (
                <button
                  key={o}
                  type="button"
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => select(o)}
                  className={`w-full text-left px-3 py-2 text-xs sm:text-sm flex items-center gap-2 ${
                    i === highlight ? 'bg-[#F8FAFC] dark:bg-slate-800' : ''
                  } ${o === value ? 'font-bold text-[#033A66] dark:text-slate-100' : 'text-gray-700 dark:text-slate-300'}`}
                >
                  <MapPin className="h-3.5 w-3.5 text-gray-300 dark:text-slate-500 flex-shrink-0" />
                  <span className="truncate">{o}</span>
                </button>
              ))
            )}
          </div>
          {query.trim() && !exactMatch && (
            <p className="px-3 py-2 text-[10px] text-gray-400 border-t border-gray-50 dark:border-slate-800 bg-gray-50/40 dark:bg-slate-900/40">
              “{query.trim()}” is not in the reference list — it will be saved as typed.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default LocationAutocomplete;
