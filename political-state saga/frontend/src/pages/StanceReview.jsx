/**
 * StanceReview — the human side of the confidence gate.
 *
 * The stance pipeline flags a verdict `needs_review` when it is not confident: the
 * confidence gate tripped, or Stage 4 (the model) and Stage 5 (the roster matrix)
 * disagreed with no `target_tone` to arbitrate between them. Before this screen
 * existed, that flag went nowhere — the gate's entire purpose, routing an uncertain
 * verdict to a person instead of publishing it, had no effect.
 *
 * Covers all four content types, because all four run the same analysis pipeline:
 * mentions (Grievance), content (Content), alerts (Alert), news (NewsArticle).
 *
 * Accepting a verdict unchanged IS a review. "A human looked and agreed" is a
 * different state from "nobody has looked yet", and only the first one should clear
 * the item from the queue.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldQuestion, Check, Loader2, RefreshCw, MessageSquare,
  FileText, AlertTriangle, Newspaper, ExternalLink,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { cn } from '../lib/utils';
import {
  resolveStance, stanceBadgeText, toneClasses, stanceSourceText,
} from '../lib/sentiment';

const TYPES = [
  { key: 'all', label: 'All', icon: ShieldQuestion },
  { key: 'mentions', label: 'Mentions', icon: MessageSquare },
  { key: 'content', label: 'Content', icon: FileText },
  { key: 'alerts', label: 'Alerts', icon: AlertTriangle },
  { key: 'news', label: 'News', icon: Newspaper },
];

/** The verdicts a reviewer can assign. Must match the backend's STANCES list. */
const STANCE_OPTIONS = [
  { value: 'pro_client', label: 'Supportive' },
  { value: 'pro_client_indirect', label: 'Supportive (indirect)' },
  { value: 'anti_client', label: 'Opposing' },
  { value: 'anti_client_indirect', label: 'Opposing (indirect)' },
  { value: 'neutral', label: 'Neutral' },
  { value: 'unrelated', label: 'Unrelated' },
];

const Pill = ({ children, className }) => (
  <span className={cn(
    'inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full',
    className,
  )}>
    {children}
  </span>
);

const QueueRow = ({ item, onResolve, busy }) => {
  const verdict = useMemo(
    // The queue returns the stored block as `verdict`; resolveStance applies the same
    // label mapping the rest of the app uses (RULE 1).
    () => resolveStance(item.verdict?.stance, item.verdict?.client_sentiment),
    [item],
  );
  const tone = toneClasses(verdict.tone);
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState('');

  const v = item.verdict || {};

  return (
    <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <Pill className="bg-slate-100 text-slate-700">{item.type}</Pill>
            {item.platform && (
              <Pill className="bg-slate-100 text-slate-600">{item.platform}</Pill>
            )}
            <Pill className={tone.badge}>{stanceBadgeText(verdict)}</Pill>
            {v.stance_source && (
              <Pill className="bg-indigo-50 text-indigo-700">
                via {stanceSourceText(v.stance_source)}
              </Pill>
            )}
          </div>
          <p className="text-sm text-slate-800 break-words line-clamp-4">
            {item.text || <span className="italic text-slate-400">(no text)</span>}
          </p>
        </div>
        {item.at && (
          <span className="text-[11px] text-slate-400 whitespace-nowrap">
            {new Date(item.at).toLocaleString()}
          </span>
        )}
      </div>

      {/**
        * Why this item is here. Without the reason a reviewer has to guess what the
        * pipeline was unsure about, which is how a queue gets rubber-stamped.
        */}
      {v.review_reason && (
        <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded px-2 py-1.5">
          <strong>Flagged:</strong> {v.review_reason}
        </div>
      )}

      {/* The evidence the matrix used, so the reviewer can judge it rather than re-read
          the post from scratch. target_tone and generic_sentiment are shown separately
          on purpose — they answer different questions (THE ONE RULE). */}
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-[11px]">
        {[
          ['stance', v.stance],
          ['tone toward target', v.target_tone ?? '— not extracted'],
          ['text tone', v.generic_sentiment],
          ['effect on client', v.client_sentiment],
          ['target', v.target_entity_canonical || v.target],
          ['rule', v.stance_rationale],
          ['roster', v.roster_version],
          ['relevance', v.client_relevance],
        ].filter(([, val]) => val !== undefined && val !== null && val !== '').map(([k, val]) => (
          <div key={k}>
            <dt className="text-slate-400 uppercase tracking-wide">{k}</dt>
            <dd className="text-slate-700 font-medium break-words">{String(val)}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
        <select
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          className="text-xs border border-slate-300 rounded px-2 py-1.5 bg-white"
        >
          <option value="">Keep the current verdict</option>
          {STANCE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>Change to: {o.label}</option>
          ))}
        </select>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          className="text-xs border border-slate-300 rounded px-2 py-1.5 flex-1 min-w-[140px]"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => onResolve(item, choice || undefined, note)}
          className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded
                     bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          {choice ? 'Override & resolve' : 'Accept & resolve'}
        </button>
        {item.link && (
          <a href={item.link} target="_blank" rel="noreferrer"
             className="text-xs text-indigo-600 inline-flex items-center gap-1">
            <ExternalLink className="h-3 w-3" /> open
          </a>
        )}
      </div>
    </div>
  );
};

const StanceReview = () => {
  const [type, setType] = useState('all');
  const [data, setData] = useState({ items: [], total: 0, by_type: {}, capped: false });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/grievances/review-queue', { params: { type, limit: 50 } });
      setData(res.data || { items: [], total: 0, by_type: {} });
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to load the review queue');
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => { load(); }, [load]);

  const resolve = async (item, stance, note) => {
    setBusyId(item.id);
    try {
      await api.put(`/grievances/${item.id}/review`, { stance, note }, {
        params: { type: item.type },
      });
      toast.success(stance ? 'Verdict overridden' : 'Verdict accepted');
      // Drop it locally so the reviewer sees progress without a full refetch.
      setData((d) => ({
        ...d,
        items: d.items.filter((i) => !(i.id === item.id && i.type === item.type)),
        total: Math.max(0, d.total - 1),
      }));
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save the review');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldQuestion className="h-5 w-5 text-amber-600" />
            Stance review
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Verdicts the pipeline was not confident about. Nothing here has been
            published as final.
          </p>
        </div>
        <button type="button" onClick={load}
          className="inline-flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded
                     border border-slate-300 hover:bg-slate-50">
          <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} /> Refresh
        </button>
      </div>

      <div className="flex gap-1 flex-wrap">
        {TYPES.map((t) => {
          const Icon = t.icon;
          const count = t.key === 'all'
            ? Object.values(data.by_type || {}).reduce((s, b) => s + (b.count || 0), 0)
            : data.by_type?.[t.key]?.count;
          return (
            <button key={t.key} type="button" onClick={() => setType(t.key)}
              className={cn(
                'inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full border',
                type === t.key
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50',
              )}>
              <Icon className="h-3 w-3" />
              {t.label}
              {count !== undefined && <span className="opacity-70">({count})</span>}
            </button>
          );
        })}
      </div>

      {/* A truncated page must never read as the whole queue. */}
      {data.capped && (
        <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded px-3 py-2">
          More than 200 items in at least one category — ordering across categories is
          approximate here. Filter to a single type to page through it accurately.
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-slate-500 py-10 justify-center">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : data.items.length === 0 ? (
        <div className="text-center py-14 text-slate-500">
          <Check className="h-8 w-8 mx-auto mb-2 text-emerald-500" />
          <p className="font-medium text-slate-700">Nothing waiting for review</p>
          <p className="text-sm mt-1">
            Every scored item passed the confidence gate.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {data.items.map((item) => (
            <QueueRow
              key={`${item.type}:${item.id}`}
              item={item}
              busy={busyId === item.id}
              onResolve={resolve}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default StanceReview;
