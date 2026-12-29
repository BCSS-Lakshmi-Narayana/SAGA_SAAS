/**
 * BriefExportDialog — the Narrative Brief for a chosen period, as a PDF.
 *
 * The report is made on the server for the whole tenant, so the page's leader and account
 * filters do not apply to it. The period starts as the one on screen.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, FileText, Loader2, Check, CalendarDays } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { exportNarrativeBrief, eachDay } from '../../lib/briefReport';

const WINDOWS = [7, 14, 30, 60, 90];
const MAX_DAYS = 400;
const MAX_DAILY = 31;

/** Report days are India days, wherever the browser is. */
const indiaDay = (back = 0) => new Date(Date.now() + 5.5 * 3600000 - back * 86400000).toISOString().slice(0, 10);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const showDay = (d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/** What the server is doing, and how far along that is in percent. */
const progressOf = (job) => {
  switch (job?.stage) {
    case 'loading': return ['Collecting the posts', 5];
    case 'reading': return job.total
      ? [`Reading the posts: ${job.done || 0} of ${job.total}`, 5 + Math.round((75 * (job.done || 0)) / job.total)]
      : ['Reading the posts', 5];
    case 'writing': return ['Putting the subjects together', 85];
    case 'drawing': return ['Drawing the PDF', 95];
    default: return [job?.state === 'waiting' ? 'Waiting for another report to finish' : 'Starting', 2];
  }
};

/** Time left, from how fast the posts have been read so far. Nothing until that means something. */
const timeLeft = (p, now) => {
  const { job, since } = p || {};
  if (job?.stage !== 'reading' || !since || since.done === undefined) return '';
  const done = (job.done || 0) - since.done; const spent = (now - since.at) / 1000;
  if (done < 6 || spent < 5) return '';
  const left = ((job.total - job.done) * spent) / done;
  return left < 60 ? 'less than a minute left' : `about ${Math.ceil(left / 60)} min left`;
};

const Label = ({ children }) => (
  <div className="mb-2 text-[13px] font-semibold text-slate-800">{children}</div>
);

const Choice = ({ on, title, hint, onClick, disabled }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-pressed={on}
    className={cn(
      'flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
      on ? 'border-indigo-500 bg-indigo-50/60' : 'border-slate-200 hover:border-slate-300',
    )}>
    <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
      on ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300')}>
      {on && <Check className="h-3 w-3" />}
    </span>
    <span className="min-w-0">
      <span className="block text-[13px] font-medium text-slate-900">{title}</span>
      <span className="block text-[11.5px] leading-snug text-slate-500">{hint}</span>
    </span>
  </button>
);

const BriefExportDialog = ({ open, onClose, brief }) => {
  const [days, setDays] = useState(30);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [daily, setDaily] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);

  // Closing the dialog stops the waiting, not the report: the server finishes it.
  const live = useRef(0);
  useEffect(() => () => { live.current += 1; }, []);
  const close = useCallback(() => {
    live.current += 1; setBusy(false); setProgress(null); onClose?.();
  }, [onClose]);

  /** Starts from the period on screen, so the report and the page agree unless it is changed here. */
  useEffect(() => {
    if (!open) return;
    const w = brief?.window || {};
    setDaily(false);
    setCustom(!!w.custom);
    if (w.days) setDays(w.days);
    setFrom(w.custom && w.from ? String(w.from).slice(0, 10) : '');
    setTo(w.custom && w.to ? String(w.to).slice(0, 10) : '');
  }, [open, brief?.window]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !busy) close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, close]);

  const today = indiaDay();
  const period = useMemo(
    () => (custom ? { from, to } : { from: indiaDay(days - 1), to: indiaDay() }),
    [custom, from, to, days],
  );
  const dayCount = period.from && period.to && period.from <= period.to
    ? Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86400000) + 1 : 0;
  const perDay = daily && dayCount > 1 && dayCount <= MAX_DAILY;

  /** Why the export cannot run, in words, or null when it can. */
  const blocker = useMemo(() => {
    if (custom && (!from || !to)) return 'Choose a start date and an end date.';
    if (custom && from > to) return 'The start date is after the end date.';
    if (custom && to > today) return 'The end date is in the future.';
    if (dayCount > MAX_DAYS) return `Choose a period of up to ${MAX_DAYS} days.`;
    return null;
  }, [custom, from, to, today, dayCount]);

  const openCustom = () => {
    // The dates in use are the starting point, so there is something to adjust.
    if (!custom) { setFrom(period.from); setTo(period.to); }
    setCustom(true);
  };

  const run = useCallback(async () => {
    if (blocker) return;
    setBusy(true);
    live.current += 1;
    const mine = live.current;
    const gone = () => live.current !== mine;
    const spans = perDay
      ? eachDay(period.from, period.to, MAX_DAILY).map((d) => ({ from: d, to: d })) : [period];
    const empty = [];
    let saved = 0;
    let waiting = 0;
    let unnamed = 0;
    let late = 0;
    try {
      for (let i = 0; i < spans.length; i += 1) {
        let since = null;
        const show = (job) => {
          if (gone()) return;
          if (job?.stage === 'reading' && !since) since = { at: Date.now(), done: job.done || 0 };
          setProgress({ at: i + 1, total: spans.length, job, since });
        };
        show(null);
        try {
          const review = await exportNarrativeBrief(spans[i], { isCancelled: gone, onProgress: show });
          if (gone()) return;
          if (review) { saved += 1; waiting += review.waiting || 0; unnamed += review.unnamed || 0; late += review.late || 0; }
        } catch (err) {
          // A quiet day has too few posts for a report; the other days still have theirs.
          if (spans.length === 1 || !/too few posts/i.test(err.message)) throw err;
          empty.push(spans[i].from);
        }
      }
      const left = [
        waiting && `${waiting} not analysed yet`,
        unnamed && `${unnamed} marked for or against you that never name you`,
      ].filter(Boolean).join(', ');
      if (saved) {
        toast.success(saved === 1 ? 'Narrative brief downloaded.' : `${saved} narrative briefs downloaded.`,
          left || late ? {
            description: [left && `Posts left out: ${left}.`,
              late && `${late} posts were not read in time and use their own words. Export again to include them.`].filter(Boolean).join(' '),
            duration: 10000,
          } : undefined);
      }
      if (empty.length) toast.info(`Too few posts for a report on ${empty.length} ${empty.length === 1 ? 'day' : 'days'}: ${empty.slice(0, 5).map(showDay).join(', ')}${empty.length > 5 ? '…' : ''}`);
      if (saved) close();
    } catch (err) {
      if (!gone()) toast.error(err?.response?.data?.message || err.message || 'Export failed.');
    } finally {
      if (!gone()) { setBusy(false); setProgress(null); }
    }
  }, [blocker, perDay, period, close]);

  if (!open) return null;

  const [doing, percent] = progressOf(progress?.job);
  const many = progress?.total > 1;
  const left = timeLeft(progress, Date.now());
  const bar = many ? Math.round((100 * (progress.at - 1) + percent) / progress.total) : percent;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="brief-export-title"
        className="w-full max-w-lg rounded-xl bg-white shadow-2xl">

        <div className="flex items-start gap-3 border-b border-slate-100 p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <FileText className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="brief-export-title" className="text-[16px] font-bold leading-tight text-slate-900">Export Narrative Brief</h2>
            <p className="mt-1 text-[12.5px] leading-snug text-slate-500">
              What supports you, what is said against you, and what to say back. Downloads as a PDF.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close"
            className="-mr-1 -mt-1 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <fieldset disabled={busy} className={cn('space-y-5 p-5', busy && 'opacity-60')}>
          <div>
            <Label>Period</Label>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {[...WINDOWS, 'custom'].map((w) => {
                const on = w === 'custom' ? custom : !custom && days === w;
                return (
                  <button key={w} type="button" aria-pressed={on}
                    onClick={() => { if (w === 'custom') openCustom(); else { setCustom(false); setDays(w); } }}
                    className={cn('h-9 rounded-lg border text-[12.5px] font-medium transition-colors',
                      on ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50')}>
                    {w === 'custom' ? 'Custom' : `${w} days`}
                  </button>
                );
              })}
            </div>
            {custom && (
              <div className="mt-3 grid grid-cols-2 gap-3">
                {[['From', from, setFrom, undefined, to || today], ['To', to, setTo, from || undefined, today]].map(([label, value, set, min, max]) => (
                  <label key={label} className="block text-[11.5px] font-medium text-slate-500">
                    {label}
                    <input type="date" value={value} min={min} max={max} onChange={(e) => set(e.target.value)}
                      className="mt-1 block h-9 w-full rounded-lg border border-slate-200 px-3 text-[12.5px] text-slate-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200" />
                  </label>
                ))}
              </div>
            )}
            <div className={cn('mt-3 flex items-center gap-2 text-[12.5px]', blocker ? 'text-rose-600' : 'text-slate-600')}>
              <CalendarDays className="h-4 w-4 shrink-0" />
              {blocker || (dayCount === 1 ? showDay(period.to) : `${showDay(period.from)} to ${showDay(period.to)} (${dayCount} days)`)}
            </div>
          </div>

          {dayCount > 1 && (
            <div>
              <Label>Reports</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                <Choice on={!perDay} title="One report" hint="The whole period in one PDF" onClick={() => setDaily(false)} />
                <Choice on={perDay} title="One per day" disabled={dayCount > MAX_DAILY} onClick={() => setDaily(true)}
                  hint={dayCount > MAX_DAILY ? `For periods of up to ${MAX_DAILY} days` : `${dayCount} separate PDFs`} />
              </div>
            </div>
          )}
        </fieldset>

        <div className="border-t border-slate-100 p-5">
          {busy ? (
            <div className="mb-4" role="status">
              <div className="flex justify-between gap-3 text-[12.5px] text-slate-600">
                <span>{many ? `Report ${progress.at} of ${progress.total}. ` : ''}{doing}…</span>
                <span className="tabular-nums whitespace-nowrap">{left || `${bar}%`}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-indigo-600 transition-all duration-500" style={{ width: `${bar}%` }} />
              </div>
              {progress?.job?.stage === 'reading' && progress.job.total > 60 && (
                <p className="mt-2 text-[11.5px] leading-snug text-slate-500">
                  Each post is read once, so the next report is much faster. If you close this, the reading goes on.
                </p>
              )}
            </div>
          ) : (
            <p className="mb-4 text-[11.5px] leading-snug text-slate-500">
              Labels are set automatically. Read the examples before you share the report.
            </p>
          )}
          <div className="flex justify-end gap-2.5">
            <button type="button" onClick={close}
              className="h-9 rounded-lg border border-slate-200 px-4 text-[12.5px] font-medium text-slate-600 hover:bg-slate-50">
              Cancel
            </button>
            <button type="button" onClick={run} disabled={busy || !!blocker}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-[12.5px] font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {busy ? 'Making the PDF' : 'Download PDF'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BriefExportDialog;
