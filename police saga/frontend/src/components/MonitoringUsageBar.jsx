import React, { useState, useEffect } from 'react';
import api from '../lib/api';

// Self-contained read-only strip showing a District Officer their active
// monitoring-profile usage vs. limit per platform. Renders NOTHING for admins
// (usage.enforced === false) or on any error, so it can never disrupt the page.
// The State Admin sets these caps in Access Management; the server is the
// authority — this is purely an at-a-glance indicator.
const MonitoringUsageBar = () => {
  const [usage, setUsage] = useState(null);

  useEffect(() => {
    let alive = true;
    api.get('/sources/monitoring-usage')
      .then((res) => { if (alive) setUsage(res.data); })
      .catch(() => { /* silent — the meter is optional */ });
    return () => { alive = false; };
  }, []);

  if (!usage || !usage.enforced) return null;

  const labels = { x: 'X', instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' };
  const entries = Object.entries(usage.per_platform || {});
  if (entries.length === 0) return null;

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/20 px-4 py-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <span className="text-xs font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wide">
          Active monitoring limits
        </span>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {entries.map(([platform, v]) => {
            const full = v.limit != null && v.active >= v.limit;
            return (
              <span
                key={platform}
                className={`text-sm ${full ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-700 dark:text-slate-300'}`}
                title={`${v.active} active of ${v.limit} allowed (${v.total} total staged)`}
              >
                {labels[platform] || platform}: {v.active}/{v.limit}{full ? ' · full' : ''}
              </span>
            );
          })}
        </div>
      </div>
      <p className="text-[11px] text-amber-700 dark:text-amber-400/80 mt-1">
        You can add any number of profiles — extra ones are staged paused. Pause an active profile to free a slot.
      </p>
    </div>
  );
};

export default MonitoringUsageBar;
