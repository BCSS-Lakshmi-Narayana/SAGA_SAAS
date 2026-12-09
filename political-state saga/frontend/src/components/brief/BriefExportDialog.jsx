/**
 * BriefExportDialog — choosing what to export, then exporting it.
 *
 * Three axes, and they are not independent:
 *   · WHAT    perception (everything, with quotes) / executive (short) / leader (one person)
 *   · WHEN    a preset window, or explicit dates
 *   · WHO     a leader, a handle, or neither
 *
 * ═══ THE RULE THIS DIALOG ENFORCES ═══════════════════════════════════════════════════
 * A leader brief without a leader has no subject. The backend 400s on it, which is
 * correct, but a user should not have to submit a form to discover that — so the option
 * is disabled with the reason visible rather than failing on submit.
 *
 * ═══ AND THE ONE IT WARNS ABOUT ══════════════════════════════════════════════════════
 * PDF export depends on fonts being present on the server. When a Telugu or Kannada face
 * is missing, the PDF still renders — with boxes where the text should be — and nobody
 * notices until a client opens it. So the font status is checked when the dialog opens
 * and the PDF option carries the warning, rather than letting a broken document out.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  X, Download, ExternalLink, FileText, Loader2, AlertTriangle, Check, Table2,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import {
  fetchReportData, openBriefReport, downloadBriefReport, downloadBriefPdf, getPdfStatus,
  briefToSheets, safeFilename,
} from '../../lib/briefReport';
import { exportSheetsToExcel } from '../../lib/excelExport';
import { buildReport } from '../../lib/politicalReports';

const REPORT_TYPES = [
  {
    key: 'perception',
    label: 'Perception report',
    hint: 'Everything: where things stand, what stands out, issue movement, the criticism '
      + 'itself, press against public, geography, the roster and the threat picture.',
    endpoint: 'leader',
  },
  {
    key: 'executive',
    label: 'Executive brief',
    hint: 'Short. The figures, what stands out, issue movement, press, alerts, threats and '
      + 'the roster. No quote appendix — this one is read in a meeting.',
    endpoint: 'political',
  },
  {
    key: 'politician',
    label: 'Leader brief',
    hint: 'One leader, benchmarked against colleagues on the same side. Needs a leader '
      + 'selected.',
    endpoint: 'political',
    needsLeader: true,
  },
];

const WINDOWS = [7, 14, 30, 60, 90];

const FORMATS = [
  { key: 'open', label: 'Open in a new tab', icon: ExternalLink },
  { key: 'html', label: 'Download as HTML', icon: Download },
  { key: 'pdf', label: 'Download as PDF', icon: FileText },
  /**
   * The tables, not a rendering of them — for the person who is going to sort, filter and
   * paste rather than read.
   *
   * The caveats ride along as the FIRST sheet, because a spreadsheet is the format most
   * likely to have one tab copied out of it and sent on alone. Every column that cannot
   * honestly be measured is left blank rather than zeroed: a filled-in cell gets sorted
   * and charted as though somebody had measured it.
   */
  { key: 'excel', label: 'Download as Excel', icon: Table2 },
];

const Field = ({ label, children, note }) => (
  <div className="space-y-1.5">
    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</div>
    {children}
    {note && <p className="text-[11px] text-slate-400 leading-snug">{note}</p>}
  </div>
);

const BriefExportDialog = ({ open, onClose, brief }) => {
  const [type, setType] = useState('perception');
  const [days, setDays] = useState(30);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [leader, setLeader] = useState('');
  const [handle, setHandle] = useState('');
  const [format, setFormat] = useState('open');
  const [busy, setBusy] = useState(false);
  const [fonts, setFonts] = useState(null);

  /**
   * Seeded from the window the user is already looking at. Exporting a different period
   * from the one on screen, silently, is how a report ends up disagreeing with the
   * dashboard it was generated from.
   */
  useEffect(() => {
    if (!open) return;
    if (brief?.window?.days) setDays(brief.window.days);
    /**
     * A custom window on screen seeds a custom window here. Falling back to a preset
     * would quietly export a different period from the one being looked at.
     */
    if (brief?.window?.custom && brief.window.from && brief.window.to) {
      setCustom(true);
      setFrom(String(brief.window.from).slice(0, 10));
      setTo(String(brief.window.to).slice(0, 10));
    }
    if (brief?.leader) setLeader(brief.leader);
    if (brief?.handle) setHandle(brief.handle);
    let cancelled = false;
    // The endpoint reports more than fonts (chrome path, limits); only the fonts matter here.
    getPdfStatus().then((s) => { if (!cancelled) setFonts(s?.fonts || null); });
    return () => { cancelled = true; };
  }, [open, brief?.window?.days, brief?.window?.custom, brief?.window?.from,
    brief?.window?.to, brief?.leader, brief?.handle]);

  const active = useMemo(() => REPORT_TYPES.find((r) => r.key === type), [type]);
  const leaders = brief?.available_leaders || [];
  const handles = brief?.available_handles || [];

  /** Why the export cannot run, in words, or null when it can. */
  const blocker = useMemo(() => {
    if (active?.needsLeader && !leader) {
      return 'A leader brief needs a leader. Pick one, or choose a different report.';
    }
    if (custom && (!from || !to)) return 'Both dates are needed for a custom window.';
    if (custom && from && to && from > to) return 'The start date is after the end date.';
    return null;
  }, [active, leader, custom, from, to]);

  const fontWarning = useMemo(() => {
    if (!fonts || format !== 'pdf') return null;
    /**
     * Two different failures with two different remedies, so they say different things.
     * "No fonts at all" is a deployment that never shipped backend/assets/fonts; a few
     * missing files is usually one script's face absent.
     */
    if (fonts.ok === false) {
      return 'No fonts could be embedded on the server, so the PDF will use whatever the '
        + 'rendering machine happens to have. Indic text will almost certainly print as '
        + 'boxes. Download the HTML instead until the font directory is deployed.';
    }
    if (fonts.missing?.length) {
      return `${fonts.missing.length} font file(s) missing on the server `
        + `(${fonts.missing.slice(0, 4).join(', ')}). Text in those scripts may print as `
        + 'boxes. Download the HTML instead, or ask for the fonts to be installed.';
    }
    return null;
  }, [fonts, format]);

  const run = useCallback(async () => {
    if (blocker) { toast.error(blocker); return; }
    setBusy(true);
    try {
      const params = custom ? { from, to } : { days };
      if (leader) params.leader = leader;
      if (handle) params.handle = handle;

      const data = await fetchReportData(active.endpoint, {
        ...params,
        ...(active.endpoint === 'political' ? { type: active.key } : {}),
      });
      const html = buildReport(data);

      const stamp = custom ? `${from}_${to}` : `${days}d`;
      const name = [
        'brief',
        active.key,
        leader ? leader.replace(/\s+/g, '-') : null,
        stamp,
      ].filter(Boolean).join('-');

      if (format === 'excel') {
        exportSheetsToExcel({ sheets: briefToSheets(data), fileName: safeFilename(name) });
        toast.success('Workbook downloaded.');
      } else if (format === 'pdf') {
        await downloadBriefPdf(html, name, { footer: 'page' });
        toast.success('PDF downloaded.');
      } else if (format === 'html') {
        downloadBriefReport(html, name);
        toast.success('Report downloaded.');
      } else {
        const opened = openBriefReport(html, name);
        /**
         * Falls back rather than failing. A blocked popup is a browser setting, not a
         * problem with the report, and the user wanted the document either way.
         */
        if (!opened) {
          downloadBriefReport(html, name);
          toast.success('Popup was blocked, so the report was downloaded instead.');
        }
      }
      onClose?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || err.message || 'Export failed.');
    } finally {
      setBusy(false);
    }
  }, [blocker, custom, from, to, days, leader, handle, active, format, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto
                    bg-slate-900/40 p-4 sm:p-8">
      <div className="w-full max-w-xl rounded-lg bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="text-base font-bold text-slate-900">Export brief</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 px-5 py-4">
          <Field label="Report">
            <div className="space-y-1.5">
              {REPORT_TYPES.map((r) => {
                const disabled = r.needsLeader && !leader;
                return (
                  <button key={r.key} type="button" onClick={() => setType(r.key)}
                    className={cn(
                      'w-full rounded border px-3 py-2 text-left transition',
                      type === r.key
                        ? 'border-indigo-400 bg-indigo-50'
                        : 'border-slate-200 hover:bg-slate-50',
                      disabled && 'opacity-60',
                    )}>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-800">{r.label}</span>
                      {type === r.key && <Check className="h-3.5 w-3.5 text-indigo-600" />}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{r.hint}</p>
                    {disabled && (
                      <p className="mt-1 text-[11px] font-medium text-amber-700">
                        Pick a leader below to use this report.
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </Field>

          <Field
            label="Window"
            note="Seeded from the window on screen, so the document and the dashboard agree
                  unless you change it here."
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {WINDOWS.map((d) => (
                <button key={d} type="button"
                  onClick={() => { setCustom(false); setDays(d); }}
                  className={cn(
                    'rounded border px-2.5 py-1 text-xs font-medium',
                    !custom && days === d
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700'
                      : 'border-slate-300 text-slate-600 hover:bg-slate-50',
                  )}>
                  {d}d
                </button>
              ))}
              <button type="button" onClick={() => setCustom(true)}
                className={cn(
                  'rounded border px-2.5 py-1 text-xs font-medium',
                  custom
                    ? 'border-indigo-400 bg-indigo-50 text-indigo-700'
                    : 'border-slate-300 text-slate-600 hover:bg-slate-50',
                )}>
                Custom
              </button>
            </div>
            {custom && (
              <div className="mt-2 flex items-center gap-2">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs" />
                <span className="text-xs text-slate-400">to</span>
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs" />
              </div>
            )}
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Leader" note="Leave blank for everyone combined.">
              <select value={leader} onChange={(e) => setLeader(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs">
                <option value="">All leaders</option>
                {leaders.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name} ({l.mentions})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Handle" note="Narrows to one account's posts.">
              <select value={handle} onChange={(e) => setHandle(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs">
                <option value="">Any handle</option>
                {handles.map((h) => (
                  <option key={h.handle} value={h.handle}>
                    @{h.handle} ({h.total})
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Format">
            <div className="flex flex-wrap gap-1.5">
              {FORMATS.map((f) => {
                const Icon = f.icon;
                return (
                  <button key={f.key} type="button" onClick={() => setFormat(f.key)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium',
                      format === f.key
                        ? 'border-indigo-400 bg-indigo-50 text-indigo-700'
                        : 'border-slate-300 text-slate-600 hover:bg-slate-50',
                    )}>
                    <Icon className="h-3.5 w-3.5" /> {f.label}
                  </button>
                );
              })}
            </div>
            {fontWarning && (
              <div className="mt-2 flex items-start gap-2 rounded border border-amber-300
                              bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{fontWarning}</span>
              </div>
            )}
          </Field>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200
                        px-5 py-3">
          <p className="text-[11px] leading-snug text-slate-500">
            {blocker || 'Every caveat on screen is carried into the document.'}
          </p>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={onClose}
              className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium
                         text-slate-600 hover:bg-slate-50">
              Cancel
            </button>
            <button type="button" onClick={run} disabled={busy || !!blocker}
              className="inline-flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5
                         text-xs font-semibold text-white hover:bg-indigo-700
                         disabled:cursor-not-allowed disabled:opacity-50">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? 'Building…' : 'Export'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BriefExportDialog;
