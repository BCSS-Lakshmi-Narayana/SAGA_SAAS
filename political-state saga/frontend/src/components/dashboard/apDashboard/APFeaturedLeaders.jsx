import React, { useEffect, useState, useMemo } from 'react';
import { Star, ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import api, { resolveMediaUrl } from '../../../lib/api';
import { useTenant } from '../../../context/TenantContext';
import { getTenantScope, describeScope } from '../../../lib/tenantScope';

const POSITION_LABEL = { cm: 'Chief Minister', mp: 'Member of Parliament', mla: 'MLA', mlc: 'MLC', minister: 'Minister', other: 'Leader' };

/**
 * APFeaturedLeaders — dashboard widget showing the candidates a tenant has flagged
 * "Show in dashboard widget" on the Candidates page.
 *
 * Single-politician ('political') tenants keep no Candidate rows — their one leader
 * lives on political_config — so they instead get that leader here, with a
 * View Detail hand-off to the same /mla profile page a leaderboard row opens.
 * Renders nothing when there is neither, so it never takes up empty space.
 */
const APFeaturedLeaders = () => {
  const navigate = useNavigate();
  const { tenant } = useTenant() || {};
  const scope = useMemo(() => getTenantScope(tenant), [tenant]);
  const isSingleSeat = tenant?.type === 'political' && scope.level !== 'state';

  const [leaders, setLeaders] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isSingleSeat) { setLoading(false); return; }
    let cancelled = false;
    api.get('/candidates', { params: { featured: true, is_active: true } })
      .then((r) => { if (!cancelled) setLeaders(Array.isArray(r.data) ? r.data : []); })
      .catch(() => { if (!cancelled) setLeaders([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [isSingleSeat]);

  // ── Single-politician tenant: its own leader ──
  if (isSingleSeat) {
    const name = tenant?.political_config?.politician_name;
    if (!name) return null;
    const party = tenant?.political_config?.party_name || '';
    const photo = resolveMediaUrl(tenant?.branding?.politician_photo_url);
    const scopeLine = describeScope(scope);

    return (
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-3">
        <div className="flex items-center gap-2 mb-3">
          <Star className="h-4 w-4 text-amber-400 fill-amber-400" />
          <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider">Leader Sentiment</h2>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="h-14 w-14 rounded-full overflow-hidden bg-slate-100 border-2 border-yellow-400 flex items-center justify-center shrink-0">
            {photo
              ? <img src={photo} alt={name} referrerPolicy="no-referrer" className="h-full w-full object-cover object-top" />
              : <span className="text-base font-bold text-slate-400">{name.charAt(0)}</span>}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-slate-800 truncate">{name}</p>
            <p className="text-[11px] text-slate-500 truncate">
              {[party, scope.displayLabel && `${scope.levelShort} · ${scope.displayLabel}`, scopeLine]
                .filter(Boolean).join(' · ')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => scope.label && navigate(`/mla/${encodeURIComponent(scope.label)}`)}
            disabled={!scope.label}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-br from-indigo-600 to-violet-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition-all hover:from-indigo-500 hover:to-violet-500 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            View Detail <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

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
