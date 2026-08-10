import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, Rocket, X, TrendingUp, ShieldAlert, Megaphone, Users, Newspaper } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';
import { useRegisterRefresh } from '../../components/PageRefresh';
import ConfirmDialog from '../../components/ConfirmDialog';

const ORANGE = '#E05F27';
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
const TENANT_TYPES = ['political', 'state', 'police'];
// Content sources the LLM analyses. "Mentions" = the social-media mentions feed
// (grievances); Alerts / Events map to those models. Default = all three.
const SOURCE_OPTS = [['all', 'All sources'], ['mentions', 'Mentions'], ['alerts', 'Alerts'], ['events', 'Events']];

const Suggestions = () => {
  const [tenants, setTenants] = useState([]);
  const [tenantKey, setTenantKey] = useState(''); // "type:id"
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState('');
  const [days, setDays] = useState(7);
  const [source, setSource] = useState('all');

  const loadTenants = async () => {
    const res = await axios.get(`${API_URL}/api/tenants`, auth());
    const t = res.data.tenants || {};
    setTenants(TENANT_TYPES.flatMap((type) => (t[type] || []).map((x) => ({ ...x, type }))));
  };
  const loadSuggestions = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${ADMIN_BASE}/suggestions`, auth());
      setSuggestions(res.data.suggestions || []);
    } finally { setLoading(false); }
  };

  useEffect(() => { loadTenants(); loadSuggestions(); }, []);

  // Mirrors the mount effect — the client <select> is as stale as the cards otherwise.
  useRegisterRefresh(() => Promise.all([loadTenants(), loadSuggestions()]), []);

  const generate = async () => {
    if (!tenantKey) { setMsg('Pick a tenant first.'); return; }
    const [type, id] = tenantKey.split(':');
    setGenerating(true); setMsg('');
    try {
      const sources = source === 'all' ? ['mentions', 'alerts', 'events'] : [source];
      await axios.post(`${ADMIN_BASE}/suggestions/${type}/${id}/generate`, { days, sources }, auth());
      await loadSuggestions();
      setMsg('Suggestions generated.');
    } catch (e) {
      setMsg(e.response?.status === 503
        ? "AI not configured on that tenant backend (check OLLAMA_BASE_URL / OPENAI_API_KEY / GEMINI_API_KEY)."
        : (e.response?.data?.message || 'Failed to generate.'));
    } finally { setGenerating(false); }
  };

  const dismiss = async (s) => {
    await axios.put(`${ADMIN_BASE}/suggestions/${s.type}/${s.id}/dismiss`, {}, auth());
    loadSuggestions();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-2 text-gray-800 font-bold">
          <Sparkles className="h-5 w-5" style={{ color: ORANGE }} /> AI Campaign Suggestions
        </div>
        <div className="flex items-center gap-2">
          <select value={tenantKey} onChange={(e) => setTenantKey(e.target.value)}
            className="h-10 px-3 text-sm border border-gray-200 rounded-lg bg-white">
            <option value="">Select a client…</option>
            {tenants.map((t) => <option key={`${t.type}:${t.id}`} value={`${t.type}:${t.id}`}>{(t.name || t.slug)} — {t.type}</option>)}
          </select>
          <select value={source} onChange={(e) => setSource(e.target.value)}
            className="h-10 px-3 text-sm border border-gray-200 rounded-lg bg-white">
            {SOURCE_OPTS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}
            className="h-10 px-3 text-sm border border-gray-200 rounded-lg bg-white">
            <option value={1}>Last 24 hrs</option>
            <option value={3}>Last 3 days</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
          </select>
          <button onClick={generate} disabled={generating}
            className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2 disabled:opacity-60" style={{ background: ORANGE }}>
            <Sparkles className="h-4 w-4" /> {generating ? 'Analysing…' : 'Generate suggestions'}
          </button>
        </div>
      </div>
      {msg && <p className="text-sm text-gray-500">{msg}</p>}
      <p className="text-xs text-gray-400">Suggestions are generated from each client's own selected content (mentions, alerts, events), analysed by AI and ranked by impact and urgency.</p>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !suggestions.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Sparkles className="h-10 w-10 mb-2" />
            <p className="text-sm">No suggestions yet. Pick a client and click Generate.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {suggestions.map((s) => (
              <SuggestionCard key={`${s.type}:${s.id}`} s={s} onDismiss={() => dismiss(s)} onApproved={loadSuggestions} />
            ))}
          </div>
        )}
    </div>
  );
};

const SuggestionCard = ({ s, onDismiss, onApproved }) => {
  const [budget, setBudget] = useState('');
  const [offerType, setOfferType] = useState('auction');
  const [fixedAmount, setFixedAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [approveErr, setApproveErr] = useState('');
  const IntentIcon = s.intent === 'counter' ? ShieldAlert : Megaphone;

  // Approving publishes a live auction to every approved creator, so it confirms in the
  // centered dialog with the payout and platforms restated — and, unlike before, a
  // failed publish is reported rather than silently leaving the card in place.
  const approve = async () => {
    setBusy(true);
    setApproveErr('');
    try {
      await axios.post(`${ADMIN_BASE}/suggestions/${s.type}/${s.id}/approve`, {
        tenant_id: s.tenant_id, tenant_name: s.tenant_name, title: s.title, summary: s.summary,
        suggested_message: s.suggested_message, target_platforms: s.target_platforms,
        target_reach: s.evidence?.target_reach, budgetMax: budget, offerType, fixedAmount,
      }, auth());
      setConfirmOpen(false);
      onApproved();
    } catch (e) {
      setApproveErr(e.response?.data?.message || 'Could not publish this auction.');
    } finally { setBusy(false); }
  };

  const payoutLabel = offerType === 'fixed'
    ? (Number(fixedAmount) > 0 ? `a fixed ₹${Number(fixedAmount).toLocaleString()}` : 'a fixed payout of ₹0')
    : (Number(budget) > 0 ? `bids up to ₹${Number(budget).toLocaleString()}` : 'an undisclosed budget');

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5 flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-gray-800">{s.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">{s.tenant_name} · <span className="capitalize">{s.type}</span></p>
        </div>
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
          <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1"><Newspaper className="h-3 w-3" /> Amplify</p>
          <ul className="list-disc list-inside text-xs text-gray-500">{s.suggested_news.slice(0, 4).map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        {(s.target_platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      {(s.recommendedInfluencers || []).length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1"><Users className="h-3 w-3" /> Recommended influencers</p>
          <div className="flex flex-wrap gap-1.5 mt-1">
            {s.recommendedInfluencers.map((inf) => (
              <span key={inf._id} className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                {inf.name || inf.email} · {Number(inf.totalFollowers).toLocaleString()}
              </span>
            ))}
          </div>
        </div>
      )}

      <p className="text-[11px] text-gray-400 mt-3">Based on {s.evidence?.grievance_count || 0} mentions · {s.evidence?.alert_count || 0} alerts · {s.evidence?.event_count || 0} events</p>
      <p className="text-[11px] text-gray-400 mt-1">
        {s.generated_by ? `Generated by ${s.generated_by}${s.generated_by_role ? ` (${s.generated_by_role})` : ''}` : 'Generated'}
        {s.generated_at ? ` · ${new Date(s.generated_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
      </p>
      {s.converted_by && <p className="text-[11px] text-green-600 mt-0.5">Sent to campaign by {s.converted_by}{s.converted_at ? ` · ${new Date(s.converted_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</p>}

      <div className="mt-4 pt-4 border-t border-gray-50 space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Offer type</span>
            <select value={offerType} onChange={(e) => setOfferType(e.target.value)} className={inp}>
              <option value="auction">Auction (bids)</option><option value="fixed">Fixed price</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{offerType === 'fixed' ? 'Fixed payout (₹)' : 'Budget max (₹)'}</span>
            {offerType === 'fixed'
              ? <input type="number" min={0} value={fixedAmount} onChange={(e) => setFixedAmount(e.target.value)} className={inp} />
              : <input type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)} className={inp} />}
          </label>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { setApproveErr(''); setConfirmOpen(true); }} disabled={busy}
            className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60" style={{ background: ORANGE }}>
            <Rocket className="h-4 w-4" /> {busy ? 'Publishing…' : 'Approve → auction'}
          </button>
          <button onClick={onDismiss} disabled={busy}
            className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-gray-500 border border-gray-200 hover:bg-gray-50">
            <X className="h-4 w-4" /> Dismiss
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        icon={Rocket}
        title="Publish this as an influencer auction?"
        description={(
          <span className="block space-y-2">
            <span className="block">
              <b className="text-gray-700">“{s.title}”</b> goes live to every approved creator with {payoutLabel}.
            </span>
            {(s.target_platforms || []).length > 0 && (
              <span className="block">Platforms: <b className="text-gray-700">{(s.target_platforms || []).join(', ')}</b></span>
            )}
            {approveErr && <span className="block font-semibold text-red-600">{approveErr}</span>}
          </span>
        )}
        confirmLabel="Publish auction"
        busy={busy}
        onCancel={() => { setConfirmOpen(false); setApproveErr(''); }}
        onConfirm={approve}
      />
    </div>
  );
};

const inp = 'w-full h-9 px-2 text-sm border border-gray-100 rounded-lg bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';

export default Suggestions;
