import React, { useEffect, useState, useCallback } from 'react';
import api from '../lib/api';
import { useRegisterRefresh } from '../components/PageRefresh';
import {
  Sparkles, TrendingUp, ShieldAlert, Megaphone, Newspaper, X, Send, RefreshCw,
} from 'lucide-react';

// ── Source options (Mentions = grievances feed · Alerts · Events) ──────────────
const SOURCE_OPTIONS = [
  { v: 'all', label: 'All sources' },
  { v: 'mentions', label: 'Mentions' },
  { v: 'alerts', label: 'Alerts' },
  { v: 'events', label: 'Events' },
];
const DAY_OPTIONS = [
  { v: 1, label: 'Last 24 hrs' },
  { v: 3, label: 'Last 3 days' },
  { v: 7, label: 'Last 7 days' },
  { v: 30, label: 'Last 30 days' },
];
const STATUS_TABS = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'New' },
  { key: 'converted', label: 'Sent to Campaign' },
  { key: 'dismissed', label: 'Dismissed' },
];

const PRIORITY_CLS = {
  critical: 'bg-red-50 text-red-700 border-red-200',
  high: 'bg-orange-50 text-orange-700 border-orange-200',
  medium: 'bg-amber-50 text-amber-700 border-amber-200',
  low: 'bg-gray-50 text-gray-500 border-gray-200',
};
const SENT_CLS = {
  negative: 'bg-red-50 text-red-600', positive: 'bg-green-50 text-green-700',
  neutral: 'bg-gray-100 text-gray-500', mixed: 'bg-indigo-50 text-indigo-700',
};

export default function AiSuggestions() {
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState('');
  const [days, setDays] = useState(7);
  const [source, setSource] = useState('all');
  const [statusTab, setStatusTab] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/campaign-suggestions', { params: { status: statusTab } });
      setSuggestions(res.data.suggestions || []);
    } catch (e) {
      setMsg(e?.response?.data?.message || 'Failed to load suggestions.');
    } finally {
      setLoading(false);
    }
  }, [statusTab]);

  useEffect(() => { load(); }, [load]);

  // The card grid is this one request. `load` sends the status tab to the
  // server and already carries it in its own useCallback deps, so listing
  // load's identity keeps the header button on the tab the user is viewing.
  useRegisterRefresh(load, [load]);

  const generate = async () => {
    setGenerating(true); setMsg('');
    try {
      const sources = source === 'all' ? ['mentions', 'alerts', 'events'] : [source];
      await api.post('/campaign-suggestions/generate', { days, sources });
      setStatusTab('new');
      await load();
      setMsg('Suggestions generated.');
    } catch (e) {
      setMsg(e?.response?.status === 503
        ? 'AI is not configured on the server (check OLLAMA_BASE_URL / OLLAMA_MODEL).'
        : (e?.response?.data?.message || 'Failed to generate suggestions.'));
    } finally {
      setGenerating(false);
    }
  };

  const dismiss = async (s) => {
    try {
      await api.put(`/campaign-suggestions/${s.id}`, { status: 'dismissed' });
      load();
    } catch (e) { setMsg(e?.response?.data?.message || 'Failed to dismiss.'); }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-6">
      {/* ── Controls ── */}
      <div className="flex flex-wrap items-end gap-3 justify-between mb-4">
        <div className="flex items-center gap-2 text-gray-800 font-bold text-lg">
          <Sparkles className="h-5 w-5 text-orange-500" /> AI Campaign Suggestions
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label className="text-[11px] text-gray-500 block">Content source</label>
            <select value={source} onChange={(e) => setSource(e.target.value)}
              className="h-9 px-3 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-orange-300">
              {SOURCE_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-gray-500 block">Time range</label>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}
              className="h-9 px-3 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-orange-300">
              {DAY_OPTIONS.map((d) => <option key={d.v} value={d.v}>{d.label}</option>)}
            </select>
          </div>
          <button onClick={generate} disabled={generating}
            className="h-9 px-5 rounded-lg font-bold text-xs text-white flex items-center gap-2 bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
            {generating ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generating ? 'Analysing…' : 'Generate suggestions'}
          </button>
        </div>
      </div>

      <p className="text-xs text-gray-400 mb-3">
        Suggestions are generated from your own selected content (mentions, alerts, events), analysed by AI and ranked by impact and urgency.
      </p>
      {msg && <p className="text-sm text-gray-500 mb-3">{msg}</p>}

      {/* ── Status tabs ── */}
      <div className="flex items-center gap-2 mb-4">
        {STATUS_TABS.map((t) => (
          <button key={t.key} onClick={() => setStatusTab(t.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold transition ${
              statusTab === t.key ? 'bg-orange-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
            }`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20 text-gray-400">
          <RefreshCw className="h-6 w-6 animate-spin" />
        </div>
      ) : !suggestions.length ? (
        <div className="flex flex-col items-center justify-center py-16 text-gray-300">
          <Sparkles className="h-10 w-10 mb-2" />
          <p className="text-sm">No suggestions here yet. Pick your sources and click Generate.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {suggestions.map((s) => (
            <SuggestionCard key={s.id} s={s} onDismiss={() => dismiss(s)} onChanged={load} setMsg={setMsg} />
          ))}
        </div>
      )}
    </div>
  );
}

function SuggestionCard({ s, onDismiss, onChanged, setMsg }) {
  const [budget, setBudget] = useState('');
  const [reach, setReach] = useState(s.evidence?.target_reach || '');
  const [busy, setBusy] = useState(false);
  const [showSend, setShowSend] = useState(false);
  const IntentIcon = s.intent === 'counter' ? ShieldAlert : Megaphone;
  const converted = s.status === 'converted';

  const sendToViral = async () => {
    setBusy(true);
    try {
      await api.post(`/campaign-suggestions/${s.id}/send-to-viral`, {
        budget: Number(budget) || undefined,
        target_reach: Number(reach) || undefined,
      });
      setMsg && setMsg('Sent to Viral Campaign — pending Super Admin review.');
      onChanged();
    } catch (e) {
      setMsg && setMsg(e?.response?.data?.message || 'Failed to send to Viral Campaign.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5 flex flex-col shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-bold text-gray-800">{s.title}</h3>
        <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full border ${PRIORITY_CLS[s.priority] || PRIORITY_CLS.low}`}>{s.priority}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-2">
        <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${s.intent === 'counter' ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}>
          <IntentIcon className="h-3 w-3" /> {s.intent === 'counter' ? 'Counter' : 'Amplify'}
        </span>
        <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${SENT_CLS[s.sentiment] || ''}`}>{s.sentiment}</span>
        <span className="inline-flex items-center gap-1 text-[10px] text-gray-500"><TrendingUp className="h-3 w-3" /> Impact {s.impact_score} · Urgency {s.urgency_score}</span>
      </div>

      {s.summary && <p className="text-sm text-gray-600 mt-2">{s.summary}</p>}
      {s.suggested_message && (
        <div className="mt-2 text-sm bg-gray-50 rounded-lg p-2 text-gray-700"><span className="font-semibold">Message: </span>{s.suggested_message}</div>
      )}

      {(s.suggested_news || []).length > 0 && (
        <div className="mt-2">
          <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1"><Newspaper className="h-3 w-3" /> Talking points</p>
          <ul className="list-disc list-inside text-xs text-gray-500">{s.suggested_news.slice(0, 4).map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        {(s.target_platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      <p className="text-[11px] text-gray-400 mt-3">
        Based on {s.evidence?.grievance_count || 0} mentions · {s.evidence?.alert_count || 0} alerts · {s.evidence?.event_count || 0} events
        {Array.isArray(s.evidence?.sources) && s.evidence.sources.length ? ` (${s.evidence.sources.join(', ')})` : ''}
      </p>
      <p className="text-[11px] text-gray-400 mt-1">
        {s.generated_by ? `Generated by ${s.generated_by}${s.generated_by_role ? ` (${s.generated_by_role})` : ''}` : 'Generated'}
        {s.generated_at ? ` · ${new Date(s.generated_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
      </p>
      {s.converted_by && (
        <p className="text-[11px] text-green-600 mt-0.5 flex items-center gap-1">
          <Send className="h-3 w-3" /> Sent to campaign by {s.converted_by}
          {s.converted_at ? ` · ${new Date(s.converted_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
        </p>
      )}

      {/* ── Actions ── */}
      {converted ? (
        <div className="mt-4 pt-3 border-t border-gray-50 text-xs font-semibold text-green-600 flex items-center gap-1">
          <Send className="h-3.5 w-3.5" /> Sent to Viral Campaign
        </div>
      ) : (
        <div className="mt-4 pt-4 border-t border-gray-50 space-y-3">
          {showSend && (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Budget (₹)</span>
                <input type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)}
                  className="w-full h-9 px-2 text-sm border border-gray-100 rounded-lg bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/10" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Target reach</span>
                <input type="number" min={0} value={reach} onChange={(e) => setReach(e.target.value)}
                  className="w-full h-9 px-2 text-sm border border-gray-100 rounded-lg bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/10" />
              </label>
            </div>
          )}
          <div className="flex gap-2">
            {showSend ? (
              <button onClick={sendToViral} disabled={busy}
                className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
                <Send className="h-4 w-4" /> {busy ? 'Sending…' : 'Confirm → Viral Campaign'}
              </button>
            ) : (
              <button onClick={() => setShowSend(true)} disabled={busy || s.status === 'dismissed'}
                className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
                <Send className="h-4 w-4" /> Send to Viral Campaign
              </button>
            )}
            {s.status !== 'dismissed' && (
              <button onClick={onDismiss} disabled={busy}
                className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-gray-500 border border-gray-200 hover:bg-gray-50">
                <X className="h-4 w-4" /> Dismiss
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
