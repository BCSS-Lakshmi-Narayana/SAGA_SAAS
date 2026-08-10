import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { Loader2 } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const ORANGE = '#E05F27';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

export const formatBytes = (bytes) => {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};

/**
 * Loads the list of databases and the server's size ceiling.
 *
 * Shared by the one-off backup dialog and the schedule form so both offer the
 * same choices under the same limit — and so the limit stays a single number
 * defined on the server rather than a constant copied into two components.
 * Refetched whenever `open` goes true: a tenant onboarded since the last visit
 * should be backable up without reloading the page.
 */
export const useDatabaseCatalog = (open) => {
  const [databases, setDatabases] = useState([]);
  const [maxTotal, setMaxTotal] = useState(0);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    setLoading(true);
    setError('');
    setNotice('');

    let cancelled = false;
    axios.get(`${API_URL}/api/backups/databases`, auth())
      .then((res) => {
        if (cancelled) return;
        setDatabases(res.data.databases || []);
        setMaxTotal(res.data.max_total_bytes || 0);
        setNotice(res.data.partial ? res.data.reason : '');
      })
      .catch((err) => {
        if (!cancelled) setError(err.response?.data?.message || 'Could not load the database list');
      })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [open]);

  const sizeOf = useCallback(
    (names) => databases.filter((d) => names.includes(d.name)).reduce((sum, d) => sum + (d.size_on_disk || 0), 0),
    [databases]
  );

  return { databases, maxTotal, notice, loading, error, sizeOf };
};

/**
 * Multi-select over the databases, capped at the server's size ceiling.
 *
 * A checkbox list rather than a <select multiple>: multi-select on a native list
 * needs ctrl-click to pick a second row, which is a trap on a screen where
 * picking several is the normal case.
 */
const DatabasePicker = ({ catalog, selected, onChange, label = 'Select Database' }) => {
  const { databases, maxTotal, loading, sizeOf } = catalog;

  const selectedSize = sizeOf(selected);
  const overLimit = maxTotal > 0 && selectedSize > maxTotal;
  const allSelected = databases.length > 0 && selected.length === databases.length;

  const toggle = (name) =>
    onChange(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name]);

  // Would ticking this one push the selection over? Used to grey out the rows
  // that can't be added, so the ceiling is visible before it is hit rather than
  // as a rejection after submitting.
  const wouldExceed = (name) =>
    maxTotal > 0 && !selected.includes(name) && sizeOf([...selected, name]) > maxTotal;

  // Takes as many as fit rather than everything — otherwise its one job would be
  // to put the form straight into the state that blocks submission.
  const toggleAll = () => {
    if (allSelected) { onChange([]); return; }
    if (!maxTotal) { onChange(databases.map((d) => d.name)); return; }
    const fits = [];
    let running = 0;
    for (const d of databases) {
      const size = d.size_on_disk || 0;
      if (running + size > maxTotal) continue;
      running += size;
      fits.push(d.name);
    }
    onChange(fits);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">{label}</label>
        {databases.length > 1 && (
          <button type="button" onClick={toggleAll} disabled={loading}
            className="text-[11px] font-bold text-[#033A66] hover:underline disabled:opacity-40">
            {allSelected ? 'Clear all' : 'Select all'}
          </button>
        )}
      </div>

      <div className="border border-gray-200 rounded-lg max-h-52 overflow-y-auto divide-y divide-gray-50">
        {loading ? (
          <p className="px-3 py-4 text-xs text-gray-400 flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading databases…
          </p>
        ) : databases.length === 0 ? (
          <p className="px-3 py-4 text-xs text-gray-400">No databases available.</p>
        ) : databases.map((d) => {
          const checked = selected.includes(d.name);
          const blocked = wouldExceed(d.name);
          return (
            <label key={d.name} title={blocked ? `Adding this would exceed the ${formatBytes(maxTotal)} limit` : undefined}
              className={`flex items-center gap-2.5 px-3 py-2 transition ${
                blocked ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
              } ${checked ? 'bg-orange-50/50' : blocked ? '' : 'hover:bg-gray-50'}`}>
              <input type="checkbox" checked={checked} disabled={blocked} onChange={() => toggle(d.name)}
                className="accent-[#E05F27] h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 min-w-0">
                <span className="block text-sm text-gray-700 font-medium truncate">{d.name}</span>
                <span className="block text-[10px] text-gray-400">
                  {d.collection_count != null ? `${d.collection_count} collection${d.collection_count === 1 ? '' : 's'}` : 'collections unknown'}
                  {d.size_on_disk ? ` · ${formatBytes(d.size_on_disk)}` : ''}
                </span>
              </span>
            </label>
          );
        })}
      </div>

      {selected.length > 0 && maxTotal > 0 && (
        <div className="space-y-1">
          <div className="h-1 rounded-full bg-gray-100 overflow-hidden">
            <div className="h-full rounded-full transition-all"
              style={{
                width: `${Math.min(100, (selectedSize / maxTotal) * 100)}%`,
                background: overLimit ? '#DC2626' : ORANGE,
              }} />
          </div>
          <p className={`text-[10px] font-semibold ${overLimit ? 'text-red-600' : 'text-gray-400'}`}>
            {selected.length} selected · {formatBytes(selectedSize)} of {formatBytes(maxTotal)} limit
            {overLimit ? ' — too large, back these up in smaller batches' : ''}
          </p>
        </div>
      )}

      {selected.length === 0 && (
        <p className="text-[10px] text-gray-400">
          Every collection in the chosen databases is written to one archive
          {maxTotal > 0 ? `, up to ${formatBytes(maxTotal)} per backup` : ''}.
        </p>
      )}
    </div>
  );
};

// Whether a selection is over the ceiling, for callers that need to disable a
// submit button without re-deriving the arithmetic.
export const isOverLimit = (catalog, selected) =>
  catalog.maxTotal > 0 && catalog.sizeOf(selected) > catalog.maxTotal;

export default DatabasePicker;
