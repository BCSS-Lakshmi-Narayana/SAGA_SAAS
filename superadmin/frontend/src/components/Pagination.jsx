import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { paginate } from './paginate';

// Re-exported so callers can pull the pager and its arithmetic from one place.
export { paginate };

const ORANGE = '#E05F27';

/**
 * Shared list pager. Page numbers are windowed so a long list never pushes the
 * Prev/Next controls off the row.
 *
 * The caller owns the page number and the slicing; see paginate() below for the
 * arithmetic, which clamps an out-of-range page instead of returning nothing.
 */
const Pagination = ({ page, pageCount, total, from, to, onChange, unit = 'record' }) => {
  const size = 5; // how many page buttons to show at once
  let start = Math.max(1, page - Math.floor(size / 2));
  const end = Math.min(pageCount, start + size - 1);
  start = Math.max(1, end - size + 1);
  const pages = Array.from({ length: end - start + 1 }, (_, i) => start + i);

  const btn = 'h-9 min-w-[36px] px-2 rounded-lg text-xs font-bold border transition disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <div className="bg-white border border-gray-100 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-gray-500 font-semibold">
        Showing <span className="text-gray-800">{from}–{to}</span> of <span className="text-gray-800">{total}</span> {unit}{total === 1 ? '' : 's'}
      </p>
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={() => onChange(page - 1)} disabled={page <= 1}
          className={`${btn} border-gray-200 text-gray-600 hover:bg-gray-50 flex items-center gap-1`}>
          <ChevronLeft className="h-3.5 w-3.5" /> Prev
        </button>
        {start > 1 && <span className="text-xs text-gray-300 px-1">…</span>}
        {pages.map((p) => (
          <button key={p} type="button" onClick={() => onChange(p)}
            className={`${btn} ${p === page ? 'text-white border-[#D95E22]' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            style={p === page ? { background: ORANGE } : {}}>
            {p}
          </button>
        ))}
        {end < pageCount && <span className="text-xs text-gray-300 px-1">…</span>}
        <button type="button" onClick={() => onChange(page + 1)} disabled={page >= pageCount}
          className={`${btn} border-gray-200 text-gray-600 hover:bg-gray-50 flex items-center gap-1`}>
          Next <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

export default Pagination;
