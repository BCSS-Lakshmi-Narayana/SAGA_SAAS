import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

const ORANGE = '#E05F27';
const RED = '#DC2626';

// Same field styling as the admin modals (bg-gray-50/50, navy focus ring); only the
// fixed 36px height is dropped so the reason box can be a few rows tall.
const areaCls = 'w-full px-2.5 py-2 text-sm border border-gray-100 dark:border-slate-700 rounded-lg bg-gray-50/50 dark:bg-slate-800 dark:text-slate-100 resize-none focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';

/**
 * Centered confirmation dialog — the replacement for window.confirm / window.prompt.
 *
 * Plain conditional render, no portal: every other modal in this app mounts inline
 * inside its page and nothing in the layout clips a `fixed` child.
 *
 * Carries `dark:` variants throughout because the creator portal puts a `dark` class on
 * the root element (see pages/influencer/ThemeContext.jsx) — the admin pages are
 * light-only, where those variants simply never match.
 */
const ConfirmDialog = ({
  open,
  tone = 'primary',
  icon: Icon,
  title,
  description,
  reasonLabel,
  reasonPlaceholder,
  reasonRequired = false,
  reasonPresets,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  busy = false,
  onCancel,
  onConfirm,
}) => {
  const [reason, setReason] = useState('');
  const areaRef = useRef(null);
  const confirmRef = useRef(null);

  const wantsReason = !!reasonLabel;
  const danger = tone === 'danger';
  // Blocked covers both "request in flight" and "required reason still empty", so the
  // button state and the ⌘⏎ shortcut can never disagree.
  const blocked = busy || (reasonRequired && !reason.trim());

  const cancel = () => { if (!busy) onCancel?.(); };
  const confirm = () => { if (!blocked) onConfirm?.(wantsReason ? reason.trim() : ''); };

  // The dialog stays mounted between opens, so wipe the reason on every closed→open
  // transition — otherwise the last rejection's text leaks into the next request.
  useEffect(() => {
    if (!open) return undefined;
    setReason('');
    // Deferred focus like the other admin modals: the node is only reachable once the
    // browser has painted the panel.
    const t = setTimeout(() => (wantsReason ? areaRef : confirmRef).current?.focus(), 10);
    return () => clearTimeout(t);
    /* eslint-disable-next-line */
  }, [open]);

  // Restores whatever the page had set rather than hard-coding '' — a parent modal may
  // already be holding the scroll lock underneath this one.
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (busy) return; // never let a shortcut fire a second request mid-flight
      if (e.key === 'Escape') { e.preventDefault(); onCancel?.(); }
      // Cmd/Ctrl+Enter, not bare Enter — inside the reason textarea Enter has to stay a newline.
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !blocked) { e.preventDefault(); confirm(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    /* eslint-disable-next-line */
  }, [open, busy, blocked, reason, wantsReason]);

  // Presets append instead of replacing: an admin normally picks a canned reason and
  // then adds their own words to it.
  const addPreset = (p) => {
    setReason((r) => (r.trim() ? `${r.trim()}, ${p}` : p));
    areaRef.current?.focus();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm"
      onClick={cancel} role="dialog" aria-modal="true">
      <div className="bg-white dark:bg-[#162033] rounded-2xl shadow-2xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}>
        {Icon && (
          <div className={`mx-auto h-11 w-11 rounded-full flex items-center justify-center ${danger ? 'bg-red-50 dark:bg-red-950/30' : 'bg-orange-50 dark:bg-orange-950/30'}`}>
            <Icon className="h-5 w-5" style={{ color: danger ? RED : ORANGE }} />
          </div>
        )}

        <div className="text-center space-y-1">
          <h3 className="font-bold text-gray-800 dark:text-slate-100">{title}</h3>
          {/* A div, not a p — description takes arbitrary JSX and a block child inside a
              <p> is invalid markup that React strips at hydration. */}
          {description && <div className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">{description}</div>}
        </div>

        {wantsReason && (
          <label className="block space-y-1.5 text-left pt-1">
            <span className="text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider">
              {reasonLabel}{reasonRequired ? <span className="text-red-500"> *</span> : <span className="text-gray-300 dark:text-slate-600"> · optional</span>}
            </span>
            <textarea ref={areaRef} value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
              disabled={busy} className={areaCls} placeholder={reasonPlaceholder} />
            {Array.isArray(reasonPresets) && reasonPresets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {reasonPresets.map((p) => (
                  <button key={p} type="button" onClick={() => addPreset(p)} disabled={busy}
                    className="text-xs px-2.5 py-1 rounded-full border bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-60">
                    {p}
                  </button>
                ))}
              </div>
            )}
          </label>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={cancel} disabled={busy}
            className="h-9 px-4 rounded-lg text-xs font-bold text-gray-500 dark:text-slate-400 border border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800 disabled:opacity-60">
            {cancelLabel}
          </button>
          <button ref={confirmRef} type="button" onClick={confirm} disabled={blocked}
            className={`flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold text-white transition disabled:opacity-60 disabled:cursor-not-allowed ${danger ? 'bg-red-600 hover:bg-red-700' : ''}`}
            style={danger ? {} : { background: ORANGE }}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export { ConfirmDialog };
export default ConfirmDialog;
