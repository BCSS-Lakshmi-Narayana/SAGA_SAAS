import React, { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import api, { resolveMediaUrl } from '../../../lib/api';

const POSITION_LABEL = { cm: 'Chief Minister', mp: 'Member of Parliament', mla: 'MLA', mlc: 'MLC', minister: 'Minister', other: 'Leader' };

/**
 * APFeaturedLeaders — standalone dashboard widget showing the candidates a tenant
 * has flagged "Show in dashboard widget" on the Candidates page. Renders nothing
 * when no candidate is featured, so it doesn't take up space by default.
 */
const APFeaturedLeaders = () => {
  const [leaders, setLeaders] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    api.get('/candidates', { params: { featured: true, is_active: true } })
      .then((r) => { if (!cancelled) setLeaders(Array.isArray(r.data) ? r.data : []); })
      .catch(() => { if (!cancelled) setLeaders([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  if (loading || leaders.length === 0) return null;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-3">
      <div className="flex items-center gap-2 mb-3">
        <Star className="h-4 w-4 text-amber-400 fill-amber-400" />
        <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider">Featured Leaders</h2>
      </div>
      <div className="flex items-center gap-6 overflow-x-auto pb-1">
        {leaders.map((c) => (
          <div key={c.id} className="flex items-center gap-3 shrink-0">
            <div className="h-14 w-14 rounded-full overflow-hidden bg-slate-100 border-2 border-yellow-400 flex items-center justify-center shrink-0">
              {c.photo_url
                ? <img src={resolveMediaUrl(c.photo_url)} alt={c.name} className="h-full w-full object-cover" />
                : <span className="text-base font-bold text-slate-400">{(c.name || '?').charAt(0)}</span>}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-800 truncate">{c.name}</p>
              <p className="text-[11px] text-slate-500 truncate">
                {POSITION_LABEL[c.position] || c.position}
                {c.constituency?.state_name ? ` · ${c.constituency.state_name}` : ''}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default APFeaturedLeaders;
