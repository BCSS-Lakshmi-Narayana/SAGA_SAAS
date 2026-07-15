import React, { useState, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';

// Shared State/District pickers used by both Tenant Onboarding and the Tenant
// Detail "Police Configuration" edit card, so the two stay visually identical.

export const pickerInputCls = 'w-full px-4 py-2.5 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 bg-gray-50/50 transition';

// Single-select dropdown with a search box (36 India states/UTs is long enough
// that typing beats scrolling a native <select>).
export const SearchableSelect = ({ options, value, onChange, placeholder, className = pickerInputCls }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const boxRef = React.useRef(null);

  useEffect(() => {
    const onClickOutside = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) { setOpen(false); setQuery(''); } };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const filtered = query.trim()
    ? options.filter((o) => o.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  return (
    <div className="relative" ref={boxRef}>
      <button type="button" onClick={() => setOpen((o) => !o)}
        className={`${className} flex items-center justify-between text-left`}>
        <span className={value ? 'text-gray-800' : 'text-gray-400'}>{value || placeholder}</span>
        <ChevronDown className={`h-4 w-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute z-20 mt-1.5 w-full bg-white border border-gray-100 rounded-xl shadow-lg overflow-hidden">
          <div className="p-2 border-b border-gray-50">
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search…" className={`${className} py-1.5`} />
          </div>
          <div className="max-h-52 overflow-y-auto py-1">
            {filtered.length === 0 && <p className="px-3 py-2 text-xs text-gray-400">No matches.</p>}
            {filtered.map((o) => (
              <button key={o} type="button"
                onClick={() => { onChange(o); setOpen(false); setQuery(''); }}
                className={`w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 ${o === value ? 'text-[#033A66] font-bold' : 'text-gray-700'}`}>
                {o}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// Checkbox dropdown for picking multiple districts, with search + select-all/deselect-all.
export const DistrictMultiSelect = ({ options, value, onChange, disabled, className = pickerInputCls }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const boxRef = React.useRef(null);

  useEffect(() => {
    const onClickOutside = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const toggle = (d) => {
    onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d]);
  };
  const allSelected = options.length > 0 && value.length === options.length;
  const filtered = query.trim()
    ? options.filter((o) => o.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  const summary = value.length === 0 ? 'Select districts…'
    : value.length === options.length ? `All districts (${value.length})`
    : `${value.length} district${value.length > 1 ? 's' : ''} selected`;

  return (
    <div className="relative" ref={boxRef}>
      <button type="button" disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`${className} flex items-center justify-between text-left disabled:opacity-50 disabled:cursor-not-allowed`}>
        <span className={value.length ? 'text-gray-800' : 'text-gray-400'}>{summary}</span>
        <ChevronDown className={`h-4 w-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && !disabled && (
        <div className="absolute z-20 bottom-full mb-1.5 w-full bg-white border border-gray-100 rounded-xl shadow-lg overflow-hidden">
          <div className="p-2 border-b border-gray-50">
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search…" className={`${className} py-1.5`} />
          </div>
          <div className="flex items-center justify-between px-3 py-2 border-b border-gray-50 bg-gray-50/50">
            <button type="button"
              onClick={() => onChange(allSelected ? [] : options.slice())}
              className="text-[11px] font-bold text-[#033A66] hover:underline">
              {allSelected ? 'Deselect all' : 'Select all'}
            </button>
            <span className="text-[11px] text-gray-400 font-medium">{value.length}/{options.length}</span>
          </div>
          <div className="max-h-52 overflow-y-auto py-1">
            {filtered.length === 0 && (
              <p className="px-3 py-2 text-xs text-gray-400">{options.length === 0 ? 'No districts available.' : 'No matches.'}</p>
            )}
            {filtered.map((d) => (
              <label key={d} className="flex items-center gap-2.5 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer">
                <input type="checkbox" checked={value.includes(d)} onChange={() => toggle(d)}
                  className="h-3.5 w-3.5 rounded border-gray-300 text-[#033A66] focus:ring-[#033A66]/30" />
                {d}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
