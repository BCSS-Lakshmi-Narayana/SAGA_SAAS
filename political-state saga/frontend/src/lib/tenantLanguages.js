import { useEffect, useState } from 'react';
import api from './api';

/*
 * The client's monitoring languages, from the client's own record.
 *
 * Every language list in this app used to be a literal — EN/TE/HI in the keyword
 * pickers, EN/TE/HI tabs on the event form, a four-code chip table on the news
 * card. They were all the same for every client and none of them agreed with the
 * languages Super Admin had actually provisioned, so a Punjab client typed Punjabi
 * keywords into a form that only offered Telugu, and Marathi articles were chipped
 * "EN". The authority is `state_config.monitoring_languages`, served by
 * GET /api/languages.
 */

export const WILDCARD = { code: 'all', label: 'All languages' };

/** Codes are cached per page load: the list changes in Super Admin, not here. */
let cached = null;
let inflight = null;

export async function fetchTenantLanguages() {
  if (cached) return cached;
  if (!inflight) {
    inflight = api.get('/languages')
      .then((res) => {
        const list = Array.isArray(res.data?.languages) ? res.data.languages : [];
        cached = {
          languages: list,
          codes: list.map((l) => l.code),
          configured: !!res.data?.configured,
        };
        return cached;
      })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/** Drops the cache; for a test, or after the list is known to have changed. */
export function resetTenantLanguages() {
  cached = null;
  inflight = null;
}

/**
 * Starts EMPTY, not with a guessed language. A picker that renders before the
 * fetch lands shows nothing rather than offering English to a client who does
 * not monitor it — an empty picker reads as "loading", a wrong one reads as
 * "this is your list".
 */
export function useTenantLanguages() {
  const [state, setState] = useState({ languages: [], codes: [], configured: false, loading: true });

  useEffect(() => {
    let alive = true;
    fetchTenantLanguages()
      .then((r) => { if (alive) setState({ ...r, loading: false }); })
      .catch(() => { if (alive) setState({ languages: [], codes: [], configured: false, loading: false }); });
    return () => { alive = false; };
  }, []);

  return state;
}

/*
 * Chip label for a language code. The code IS the label, so a code this build
 * has never heard of renders as itself. Colours are presentation only and grant
 * nothing; the four familiar ones are pinned so existing screens do not change
 * colour, and anything else gets a stable colour from its own code.
 */
const PINNED = {
  en: 'bg-blue-100 text-blue-700 border-blue-200',
  te: 'bg-orange-100 text-orange-700 border-orange-200',
  pa: 'bg-amber-100 text-amber-700 border-amber-200',
  hi: 'bg-green-100 text-green-700 border-green-200',
};
const ROTATION = [
  'bg-violet-100 text-violet-700 border-violet-200',
  'bg-emerald-100 text-emerald-700 border-emerald-200',
  'bg-sky-100 text-sky-700 border-sky-200',
  'bg-rose-100 text-rose-700 border-rose-200',
  'bg-indigo-100 text-indigo-700 border-indigo-200',
  'bg-teal-100 text-teal-700 border-teal-200',
];
const UNKNOWN_CHIP = { label: '?', color: 'bg-slate-100 text-slate-500 border-slate-200' };

export function languageChip(code) {
  const c = String(code || '').trim().toLowerCase();
  // No code, or one the analyser could not determine: say so. Naming a language
  // here would be asserting a fact nobody established.
  if (!c || c === 'unknown') return UNKNOWN_CHIP;
  if (c === WILDCARD.code) return { label: 'ALL', color: 'bg-slate-100 text-slate-600 border-slate-200' };
  if (PINNED[c]) return { label: c.toUpperCase(), color: PINNED[c] };
  let h = 0;
  for (let i = 0; i < c.length; i += 1) h = (h * 31 + c.charCodeAt(i)) >>> 0;
  return { label: c.slice(0, 3).toUpperCase(), color: ROTATION[h % ROTATION.length] };
}
