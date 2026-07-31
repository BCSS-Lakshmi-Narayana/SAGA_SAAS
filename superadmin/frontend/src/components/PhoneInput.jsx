import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { COUNTRY_DIAL_CODES, DEFAULT_DIAL, DIALS_BY_LENGTH, countryForDial } from './countryDialCodes';

/**
 * Phone number as one stored string — "+91 9816011001" — so every screen that
 * already renders `influencer.phone` keeps showing the complete number. The
 * component only splits that string for editing and joins it back on change.
 */
export const parsePhone = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return { dial: DEFAULT_DIAL, national: '' };

  if (raw.startsWith('+')) {
    const compact = raw.replace(/[\s()-]/g, '');
    const dial = DIALS_BY_LENGTH.find((d) => compact.startsWith(d));
    if (dial) return { dial, national: compact.slice(dial.length) };
    // An unknown "+…" prefix: keep the digits, fall back to the default code.
    return { dial: DEFAULT_DIAL, national: compact.replace(/\D/g, '') };
  }

  // Saved before country codes existed — treat the whole value as the national part.
  return { dial: DEFAULT_DIAL, national: raw.replace(/\D/g, '') };
};

export const joinPhone = (dial, national) => {
  const digits = String(national || '').replace(/\D/g, '');
  return digits ? `${dial} ${digits}` : '';
};

/**
 * Optional field: empty passes. Otherwise E.164 — at most 15 digits including the
 * country code, and enough digits to be a real number.
 */
export const isValidPhone = (value) => {
  if (!value || !String(value).trim()) return true;
  const { dial, national } = parsePhone(value);
  const total = `${dial}${national}`.replace(/\D/g, '');
  return national.length >= 6 && total.length <= 15;
};

const PhoneInput = ({
  value,
  onChange,
  className,
  disabled,
  placeholder = 'Phone number',
  invalid,
}) => {
  const parsed = parsePhone(value);
  const [dial, setDial] = useState(parsed.dial);
  const [national, setNational] = useState(parsed.national);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const boxRef = useRef(null);

  // Re-sync when the parent replaces the value (form reset / record loaded), but
  // not while typing — that would fight the input.
  useEffect(() => {
    if (joinPhone(dial, national) === (value || '')) return;
    const next = parsePhone(value);
    setDial(next.dial);
    setNational(next.national);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    const onClickOutside = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) { setOpen(false); setQuery(''); }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const countries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COUNTRY_DIAL_CODES;
    return COUNTRY_DIAL_CODES.filter(
      (c) => c.name.toLowerCase().includes(q) || c.iso.toLowerCase().includes(q) || c.dial.includes(q)
    );
  }, [query]);

  const selectDial = (nextDial) => {
    setDial(nextDial);
    setOpen(false);
    setQuery('');
    onChange(joinPhone(nextDial, national));
  };

  const updateNational = (raw) => {
    const digits = raw.replace(/\D/g, '').slice(0, 15);
    setNational(digits);
    onChange(joinPhone(dial, digits));
  };

  const selected = countryForDial(dial);
  const invalidCls = invalid ? 'border-red-300 dark:border-red-800' : '';

  return (
    <div className="flex gap-2" ref={boxRef}>
      {/* Country code selector — sized by its wrapper so the shared `w-full`
          input class produces a matching height and border. */}
      <div className="relative flex-shrink-0 w-[104px]">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className={`${className} ${invalidCls} flex items-center justify-between gap-1 text-left disabled:opacity-60`}
          title={selected ? `${selected.name} (${dial})` : dial}
        >
          <span className="truncate">
            {selected ? <span className="text-gray-400 dark:text-slate-500 mr-1">{selected.iso}</span> : null}
            {dial}
          </span>
          <ChevronDown className={`h-3.5 w-3.5 text-gray-400 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>

        {open && (
          <div className="absolute z-30 mt-1.5 w-[260px] bg-white dark:bg-[#162033] border border-gray-100 dark:border-slate-700 rounded-xl shadow-lg overflow-hidden">
            <div className="p-2 border-b border-gray-50 dark:border-slate-800 relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400 pointer-events-none" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search country or code…"
                className="w-full h-9 pl-8 pr-2 text-xs border border-gray-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 focus:outline-none"
              />
            </div>
            <div className="max-h-52 overflow-y-auto py-1">
              {countries.length === 0 ? (
                <p className="px-3 py-2 text-xs text-gray-400">No matching country.</p>
              ) : (
                countries.map((c) => (
                  <button
                    key={`${c.iso}${c.dial}`}
                    type="button"
                    onClick={() => selectDial(c.dial)}
                    className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 ${
                      c.dial === dial ? 'font-bold text-[#033A66] dark:text-slate-100' : 'text-gray-700 dark:text-slate-300'
                    }`}
                  >
                    <span className="w-7 text-gray-400 dark:text-slate-500 flex-shrink-0">{c.iso}</span>
                    <span className="truncate flex-1">{c.name}</span>
                    <span className="text-gray-400 dark:text-slate-500 flex-shrink-0">{c.dial}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 min-w-0">
        <input
          type="tel"
          inputMode="numeric"
          disabled={disabled}
          className={`${className} ${invalidCls}`}
          value={national}
          placeholder={placeholder}
          onChange={(e) => updateNational(e.target.value)}
        />
      </div>
    </div>
  );
};

export default PhoneInput;
