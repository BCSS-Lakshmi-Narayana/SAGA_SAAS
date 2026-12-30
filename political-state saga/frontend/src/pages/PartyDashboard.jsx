import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { alertsLink, mentionsLink } from '../lib/evidenceLinks';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip as RechartsTooltip } from 'recharts';
import api, { resolveMediaUrl } from '../lib/api';
import { Card } from '../components/ui/card';
import { useCandidate } from '../context/CandidateContext';
import { useTenant } from '../context/TenantContext';
import { MapPin, Users, Shield, BarChart3, AlertTriangle, ArrowRight, ChevronDown, RefreshCw, X } from 'lucide-react';
import ConstituencyMap from './ConstituencyMap';

// Known party colours + full names; unknown parties fall back to a rotating palette.
const PARTY_META = {
  TDP: { color: '#d97706', full: 'Telugu Desam Party' },
  INC: { color: '#2563eb', full: 'Indian National Congress' },
  BRS: { color: '#ec4899', full: 'Bharat Rashtra Samithi' },
  BJP: { color: '#f97316', full: 'Bharatiya Janata Party' },
  AIMIM: { color: '#059669', full: 'All India Majlis-e-Ittehadul Muslimeen' },
  CPI: { color: '#dc2626', full: 'Communist Party of India' },
  YSRCP: { color: '#1d4ed8', full: 'YSR Congress Party' },
  DMK: { color: '#e11d48', full: 'Dravida Munnetra Kazhagam' },
};
const PALETTE = ['#7c3aed', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#6366f1', '#14b8a6', '#ec4899'];
const partyMeta = (party, i) => PARTY_META[String(party || '').toUpperCase()] || { color: PALETTE[i % PALETTE.length], full: party };

const POS_LABEL = { cm: 'Chief Minister', minister: 'Minister', mp: 'Member of Parliament', mla: 'MLA', mlc: 'MLC', other: 'Leader' };
const norm = (s) => String(s || '').trim().toLowerCase();
const emptySent = () => ({ total: 0, positive: 0, negative: 0, neutral: 0 });

const candidateSentiment = (candidate, constituencyMap, stateTotals) => {
  const c = candidate.constituency || {};
  if (c.constituency_level === 'state') return { ...emptySent(), ...stateTotals };
  const acs = [c.selected_constituency, ...((c.assembly_segments || []).map((s) => s.name))].map(norm).filter(Boolean);
  const out = emptySent();
  const seen = new Set();
  acs.forEach((ac) => { if (seen.has(ac)) return; seen.add(ac); const b = constituencyMap[ac]; if (!b) return;
    out.total += b.total; out.positive += b.positive; out.negative += b.negative; out.neutral += b.neutral; });
  return out;
};

const pct = (n, t) => (t ? Math.round((n / t) * 100) : 0);

const CompactSentimentBar = ({ summary, accent }) => {
  const t = summary.total || 0;
  const segs = [
    { label: '+VE', v: summary.positive, bg: 'bg-emerald-500', text: 'text-emerald-600' },
    { label: 'MIXED', v: summary.neutral, bg: 'bg-amber-400', text: 'text-amber-600' },
    { label: '-VE', v: summary.negative, bg: 'bg-rose-500', text: 'text-rose-600' },
  ];
  return (
    <div className="w-[104px] shrink-0 rounded-xl border bg-white/95 px-2.5 py-2 shadow-sm" style={{ borderColor: `${accent}30` }}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[8px] font-semibold uppercase tracking-[0.16em] text-slate-500">Sentiment</span>
        <span className="text-[9px] font-bold text-slate-800">{t}</span>
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
        {segs.map((s) => <div key={s.label} className={s.bg} style={{ width: `${pct(s.v, t)}%` }} />)}
      </div>
      <div className="mt-1.5 grid grid-cols-3 gap-1 text-center">
        {segs.map((s) => (
          <div key={s.label} className="space-y-0.5">
            <p className="text-[7px] font-semibold uppercase text-slate-500">{s.label}</p>
            <p className={`text-[9px] font-bold ${s.text}`}>{pct(s.v, t)}%</p>
          </div>
        ))}
      </div>
    </div>
  );
};

const SectionCard = ({ icon: Icon, iconTint, title, extra, right, children, className = '' }) => (
  <Card className={`overflow-hidden ${className}`}>
    <div className="flex items-center justify-between border-b px-5 py-3">
      <div className="flex items-center gap-2">
        <div className={`rounded-lg p-1.5 ${iconTint}`}><Icon className="h-3.5 w-3.5" /></div>
        <h3 className="text-[13px] font-semibold text-slate-800">{title}</h3>
        {extra && <span className="ml-1 text-[10px] text-slate-400">{extra}</span>}
      </div>
      {right}
    </div>
    {children}
  </Card>
);

const ViewLink = ({ to, label = 'View All' }) => (
  <Link to={to} className="flex items-center gap-0.5 text-[11px] font-medium text-violet-600 hover:text-violet-700">{label} <ArrowRight className="h-3 w-3" /></Link>
);

// Selected-candidate view: photo card + that candidate's area sentiment & grievance
// summary + the whole-state map with their constituency pinned. "View Grievances"
// jumps to the grievance list scoped to this candidate (?candidate_id=…).
const CandidateHero = ({ candidate, summary, stateName, color, onView, onClear, className = '' }) => {
  const c = candidate.constituency || {};
  const constLabel = c.selected_constituency || candidate.party_name || 'Constituency';
  const tot = summary?.total || 0;
  const pos = summary?.positive || 0, neg = summary?.negative || 0, neu = summary?.neutral || 0;
  const rows = [
    { label: '+Ve', value: pos, color: '#10b981' },
    { label: 'Mixed', value: neu, color: '#f59e0b' },
    { label: '-Ve', value: neg, color: '#ef4444' },
  ];
  const tiles = [
    { label: 'Total', value: tot, cls: 'bg-slate-50 text-slate-700' },
    { label: '+Ve', value: pos, cls: 'bg-emerald-50 text-emerald-600' },
    { label: 'Mixed', value: neu, cls: 'bg-amber-50 text-amber-600' },
    { label: '-Ve', value: neg, cls: 'bg-rose-50 text-rose-600' },
  ];
  return (
    <Card className={`overflow-hidden ${className}`}>
      <div className="flex items-center justify-between border-b px-5 py-3" style={{ background: `${color}0d` }}>
        <div className="flex items-center gap-2">
          <div className="rounded-lg p-1.5" style={{ background: `${color}20` }}><BarChart3 className="h-4 w-4" style={{ color }} /></div>
          <h3 className="text-[13px] font-semibold text-slate-800">{constLabel} Constituency</h3>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={onView} className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-[11px] font-bold text-white" style={{ background: color }}>
            View Grievances <ArrowRight className="h-3 w-3" />
          </button>
          <button onClick={onClear} className="flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /> Clear</button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-0 lg:grid-cols-12">
        {/* Left — candidate card + sentiment + grievance summary */}
        <div className="space-y-4 border-b p-4 lg:col-span-4 lg:border-b-0 lg:border-r">
          <div className="relative overflow-hidden rounded-2xl" style={{ minHeight: 190 }}>
            {candidate.photo_url
              ? <img src={resolveMediaUrl(candidate.photo_url)} alt={candidate.name} className="h-[210px] w-full object-cover object-top" />
              : <div className="flex h-[210px] w-full items-center justify-center text-4xl font-bold text-white" style={{ background: color }}>{(candidate.name || '?').charAt(0)}</div>}
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-3">
              <p className="text-sm font-bold leading-tight text-white">{candidate.name}</p>
              <p className="text-[10px] text-white/80">{POS_LABEL[candidate.position] || candidate.position}</p>
              <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[9px] font-semibold text-white"><MapPin className="h-2.5 w-2.5" />{constLabel}</span>
            </div>
          </div>

          <div className="rounded-xl border p-3">
            <p className="mb-2 text-[11px] font-semibold text-slate-700">Sentiment Analysis</p>
            <div className="flex items-center gap-3">
              <div className="text-center">
                <p className="text-xl font-bold text-slate-900">{tot}</p>
                <p className="text-[8px] uppercase tracking-widest text-slate-400">total</p>
              </div>
              <div className="flex-1 space-y-1">
                {rows.map((r) => (
                  <div key={r.label} className="flex items-center justify-between text-[10px]">
                    <span className="flex items-center gap-1 text-slate-600"><span className="h-1.5 w-1.5 rounded-full" style={{ background: r.color }} />{r.label}</span>
                    <span className="font-bold" style={{ color: r.color }}>{r.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border p-3">
            <p className="mb-2 text-[11px] font-semibold text-slate-700">Grievance Summary</p>
            <div className="grid grid-cols-2 gap-2">
              {tiles.map((t) => (
                <div key={t.label} className={`rounded-lg py-2 text-center ${t.cls}`}>
                  <p className="text-base font-bold leading-none">{t.value}</p>
                  <p className="mt-0.5 text-[8px] uppercase tracking-widest opacity-70">{t.label}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right — whole-state map, candidate constituency focused */}
        <div className="lg:col-span-8">
          <div className="border-b px-4 py-2">
            <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-slate-400">{stateName}</p>
            <p className="text-[13px] font-semibold text-slate-800">Constituency Map</p>
          </div>
          <div className="h-[460px] w-full"><ConstituencyMap embedded /></div>
        </div>
      </div>
    </Card>
  );
};

const PartyDashboard = () => {
  const { tenant } = useTenant() || {};
  const { selectedCandidate, selectCandidate, selectedId } = useCandidate() || {};
  const [data, setData] = useState(null);
  const [categories, setCategories] = useState([]);
  const [alerts, setAlerts] = useState({ active: 0, acknowledged: 0, false_positive: 0, escalated: 0 });
  const [alertType, setAlertType] = useState('active');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeParty, setActiveParty] = useState('');
  const navigate = useNavigate();

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [dash, cat, al] = await Promise.all([
        api.get('/candidates/dashboard'),
        api.get('/grievances/category-analytics').catch(() => ({ data: {} })),
        api.get('/alerts/dashboard-stats').catch(() => api.get('/alerts/stats').catch(() => ({ data: {} }))),
      ]);
      setData(dash.data);
      const raw = cat.data?.categories || cat.data?.data || cat.data || [];
      const arr = Array.isArray(raw) ? raw : Object.entries(raw).map(([name, value]) => ({ name, value }));
      setCategories(arr.map((c) => ({ name: c.name || c.category || c.label || 'Other', value: Number(c.value ?? c.count ?? c.total ?? 0) })).filter((c) => c.value > 0));
      const a = al.data || {};
      setAlerts({
        active: a.active ?? a.total ?? a.totalActive ?? 0,
        acknowledged: a.acknowledged ?? 0,
        false_positive: a.false_positive ?? a.falsePositive ?? 0,
        escalated: a.escalated ?? 0,
      });
    } catch (e) { setError(e?.response?.data?.message || 'Failed to load dashboard'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const constituencyMap = useMemo(() => {
    const src = data?.sentiment_by_constituency || {}; const out = {};
    Object.keys(src).forEach((k) => { out[norm(k)] = src[k]; }); return out;
  }, [data]);

  const parties = useMemo(() => {
    const own = norm(tenant?.state_config?.party_name);
    const groups = {};
    (data?.candidates || []).forEach((c) => { const k = (c.party_name || 'Independent').trim(); (groups[k] = groups[k] || []).push(c); });
    return Object.entries(groups)
      .map(([party, members], i) => ({ party, members, ...partyMeta(party, i), isOwn: norm(party) === own }))
      .sort((a, b) => (b.isOwn - a.isOwn) || (b.members.length - a.members.length));
  }, [data, tenant]);

  useEffect(() => { if (parties.length && !parties.some((p) => p.party === activeParty)) setActiveParty(parties[0].party); }, [parties, activeParty]);

  const activeGroup = parties.find((p) => p.party === activeParty) || parties[0];
  const state = data?.state_totals || emptySent();
  const stateName = tenant?.state_config?.state || 'State';

  const sentimentRows = [
    { key: 'pos', label: '+Ve', value: state.positive, color: '#10b981', track: 'bg-emerald-100', bar: 'bg-emerald-500', to: 'positive' },
    { key: 'mix', label: 'Mixed', value: state.neutral, color: '#f59e0b', track: 'bg-amber-100', bar: 'bg-amber-400', to: 'neutral' },
    { key: 'neg', label: '-Ve', value: state.negative, color: '#ef4444', track: 'bg-rose-100', bar: 'bg-rose-500', to: 'negative' },
  ];
  const sentimentPie = sentimentRows.map((r) => ({ name: r.label, value: r.value, color: r.color }));
  const categoryPie = categories.slice(0, 6).map((c, i) => ({ ...c, color: PALETTE[i % PALETTE.length] }));
  const grievanceTotal = categories.reduce((a, c) => a + c.value, 0);
  const alertTiles = [
    { id: 'acknowledged', label: 'Acknowledged', value: alerts.acknowledged },
    { id: 'false_positive', label: 'False Positive', value: alerts.false_positive },
    { id: 'escalated', label: 'Escalated', value: alerts.escalated },
  ].filter((t) => t.id !== alertType);
  const bigAlert = alerts[alertType] ?? 0;

  if (loading) return <div className="p-6 text-sm text-slate-500">Loading dashboard…</div>;
  if (error) return <div className="p-6 text-sm text-rose-600">{error}</div>;

  return (
    <div className="space-y-5 p-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-900">Dashboard</h1>
        <button onClick={load} className="flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-orange-600"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>

      {/* ── MLAs & Party Leaders ── */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b px-5 py-3" style={{ background: `${activeGroup?.color}10` }}>
          <div className="flex items-center gap-2">
            <div className="rounded-lg p-1.5" style={{ background: `${activeGroup?.color}20` }}><Users className="h-4 w-4" style={{ color: activeGroup?.color }} /></div>
            <h3 className="text-sm font-semibold text-slate-800">MLAs &amp; Party Leaders</h3>
          </div>
          <span className="rounded-full border px-2 py-0.5 text-[10px] font-semibold" style={{ borderColor: `${activeGroup?.color}35`, background: `${activeGroup?.color}10`, color: activeGroup?.color }}>
            {activeGroup?.party} · {activeGroup?.members.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-2 border-b bg-slate-50/60 px-4 py-3">
          {parties.map((p) => {
            const on = p.party === activeParty;
            return (
              <button key={p.party} onClick={() => setActiveParty(p.party)} className="rounded-full border px-3 py-1 text-[11px] font-semibold transition"
                style={on ? { background: p.color, borderColor: p.color, color: '#fff' } : { borderColor: `${p.color}30`, color: '#64748b' }}>
                {p.party} · {p.members.length}{p.isOwn ? ' ★' : ''}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <p className="text-[11px] font-semibold text-slate-700">{activeGroup?.full}</p>
          <span className="text-[10px] font-medium text-slate-400">{activeGroup?.members.length} members</span>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {(activeGroup?.members || []).map((m) => {
              const s = candidateSentiment(m, constituencyMap, state);
              const isSel = m.id === selectedId; const color = activeGroup.color;
              return (
                <div key={m.id} onClick={() => selectCandidate(isSel ? '' : m.id)}
                  className="relative flex min-h-[210px] cursor-pointer flex-col gap-3 rounded-xl border bg-white p-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-md"
                  style={isSel ? { borderColor: color, boxShadow: `0 4px 20px ${color}25`, borderWidth: 2 } : undefined}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="h-14 w-14 overflow-hidden rounded-full ring-2 ring-offset-2" style={{ '--tw-ring-color': color }}>
                      {m.photo_url ? <img src={resolveMediaUrl(m.photo_url)} alt={m.name} className="h-full w-full object-cover object-top" />
                        : <div className="flex h-full w-full items-center justify-center text-base font-bold text-white" style={{ background: color }}>{(m.name || '?').charAt(0)}</div>}
                    </div>
                    <CompactSentimentBar summary={s} accent={color} />
                  </div>
                  <div>
                    <p className="line-clamp-2 min-h-[28px] text-[11px] font-bold leading-tight text-slate-800">{m.name}</p>
                    <p className="mt-0.5 line-clamp-1 text-[9px] text-slate-500">{POS_LABEL[m.position] || m.position}</p>
                  </div>
                  <span className="inline-flex w-fit items-center rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wide text-white" style={{ background: color }}>{POS_LABEL[m.position] || m.position}</span>
                  <div className="flex w-full items-center justify-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-semibold" style={{ borderColor: `${color}40`, color, background: `${color}10` }}>
                    <MapPin className="h-2.5 w-2.5 shrink-0" /><span className="truncate">{m.constituency?.selected_constituency || m.party_name}</span>
                  </div>
                  <div className="mt-auto w-full">
                    {m.constituency?.districts?.[0] && <p className="line-clamp-1 text-center text-[9px] text-slate-400">{m.constituency.districts[0]}</p>}
                  </div>
                  {isSel && <div className="w-full rounded-lg py-0.5 text-center text-[9px] font-semibold text-white" style={{ background: color }}>Selected ✓</div>}
                </div>
              );
            })}
            {!activeGroup?.members?.length && <p className="col-span-full py-6 text-center text-xs text-slate-400">No candidates yet — add them in Candidates.</p>}
          </div>
        </div>
      </Card>

      {/* ── Selected candidate → constituency hero; else state map. Sentiment donut always beside. ── */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {selectedCandidate ? (
          <CandidateHero
            className="lg:col-span-8"
            candidate={selectedCandidate}
            summary={candidateSentiment(selectedCandidate, constituencyMap, state)}
            stateName={stateName}
            color={partyMeta(selectedCandidate.party_name, 0).color}
            onView={() => navigate(mentionsLink({ candidate_id: selectedCandidate.id }))}
            onClear={() => selectCandidate('')}
          />
        ) : (
          <SectionCard className="lg:col-span-8" icon={BarChart3} iconTint="bg-slate-100 text-slate-500"
            title={`${stateName} Constituencies`}
            right={<span className="text-[10px] font-medium text-slate-400">Select a mapped MLA to view constituency</span>}>
            <div className="h-[480px] w-full"><ConstituencyMap embedded /></div>
          </SectionCard>
        )}

        <SectionCard className="lg:col-span-4" icon={Shield} iconTint="bg-violet-100 text-violet-600"
          title="Sentiment Analysis" right={<ViewLink to="/grievances" />}>
          <div className="flex flex-col items-center justify-center gap-5 p-4 sm:flex-row">
            <div className="relative h-[170px] w-[170px] shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={sentimentPie} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius="60%" outerRadius="90%" paddingAngle={3} strokeWidth={0}>
                    {sentimentPie.map((d, i) => <Cell key={i} fill={d.color} />)}
                  </Pie>
                  <RechartsTooltip formatter={(v, n) => [`${v} (${pct(v, state.total)}%)`, n]} contentStyle={{ fontSize: 11, borderRadius: 8, border: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <p className="text-3xl font-bold leading-none text-slate-900">{state.total}</p>
                <p className="mt-1 text-[9px] uppercase tracking-widest text-slate-400">Analyzed</p>
              </div>
            </div>
            <div className="w-full space-y-2 sm:w-[190px]">
              {sentimentRows.map((r) => (
                <Link key={r.key} to={mentionsLink({ sentiment: r.to })} className="block">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-2 text-[12px] font-medium text-slate-700"><span className="h-2 w-2 rounded-full" style={{ background: r.color }} />{r.label}</span>
                    <span className="flex items-baseline gap-1"><span className="text-sm font-bold" style={{ color: r.color }}>{r.value}</span><span className="text-[10px] text-slate-400">({pct(r.value, state.total)}%)</span></span>
                  </div>
                  <div className={`h-2 overflow-hidden rounded-full ${r.track}`}><div className={`h-full rounded-full ${r.bar}`} style={{ width: `${pct(r.value, state.total)}%` }} /></div>
                </Link>
              ))}
            </div>
          </div>
        </SectionCard>
      </div>

      {/* ── Row: Grievance Analytics (2) + Alerts (1) ── */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <SectionCard className="lg:col-span-2" icon={BarChart3} iconTint="bg-violet-100 text-violet-600"
          title="Grievance Analytics" extra={`(${grievanceTotal} total)`} right={<ViewLink to="/grievances" label="View" />}>
          <div className="flex items-center gap-3 p-4">
            <div className="relative h-[170px] w-1/2">
              {categoryPie.length ? (
                <>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={categoryPie} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius="52%" outerRadius="82%" paddingAngle={2} strokeWidth={0}>
                        {categoryPie.map((d, i) => <Cell key={i} fill={d.color} />)}
                      </Pie>
                      <RechartsTooltip formatter={(v, n) => [`${v} (${pct(v, grievanceTotal)}%)`, n]} contentStyle={{ fontSize: 11, borderRadius: 8, border: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <p className="text-2xl font-bold leading-none text-slate-900">{grievanceTotal}</p>
                    <p className="mt-1 text-[8px] uppercase tracking-widest text-slate-400">Grievances</p>
                  </div>
                </>
              ) : <div className="flex h-full items-center justify-center text-xs text-slate-400">No grievance data</div>}
            </div>
            <div className="w-1/2 space-y-1">
              {categoryPie.map((c) => (
                <Link key={c.name} to={mentionsLink({ analysis_category: c.name })} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-violet-50">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: c.color }} />
                  <span className="flex-1 truncate text-[11px] font-medium text-slate-700">{c.name}</span>
                  <span className="text-[10px] font-bold" style={{ color: c.color }}>{pct(c.value, grievanceTotal)}%</span>
                </Link>
              ))}
            </div>
          </div>
        </SectionCard>

        <Card className="flex flex-col overflow-hidden bg-gradient-to-br from-white to-rose-50">
          <div className="border-b bg-gradient-to-r from-rose-500/10 to-transparent p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-rose-500/10 p-1.5"><AlertTriangle className="h-4 w-4 text-rose-600" /></div>
                <Link to={alertsLink({ status: alertType })} className="text-xs font-semibold text-slate-800 hover:underline">Alerts</Link>
              </div>
              <div className="relative">
                <select value={alertType} onChange={(e) => setAlertType(e.target.value)} className="appearance-none bg-transparent pr-4 text-right text-[11px] font-medium text-slate-500 focus:outline-none">
                  <option value="active">Active Alerts</option>
                  <option value="acknowledged">Acknowledged Alerts</option>
                  <option value="false_positive">False Positive Alerts</option>
                  <option value="escalated">Escalated Alerts</option>
                </select>
                <ChevronDown className="pointer-events-none absolute right-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              </div>
            </div>
            <p className="bg-gradient-to-r from-rose-600 to-pink-600 bg-clip-text text-4xl font-bold leading-none text-transparent">{bigAlert}</p>
            <p className="mt-1 text-[10px] text-slate-400">Total {alertType.replace('_', ' ')}</p>
          </div>
          <div className="border-b p-2">
            <div className="flex items-center gap-2">
              <p className="text-[9px] uppercase tracking-wider text-slate-400">Platform</p>
              <span className="text-xs font-medium text-slate-700">All sources</span>
            </div>
          </div>
          <div className="flex flex-1 items-stretch gap-2 p-2">
            {alertTiles.map((t) => (
              <button key={t.id} onClick={() => setAlertType(t.id)} className="flex flex-1 flex-col items-center justify-center rounded border border-transparent py-2 text-center text-[10px] text-slate-500 transition hover:border-rose-100 hover:bg-rose-50">
                <span className="text-sm font-bold text-slate-800">{t.value}</span>
                <span className="opacity-80">{t.label}</span>
              </button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};

export default PartyDashboard;
