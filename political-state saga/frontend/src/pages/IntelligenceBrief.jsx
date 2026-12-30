/**
 * IntelligenceBrief — the one screen that answers "how are we doing?"
 * ──────────────────────────────────────────────────────────────────────────
 * This is the Karnataka brief (CMDashboard) ported to the state-party product.
 * The LAYOUT, the tile vocabulary, the colours and the band order are that
 * page's, deliberately and verbatim where they carry over:
 *
 *   A · five KPI tiles        total → took a side → supportive → opposing → alerts
 *   B · three spotlights      the principal, our party, stance by source
 *   C · issue tracker (8)     + balance of opinion / alerts (4)
 *   D · sentiment trend (8)   + who is talking (4)
 *   E · needs attention (8)   + top locations (4)
 *   F · recent mentions (8)   + media stance (4)
 *
 * DENSITY. Every band is either full-width because it is a table, or paired
 * 8/4 so horizontal space carries content instead of air. Three tile
 * components only: <Kpi>, <Spotlight>, <Card>.
 *
 * ICONOGRAPHY. Each of the 15 campaign topics carries its own icon, so a row
 * is recognised before it is read. The taxonomy here is the SAME 15 values as
 * the clone's (services/llmService.js CAMPAIGN_TOPICS), so the map ports
 * across unchanged. Direction is an arrow and severity is a symbol — colour
 * never carries meaning alone.
 *
 * Colour — Supportive #15803d · Neutral #64748b · Opposing #ef4444.
 *
 * ═══ WHAT THIS PRODUCT ADDS OVER THE CLONE ══════════════════════════════════
 * The clone briefs a sitting Chief Minister. This one briefs whoever the tenant
 * configured — the party leader when the client is out of power.
 *
 * ═══ THE ONE RULE ═══════════════════════════════════════════════════════════
 * Labels arrive RESOLVED from the backend. This file maps a label word to a
 * colour and never re-derives a stance from a tone, a score or a sign.
 *
 * ═══ LINKS ══════════════════════════════════════════════════════════════════
 * Every figure is a claim, so it links to the rows it was counted from, and the two must be the same
 * number. The period, the leader, the account and "public posts only" travel with the link as
 * brief · leader · account · voice, and the list asks the brief which rows it counted
 * (backend services/brief/briefEvidence.js). The addresses are built in lib/evidenceLinks.js.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, AreaChart, Area, ReferenceLine,
} from 'recharts';
import {
  Megaphone, Smile, Frown, Newspaper, Download, RefreshCw,
  ChevronRight, ChevronDown, AlertTriangle, TrendingUp, TrendingDown, Minus,
  MessageSquare, Users, Sparkles, Info, Activity, PieChart as PieIcon,
  Siren, MapPin, Building2, Vote, GraduationCap, Gavel, HeartPulse, Wheat,
  Zap, Droplets, Route, Briefcase, Home, Shield, Wallet, Leaf, Trash2,
  CircleDot, Layers, ExternalLink,
} from 'lucide-react';
import { fetchBrief } from '../lib/briefReport';
import { alertsLink, mentionsLink, newsLink } from '../lib/evidenceLinks';
import BriefExportDialog from '../components/brief/BriefExportDialog';

/* ── palette ───────────────────────────────────────────────────────────── */
const POS = '#15803d';
const NEU = '#64748b';
const NEG = '#ef4444';
const VOICE_COLORS = ['#2563eb', '#e07a0f', '#0d9488', '#c026d3'];
const SEV = {
  critical: '#dc2626', serious: '#ea580c', warning: '#ca8a04',
  info: '#2563eb', good: '#15803d', caveat: '#64748b',
};
const INK = { mute: '#94a3b8' };
const RISK = { critical: '#dc2626', high: '#ea580c', medium: '#ca8a04', low: '#059669' };

/* ── issue iconography — one per topic in CAMPAIGN_TOPICS ──────────────── */
const TOPIC_ICONS = {
  'Governance & Administration': Building2,
  'Elections & Politics': Vote,
  Education: GraduationCap,
  Corruption: Gavel,
  'Health Services': HeartPulse,
  'Agriculture & Farmers': Wheat,
  Electricity: Zap,
  'Water Supply': Droplets,
  'Roads & Transport': Route,
  'Employment & Jobs': Briefcase,
  'Housing & Land': Home,
  'Law & Order': Shield,
  'Pensions & Welfare': Wallet,
  Environment: Leaf,
  'Sanitation & Waste': Trash2,
};
const topicIcon = (t) => TOPIC_ICONS[t] || CircleDot;

/* ── evidence links ────────────────────────────────────────────────────── */

const SIDED = 'supportive,opposing';

/** The addresses behind the figures of one view of the page. `scope` is its brief, leader and account. */
export const linksFor = (scope = {}) => ({
  /** Public posts, which is what the figures count. */
  mentions: (filters = {}) => mentionsLink({ ...scope, ...(scope.brief ? { voice: 'public' } : {}), ...filters }),
  /** Every post of the period, our own accounts and the press included. */
  everyone: (filters = {}) => mentionsLink({ ...scope, ...filters }),
  /** All posts of one account, whatever the period. */
  account: (m) => mentionsLink({ posted_by: m.handle, author: accountLabel(m) }),
  articles: (filters = {}) => newsLink({ ...scope, ...filters }),
  alerts: (filters = {}) => alertsLink({ ...scope, ...filters }),
  district: (name, filters = {}) => mentionsLink({ ...scope, ...(scope.brief ? { voice: 'public' } : {}), district: name, ...filters }),
});

/** A finding carries where its evidence lives; this turns that into an href. */
export const recLink = (link, links = linksFor()) => {
  if (!link || !link.page) return null;
  const { page, topic, stance, district, url, leader } = link;
  if (page === 'external') return url || null;
  if (page === 'district' && district) return links.district(district, { stance: 'opposing' });
  if (page === 'articles') return links.articles();
  if (page === 'alerts') return links.alerts();
  if (page === 'mentions') return links.mentions({ topic, stance, about: leader });
  return null;
};

/* ── helpers ───────────────────────────────────────────────────────────── */
const n = (v) => (v ?? 0).toLocaleString('en-IN');
const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
const fmtDay = (v) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v ?? '')
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const verdict = (net, confident) => {
  if (net === null || net === undefined) return 'No reading';
  if (!confident) return 'Low volume';
  if (net >= 40) return 'Mostly supportive';
  if (net >= 15) return 'Leaning supportive';
  if (net > -15) return 'Balanced';
  if (net > -40) return 'Leaning opposing';
  return 'Mostly opposing';
};
const verdictTone = (net, confident) => {
  if (net === null || net === undefined || !confident) return 'muted';
  if (net >= 15) return 'positive';
  if (net > -15) return 'neutral';
  return 'negative';
};
const netColor = (v) => (v === null || v === undefined ? INK.mute
  : v >= 15 ? POS : v > -15 ? NEU : NEG);
const signed = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v}`);

/* ══ NORMALISER ═════════════════════════════════════════════════════════════
 * The backend payload and the clone's are the same measurements under
 * different names (took_side/decisive, findings/decisions, timeline/trend,
 * principal_sentiment/principal). Rather than rename 600 lines of tested
 * backend and three report builders, the view model is mapped here, once.
 * Everything below this function speaks the clone's vocabulary.
 * ═════════════════════════════════════════════════════════════════════════ */
const stream = (s) => ({
  total: s?.total || 0,
  decisive: s?.took_side || 0,
  supportive: s?.supportive || 0,
  opposing: s?.opposing || 0,
  net: s?.net ?? null,
});

export const toView = (d) => {
  if (!d) return null;
  const bs = d.by_source || {};
  // With a leader chosen the first card is theirs; otherwise it is the main leader's.
  const chosen = d.leader_profile;
  const ps = chosen ? { name: chosen.name, role: chosen.role, ...(chosen.sentiment || {}) } : (d.principal_sentiment || {});
  const pa = d.party || {};
  const vc = d.voice?.counts || {};
  const byTopic = new Map((d.issues || []).map((i) => [i.topic, i]));
  const tl = d.topic_timeline || {};
  const issueMin = d.issue_min ?? 3;

  return {
    window: d.window || {},
    scope: d.scope || {},
    // Whether the brief narrowed to the principal, and by how much. Printed verbatim:
    // a reader seeing 20 where the tenant holds 128 must be told that is a filter.
    scoped: (d.scope || {}).kind === 'principal',
    state: d.principal?.state || null,
    min_confident: d.min_confident,

    principal: {
      name: (chosen ? chosen.name : d.principal?.name || ps.name) || '—',
      role: (chosen ? chosen.role : d.principal?.title || ps.role) || '',
      mentions: ps.total || 0,
      pro: ps.supportive || 0,
      anti: ps.opposing || 0,
      net: ps.net ?? null,
      confident: !!ps.confident,
    },
    party: {
      name: pa.name || '—',
      mentions: pa.total || 0,
      pro: pa.supportive || 0,
      anti: pa.opposing || 0,
      net: pa.net ?? null,
      confident: !!pa.confident,
    },

    by_source: {
      mentions: stream(bs.public),
      articles: stream(bs.press),
      alerts: { ...stream(bs.alerts), risk: d.alerts_panel?.by_risk || {} },
    },
    // The clone's `combined.total` is the figure that TOOK A SIDE, not the
    // volume — the volume is the sum of the three streams, on the first tile.
    combined: {
      total: d.combined?.took_side || 0,
      supportive: d.combined?.supportive || 0,
      opposing: d.combined?.opposing || 0,
    },

    voice: {
      organic: vc.organic || 0,
      owned: vc.ours || 0,
      news: vc.news || 0,
      opposition: vc.opposition || 0,
      usable: d.voice?.registry?.usable !== false,
      handles: d.voice?.registry?.handles ?? 0,
    },

    // Daily series for the main trend chart.
    trend: (d.timeline || []).map((t) => ({
      d: t.day, positive: t.supportive || 0, negative: t.opposing || 0,
    })),

    issue_tracking: (d.issue_tracking || []).map((t) => {
      const iss = byTopic.get(t.topic) || {};
      return {
        ...t,
        net: iss.net ?? null,
        // The tracking threshold is the backend's own, scaled to the dataset.
        confident: (iss.took_side || 0) >= issueMin,
        series: (tl[t.topic] || []).map((p) => ({
          start: p.day, end: p.day,
          pro: p.supportive || 0, anti: p.opposing || 0,
          neutral: p.neutral || 0, net: p.net ?? null,
        })),
      };
    }),
    issue_min: issueMin,

    districts: (d.districts || []).map((x) => ({
      ...x, social_anti: x.social_adverse || 0,
    })),

    // A note about our own roster setup is not a finding for the reader of this page.
    decisions: (d.findings || []).filter((f) => f.key !== 'voice_registry_empty'),

    outlets: (d.narrative?.outlets || []).map((o) => ({
      outlet: o.outlet,
      positive: o.supportive || 0,
      negative: o.opposing || 0,
      neutral: o.neutral || 0,
      net: o.net ?? null,
    })),

    recent: (d.recent_mentions || []).map((m, i) => ({
      ref: m.url || `${m.handle || 'row'}-${i}`,
      url: m.url, text: m.text, handle: m.handle, name: m.display_name, platform: m.platform,
      topic: m.topic, district: m.district, date: m.posted_at,
      // Labels arrive resolved — mapped to a word, never re-derived.
      stance: m.label === 'supportive' ? 'pro'
        : m.label === 'opposing' ? 'anti'
          : m.label === 'neutral' ? 'neutral' : 'unrelated',
    })),

    available_leaders: d.available_leaders || [],
    available_handles: d.available_handles || [],
  };
};

/* ── primitives ────────────────────────────────────────────────────────── */

export const Card = ({ Icon, title, action, children, className = '' }) => (
  <section className={`bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] flex flex-col h-full ${className}`}>
    {(title || action) && (
      <header className="flex items-center justify-between gap-3 px-4 h-[48px] shrink-0 border-b border-slate-100">
        <h3 className="text-[13.5px] font-semibold text-slate-900 flex items-center gap-2 truncate">
          {Icon && <Icon className="h-4 w-4 text-slate-400 shrink-0" />}
          {title}
        </h3>
        {action}
      </header>
    )}
    <div className="p-4 flex-1 min-h-0">{children}</div>
  </section>
);

const ViewAll = ({ to }) => (
  <Link to={to} className="text-[12px] font-medium text-indigo-600 hover:text-indigo-700 flex items-center gap-0.5 shrink-0">
    View All <ChevronRight className="h-3.5 w-3.5" />
  </Link>
);

const Pill = ({ tone, children }) => {
  const map = {
    positive: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    neutral: 'bg-amber-50 text-amber-800 ring-amber-200',
    negative: 'bg-rose-50 text-rose-700 ring-rose-200',
    muted: 'bg-slate-100 text-slate-600 ring-slate-200',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ring-1 whitespace-nowrap shrink-0 ${map[tone] || map.muted}`}>
      {children}
    </span>
  );
};
const STANCE_TONE = { pro: 'positive', neutral: 'neutral', anti: 'negative', unrelated: 'muted' };
const STANCE_WORD = { pro: 'Supportive', neutral: 'Neutral', anti: 'Opposing', unrelated: 'Unrelated' };
/** What Grievances.js expects on ?stance= — mapped explicitly, never passed through. */
const STANCE_PARAM = { pro: 'supportive', neutral: 'neutral', anti: 'opposing' };

/**
 * Headline counter. A missing icon must not take the page down: `<Icon />` with
 * an undefined Icon throws "Element type is invalid" and React unmounts the
 * whole tree, so the dashboard goes blank over a decorative 16px glyph.
 */
export const Kpi = ({ label, value, share, footer, color, bg, Icon, to }) => {
  const Glyph = typeof Icon === 'function' || (Icon && typeof Icon === 'object') ? Icon : 'span';
  const Wrap = to ? Link : 'div';
  return (
    <Wrap {...(to ? { to } : {})}
      className={`bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] p-4 flex flex-col h-full ${
        to ? 'hover:border-indigo-300 hover:shadow-[0_4px_12px_rgba(16,24,40,0.08)] transition-all' : ''}`}>
      <div className="flex items-center gap-2.5">
        <span className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: bg }}>
          <Glyph className="h-4 w-4" style={{ color }} />
        </span>
        <span className="text-[12.5px] font-medium text-slate-600 truncate">{label}</span>
      </div>
      <div className="flex items-baseline gap-2 mt-3">
        <span className="text-[28px] font-bold tracking-[-0.02em] text-slate-900 tabular-nums leading-none">{value}</span>
        {share !== undefined && share !== null && (
          <span className="text-[12.5px] font-medium tabular-nums" style={{ color }}>{share}%</span>
        )}
      </div>
      <div className="mt-auto pt-3 text-[11px] leading-snug text-slate-500">{footer}</div>
    </Wrap>
  );
};

/**
 * Supportive against opposing. Neutral is not drawn: the brief reports who took
 * a side, and a segment for "no opinion" only shrinks the two that matter.
 */
export const StanceBar = ({ pro, anti, compact = false, h = 8 }) => {
  const total = (pro || 0) + (anti || 0);
  if (!total) return <div className="text-[11.5px] text-slate-400">Nobody has taken a side</div>;
  return (
    <div>
      <div className="flex rounded-full overflow-hidden bg-slate-100" style={{ gap: 2, height: h }}>
        {pro > 0 && <div style={{ width: `${pct(pro, total)}%`, background: POS }} />}
        {anti > 0 && <div style={{ width: `${pct(anti, total)}%`, background: NEG }} />}
      </div>
      {!compact && (
        <div className="mt-1.5 flex gap-3 text-[11px] text-slate-500">
          <span><span className="font-semibold tabular-nums" style={{ color: POS }}>{n(pro)}</span> supportive</span>
          <span><span className="font-semibold tabular-nums" style={{ color: NEG }}>{n(anti)}</span> opposing</span>
        </div>
      )}
    </div>
  );
};

export const StancePie = ({ pro, anti, size = 124 }) => {
  const total = (pro || 0) + (anti || 0);
  const data = [
    { name: 'Supportive', value: pro || 0, c: POS },
    { name: 'Opposing', value: anti || 0, c: NEG },
  ].filter((d) => d.value > 0);
  if (!total) {
    return (
      <div className="flex items-center justify-center text-[11.5px] text-slate-400"
        style={{ width: size, height: size }}>No side taken</div>
    );
  }
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%"
            innerRadius={size * 0.33} outerRadius={size * 0.5} paddingAngle={2}
            stroke="#fff" strokeWidth={2}>
            {data.map((d) => <Cell key={d.name} fill={d.c} />)}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
        <span className="text-[21px] font-bold tabular-nums leading-none"
          style={{ color: pro >= anti ? POS : NEG }}>{pct(pro, total)}%</span>
        <span className="text-[9.5px] text-slate-400 mt-0.5">supportive</span>
      </div>
    </div>
  );
};

const SourceRow = ({ Icon, label, stream: s, to }) => {
  const Wrap = to ? Link : 'div';
  return (
    <Wrap {...(to ? { to } : {})}
      className={`block py-2 border-b border-slate-100 last:border-0 ${
        to ? 'hover:bg-slate-50/70 -mx-2 px-2 rounded transition-colors' : ''}`}>
      <div className="flex items-center justify-between gap-3 mb-1">
        <span className="flex items-center gap-2 text-[12px] font-medium text-slate-700">
          <Icon className="h-3.5 w-3.5 text-slate-400 shrink-0" />{label}
        </span>
        <span className="text-[12px] font-semibold text-slate-900 tabular-nums">{n(s?.decisive)}</span>
      </div>
      <div className="flex items-center gap-2.5">
        <div className="flex-1 min-w-0">
          <StanceBar pro={s?.supportive || 0} anti={s?.opposing || 0} compact h={6} />
        </div>
        <span className="text-[11px] whitespace-nowrap shrink-0">
          <span className="font-semibold tabular-nums" style={{ color: POS }}>{n(s?.supportive)}</span>
          <span className="text-slate-400"> supportive</span>
          <span className="text-slate-300 mx-1.5">·</span>
          <span className="font-semibold tabular-nums" style={{ color: NEG }}>{n(s?.opposing)}</span>
          <span className="text-slate-400"> opposing</span>
        </span>
      </div>
    </Wrap>
  );
};

export const Spotlight = ({ Icon, accent, eyebrow, title, pill, pillTone, figure, unit, children, footer }) => {
  // Same guard as <Kpi>: a dropped or renamed icon import resolves to undefined, and
  // `<undefined />` throws "Element type is invalid", which unmounts the whole page
  // over a decorative 18px glyph. Falling back to a span keeps every figure on screen.
  const Glyph = typeof Icon === 'function' || (Icon && typeof Icon === 'object') ? Icon : 'span';
  return (
  <div className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden flex flex-col h-full">
    <div className="h-1 w-full shrink-0" style={{ background: accent }} />
    <div className="p-4 flex flex-col flex-1">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: `${accent}14` }}>
            <Glyph className="h-[18px] w-[18px]" style={{ color: accent }} />
          </span>
          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400 truncate">{eyebrow}</div>
            <div className="text-[14px] font-semibold text-slate-900 truncate" title={title}>{title}</div>
          </div>
        </div>
        {pill && <Pill tone={pillTone}>{pill}</Pill>}
      </div>
      <div className="flex items-baseline gap-2 mt-4">
        <span className="text-[28px] font-bold text-slate-900 tabular-nums leading-none">{figure}</span>
        <span className="text-[11.5px] text-slate-500 truncate">{unit}</span>
      </div>
      <div className="mt-4 flex-1 flex flex-col justify-center">{children}</div>
      {footer && (
        <div className="mt-2.5 pt-2 border-t border-slate-100 text-[11.5px] text-slate-500 truncate flex items-center gap-1.5">
          {footer}
        </div>
      )}
    </div>
  </div>
  );
};

/** The supportive/opposing legend used inside both stance spotlights. */
const StanceLegend = ({ pro, anti }) => (
  <ul className="space-y-1.5 text-[12px] min-w-0 flex-1">
    {[['Supportive', pro, POS], ['Opposing', anti, NEG]].map(([label, value, col]) => (
      <li key={label} className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: col }} />
        <span className="text-slate-500">{label}</span>
        <span className="font-semibold text-slate-900 tabular-nums ml-auto">{n(value)}</span>
      </li>
    ))}
  </ul>
);

const DIRECTION = {
  improving: { Icon: TrendingUp, color: POS },
  worsening: { Icon: TrendingDown, color: NEG },
  stable: { Icon: Minus, color: INK.mute },
  unknown: { Icon: Minus, color: '#cbd5e1' },
};

/** Where zero sits in the chart, so the fill is green above and red below. */
const zeroOffset = (points) => {
  const vals = points.map((p) => p.net).filter((v) => v !== null && v !== undefined);
  if (!vals.length) return 0.5;
  const max = Math.max(...vals, 0);
  const min = Math.min(...vals, 0);
  if (max <= 0) return 0;
  if (min >= 0) return 1;
  return max / (max - min);
};

const TrendTooltip = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-white rounded-lg border border-slate-200 shadow-lg px-3 py-2">
      <div className="text-[11px] text-slate-500 mb-1">{d.label}</div>
      <div className="text-[15px] font-bold tabular-nums leading-none"
        style={{ color: d.net > 0 ? POS : d.net < 0 ? NEG : INK.mute }}>
        {signed(d.net)}
      </div>
      <div className="mt-1.5 flex gap-2.5 text-[11px] text-slate-500">
        <span><span className="font-semibold" style={{ color: POS }}>{d.pro}</span> supportive</span>
        <span><span className="font-semibold" style={{ color: NEG }}>{d.anti}</span> opposing</span>
      </div>
    </div>
  );
};

/** Expanded panel: one diverging area chart. Shape answers the question. */
export const IssueTrend = ({ track = {} }) => {
  const points = (track.series || [])
    .filter((s) => s.net !== null && s.net !== undefined)
    .map((s) => ({
      label: `${fmtDay(s.start)} – ${fmtDay(s.end)}`,
      short: fmtDay(s.start),
      net: s.net, pro: s.pro, anti: s.anti,
    }));

  const has = (v) => v !== null && v !== undefined;
  const arrow = (a, b) => (
    <span className="tabular-nums">
      <span className="text-slate-400">{n(a)}</span>
      <span className="text-slate-300 mx-1">&rarr;</span>
      <span className="font-semibold text-slate-900">{n(b)}</span>
    </span>
  );

  const figures = (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pb-3 text-[11.5px] text-slate-500">
      <span>Stance {has(track.early_net) && has(track.late_net)
        ? arrow(track.early_net, track.late_net)
        : <span className="text-slate-300">not enough</span>}</span>
      {has(track.movement) && (
        <span>Change{' '}
          <span className="font-semibold tabular-nums" style={{ color: netColor(track.movement) }}>
            {signed(track.movement)}
          </span>
        </span>
      )}
      <span>Our posts {arrow(track.our_posts_early, track.our_posts_late)}</span>
      <span>Opposition {arrow(track.opposition_posts_early, track.opposition_posts_late)}</span>
    </div>
  );

  if (points.length < 2) {
    return (
      <div>
        {figures}
        <div className="h-[120px] flex flex-col items-center justify-center text-center gap-1.5">
          <Info className="h-4 w-4 text-slate-300" />
          <span className="text-[12px] text-slate-400">Not enough history yet to draw this issue.</span>
        </div>
      </div>
    );
  }
  const off = zeroOffset(points);
  const gid = `sp-${String(track.topic || '').replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <div>
      {figures}
      <div style={{ height: 150 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ top: 6, right: 6, left: -26, bottom: 0 }}>
            <defs>
              <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                <stop offset={off} stopColor={POS} stopOpacity={0.28} />
                <stop offset={off} stopColor={NEG} stopOpacity={0.28} />
              </linearGradient>
              <linearGradient id={`${gid}-l`} x1="0" y1="0" x2="0" y2="1">
                <stop offset={off} stopColor={POS} stopOpacity={1} />
                <stop offset={off} stopColor={NEG} stopOpacity={1} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#eef2f7" vertical={false} />
            <XAxis dataKey="short" tick={{ fill: INK.mute, fontSize: 10 }}
              axisLine={{ stroke: '#e2e8f0' }} tickLine={false} minTickGap={18} />
            <YAxis domain={[-100, 100]} ticks={[-100, 0, 100]}
              tick={{ fill: INK.mute, fontSize: 10 }} axisLine={false} tickLine={false} width={34} />
            <ReferenceLine y={0} stroke="#94a3b8" strokeWidth={1} />
            <Tooltip content={<TrendTooltip />} />
            <Area type="monotone" dataKey="net" stroke={`url(#${gid}-l)`} strokeWidth={2.5}
              fill={`url(#${gid})`} dot={{ r: 2, strokeWidth: 0, fill: '#64748b' }} activeDot={{ r: 5 }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export const IssueRow = ({ track = {}, open, onToggle, evidenceHref }) => {
  const dir = DIRECTION[track.direction] || DIRECTION.unknown;
  const Icon = topicIcon(track.topic);
  const series = track.series || [];
  const pro = series.reduce((a, s) => a + (s.pro || 0), 0);
  const anti = series.reduce((a, s) => a + (s.anti || 0), 0);
  return (
    <div className="border-b border-slate-100 last:border-0">
      <button onClick={onToggle} type="button"
        className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${open ? 'bg-slate-50' : 'hover:bg-slate-50/70'}`}>
        <span className="h-7 w-7 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
          <Icon className="h-[15px] w-[15px] text-slate-500" />
        </span>
        <div className="w-[130px] sm:w-[220px] shrink-0 min-w-0">
          <div className="text-[12.5px] font-medium text-slate-800 truncate leading-tight" title={track.topic}>{track.topic}</div>
          <div className="text-[10.5px] text-slate-400 tabular-nums">{n(track.total)} mentions</div>
        </div>
        <div className="flex-1 min-w-0">
          <StanceBar pro={pro} anti={anti} compact h={7} />
        </div>
        <span className="w-[46px] shrink-0 text-right text-[12.5px] font-semibold tabular-nums"
          style={{ color: netColor(track.confident ? track.net : null) }}>
          {signed(track.net)}
        </span>
        <dir.Icon className="h-4 w-4 shrink-0" style={{ color: dir.color }} />
        {evidenceHref && (
          <Link to={evidenceHref} onClick={(e) => e.stopPropagation()}
            title={`Open the ${track.total} mentions behind this`}
            className="shrink-0 text-slate-300 hover:text-indigo-600">
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        )}
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-4 pb-4 pt-1 bg-slate-50/60 border-t border-slate-100">
          <IssueTrend track={track} />
        </div>
      )}
    </div>
  );
};

export const Donut = ({ data = [], total, totalLabel, size = 140 }) => {
  const rows = (data || []).filter((d) => d && typeof d.value === 'number');
  const sum = total ?? rows.reduce((s, d) => s + d.value, 0);
  // Nothing to divide. An empty ring reads as "measured, and it came to zero";
  // this says the measurement is missing, which is a different claim.
  if (!rows.length || !sum) {
    return (
      <div className="flex items-center justify-center text-[11.5px] text-slate-400"
        style={{ height: size }}>
        Nothing to show for this window
      </div>
    );
  }
  return (
    <div className="flex items-center gap-4">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%"
              innerRadius={size * 0.34} outerRadius={size * 0.48} paddingAngle={2}
              stroke="#fff" strokeWidth={2}>
              {rows.map((d) => <Cell key={d.name} fill={d.color} />)}
            </Pie>
            <Tooltip formatter={(v, nm) => [`${n(v)} (${pct(v, sum)}%)`, nm]}
              contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #e2e8f0' }} />
          </PieChart>
        </ResponsiveContainer>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <div className="text-[19px] font-bold text-slate-900 tabular-nums leading-none">{n(sum)}</div>
          <div className="text-[9.5px] text-slate-500 mt-1 text-center px-4 leading-tight">{totalLabel}</div>
        </div>
      </div>
      <ul className="flex-1 min-w-0 space-y-2">
        {rows.map((d) => (
          <li key={d.name} className="flex items-center gap-2 text-[12px]">
            <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: d.color }} />
            <span className="text-slate-600 truncate flex-1">{d.name}</span>
            <span className="font-semibold text-slate-900 tabular-nums">{n(d.value)}</span>
            <span className="text-slate-400 tabular-nums w-[32px] text-right">{pct(d.value, sum)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const MainTrendTip = ({ active, payload, label }) => {
  if (!active || !payload || !payload.length) return null;
  return (
    <div className="bg-white rounded-lg border border-slate-200 shadow-lg px-3 py-2">
      <div className="text-[11.5px] font-semibold text-slate-900 mb-1.5">{fmtDay(label)}</div>
      {payload.map((pl) => (
        <div key={pl.dataKey} className="flex items-center gap-2 text-[11.5px]">
          <span className="h-2 w-2 rounded-full" style={{ background: pl.color }} />
          <span className="text-slate-500">{pl.name}</span>
          <span className="ml-auto font-semibold text-slate-900 tabular-nums">{n(pl.value)}</span>
        </div>
      ))}
    </div>
  );
};

/** "Deputy Chief Minister (since …); founder-president; …" → "Deputy Chief Minister". */
const shortRole = (role) => String(role || '').split(/[(;,|]/)[0].trim();

/**
 * How an account is shown. Only X and Instagram have @names; Facebook gives the page's title and
 * YouTube a channel code that means nothing to a reader.
 */
const accountLabel = ({ handle, name, platform }) => {
  const h = String(handle || '').trim();
  if (['x', 'twitter', 'instagram'].includes(String(platform || '').toLowerCase()) && !/\s/.test(h)) return `@${h.replace(/^@/, '')}`;
  return String(name || '').trim() || (/^uc[\w-]{22}$/i.test(h) ? 'YouTube channel' : h);
};

/** Place names arrive in capitals from the map. */
const placeName = (v) => String(v || '').toLowerCase().replace(/(^|[\s(.-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** "1 alert", "2 alerts". */
const count = (v, one) => `${n(v)}\u00a0${one}${v === 1 ? '' : 's'}`;
const split = (src, key) => ['mentions', 'articles', 'alerts']
  .map((k) => count(src[k][key] || 0, k.slice(0, -1))).join(' · ');

const FIELD = 'h-9 rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-700 '
  + 'focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400';

/* ── page ──────────────────────────────────────────────────────────────── */
const WINDOWS = [7, 14, 30, 60, 90];

export default function IntelligenceBrief() {
  const [days, setDays] = useState(30);
  const [raw, setRaw] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(true);
  const [openIssue, setOpenIssue] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [handle, setHandle] = useState('');
  const [leader, setLeader] = useState('');
  /**
   * The pickers' own lists, kept from the UNFILTERED response. `available_*`
   * is scoped like everything else, so the moment a leader is picked the list
   * would collapse to that one name with no way back.
   */
  const [options, setOptions] = useState({ leaders: [], handles: [] });

  const load = useCallback(() => {
    setBusy(true); setErr(null); setOpenIssue(null);
    fetchBrief({ days, ...(handle ? { handle } : {}), ...(leader ? { leader } : {}) })
      .then((r) => {
        setRaw(r);
        if (!leader && !handle) {
          setOptions({ leaders: r?.available_leaders || [], handles: r?.available_handles || [] });
        }
      })
      .catch((e) => setErr(e?.response?.data?.message || e.message))
      .finally(() => setBusy(false));
  }, [days, handle, leader]);
  useEffect(load, [load]);

  const d = useMemo(() => toView(raw), [raw]);

  const totalItems = (d?.by_source.mentions.total || 0)
    + (d?.by_source.articles.total || 0)
    + (d?.by_source.alerts.total || 0);

  const sentimentData = useMemo(() => ([
    { name: 'Supportive', value: d?.by_source.mentions.supportive || 0, color: POS },
    { name: 'Opposing', value: d?.by_source.mentions.opposing || 0, color: NEG },
  ]), [d]);
  const mentionsDecisive = (d?.by_source.mentions.supportive || 0) + (d?.by_source.mentions.opposing || 0);

  const voiceData = useMemo(() => ([
    { name: 'Public', value: d?.voice.organic || 0, color: VOICE_COLORS[0] },
    { name: 'Our accounts', value: d?.voice.owned || 0, color: VOICE_COLORS[1] },
    { name: 'Press', value: d?.voice.news || 0, color: VOICE_COLORS[2] },
    { name: 'Opposition', value: d?.voice.opposition || 0, color: VOICE_COLORS[3] },
  ]), [d]);

  const tracking = useMemo(
    () => (d?.issue_tracking || []).filter((t) => t.total >= (d?.issue_min ?? 3)).slice(0, 8),
    [d],
  );

  const topLocations = useMemo(() => {
    const list = (d?.districts || []).filter((x) => x.social > 0);
    return [...list].sort((a, b) => b.social - a.social).slice(0, 6)
      .map((x) => ({
        ...x,
        mentions: x.social,
        pressure: x.social_scored ? Math.round((x.social_anti / x.social_scored) * 100) : 0,
      }));
  }, [d]);
  const maxLocation = topLocations[0]?.mentions || 1;

  // From the answer on screen, not from the controls: while a new choice loads, the old figures still show.
  const links = useMemo(() => linksFor({
    brief: d?.window?.days, leader: raw?.leader || undefined, account: raw?.handle || undefined,
  }), [d, raw]);

  const loadingWhat = [
    leader ? `for ${leader}` : 'across the roster',
    handle ? `from @${handle}` : null,
    `over the last ${days} days`,
  ].filter(Boolean).join(' ');

  if (busy && !d) {
    return (
      <div className="h-full min-h-[320px] flex items-center justify-center">
        <div className="text-center">
          <RefreshCw className="h-6 w-6 text-indigo-500 animate-spin mx-auto mb-3" />
          <div className="text-[13px] font-medium text-slate-700">Building the brief</div>
          <div className="text-[12px] text-slate-500 mt-1">{loadingWhat}</div>
          <div className="text-[11.5px] text-slate-400 mt-2">
            Reading mentions, articles and alerts, then scoring them by issue.
          </div>
        </div>
      </div>
    );
  }
  if (err) {
    return (
      <div className="h-full min-h-[320px] flex items-center justify-center p-6">
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center max-w-md">
          <AlertTriangle className="h-8 w-8 text-rose-500 mx-auto mb-3" />
          <div className="text-[15px] font-semibold text-slate-900 mb-1">Could not load the brief</div>
          <div className="text-[12.5px] text-slate-500 mb-4">{err}</div>
          <button type="button" onClick={load}
            className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-[13px] font-medium hover:bg-indigo-700">
            Try again
          </button>
        </div>
      </div>
    );
  }

  const src = d.by_source;
  const comb = d.combined;
  const p = d.principal;
  const party = d.party;

  return (
    <>
      <div className="space-y-4 max-w-[1800px] mx-auto">

        {/* ── header ────────────────────────────────────────────────────── */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          <div className="flex items-start justify-between gap-4 px-4 pt-4 pb-3.5 lg:px-5">
            <div className="min-w-0">
              <h1 className="text-[21px] font-bold text-slate-900 tracking-[-0.02em] leading-tight">Intelligence Brief</h1>
              <p className="text-[12.5px] text-slate-500 mt-1">
                {d.scoped ? (
                  <>
                    Posts, articles and alerts about{' '}
                    <span className="font-semibold text-slate-700" title={p.role || undefined}>{d.scope.leader}</span>
                    {d.scope.seat ? <>, or from{' '}
                      <span className="font-semibold text-slate-700">{d.scope.seat}</span></> : null}
                    {d.scope.district && d.scope.district !== d.scope.seat
                      ? <> and {d.scope.district} district</> : null}
                  </>
                ) : d.scope.kind === 'leader' ? (
                  <>Posts, articles and alerts about <span className="font-semibold text-slate-700">{p.name}</span></>
                ) : d.scope.kind === 'account' ? (
                  <>
                    Posts and alerts from{' '}
                    <span className="font-semibold text-slate-700">
                      {accountLabel(options.handles.find((h) => h.handle === d.scope.handle) || { handle: d.scope.handle })}
                    </span>
                  </>
                ) : (
                  <>
                    Every post, article and alert{d.state ? <> in {placeName(d.state)}</> : null}
                    {d.scope?.reason === 'no_principal_in_roster'
                      ? '. No leader is marked as the main one in the roster.' : ''}
                  </>
                )}
              </p>
            </div>
            <button type="button" onClick={() => setExportOpen(true)}
              className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-indigo-600 text-white text-[12.5px] font-semibold hover:bg-indigo-700 shrink-0">
              <Download className="h-4 w-4" /> Export
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 px-4 py-3 lg:px-5 border-t border-slate-100">
            <div className="flex items-center h-9 rounded-lg bg-slate-100 p-1" role="group" aria-label="Period">
              {WINDOWS.map((dd) => (
                <button key={dd} type="button" onClick={() => setDays(dd)} aria-pressed={days === dd}
                  className={`h-7 px-3 text-[12px] font-medium rounded-md transition-colors tabular-nums whitespace-nowrap ${
                    days === dd ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  {dd}<span className="hidden sm:inline"> days</span><span className="sm:hidden">d</span>
                </button>
              ))}
            </div>
            {options.leaders.length > 0 && (
              <select value={leader} onChange={(e) => setLeader(e.target.value)} aria-label="Leader"
                className={`${FIELD} order-2 sm:order-none w-full sm:w-[220px]`}>
                <option value="">All leaders</option>
                {options.leaders.map((l) => (
                  <option key={l.name} value={l.name}>{l.name} ({l.mentions})</option>
                ))}
              </select>
            )}
            {options.handles.length > 0 && (
              <select value={handle} onChange={(e) => setHandle(e.target.value)} aria-label="Account"
                className={`${FIELD} order-2 sm:order-none w-full sm:w-[220px]`}>
                <option value="">All accounts</option>
                {options.handles.map((h) => (
                  <option key={h.handle} value={h.handle}>{accountLabel(h)} ({h.total})</option>
                ))}
              </select>
            )}
            {(leader || handle) && (
              <button type="button" onClick={() => { setLeader(''); setHandle(''); }}
                className="order-2 sm:order-none h-9 px-2.5 text-[12.5px] font-medium text-slate-500 hover:text-slate-900">
                Clear
              </button>
            )}
            <button type="button" onClick={load} title="Refresh" aria-label="Refresh"
              className="order-1 sm:order-none ml-auto flex items-center justify-center h-9 w-9 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
              <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* A refilter keeps the previous data on screen, so without this the page
            showed one leader's numbers under another leader's name. */}
        {busy && d && (
          <div className="sticky top-0 z-20 flex items-center gap-2.5 px-4 py-2.5 rounded-lg
                          bg-indigo-50 border border-indigo-200 text-[12.5px] text-indigo-900">
            <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>Updating <b>{loadingWhat}</b> — the figures below are from the previous view.</span>
          </div>
        )}

        <div className={`space-y-4 transition-opacity ${busy ? 'opacity-50 pointer-events-none' : ''}`}>

          {/* ── A · SIGNALS ─────────────────────────────────────────────── */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 items-stretch">
            <Kpi label="Total items" value={n(totalItems)} Icon={Layers} color="#475569" bg="#f1f5f9"
              footer={split(src, 'total')} />
            <Kpi label="Took a side" value={n(comb.total)} share={pct(comb.total, totalItems)}
              Icon={Megaphone} color="#2563eb" bg="#eff6ff"
              footer={split(src, 'decisive')} />
            <Kpi label="Supportive" value={n(comb.supportive)} share={pct(comb.supportive, comb.total)}
              Icon={Smile} color={POS} bg="#f0fdf4"
              footer={split(src, 'supportive')} />
            <Kpi label="Opposing" value={n(comb.opposing)} share={pct(comb.opposing, comb.total)}
              Icon={Frown} color={NEG} bg="#fef2f2"
              footer={split(src, 'opposing')} />
            <div className="col-span-2 lg:col-span-1">
              <Kpi label="Alerts" value={n(src.alerts.total)} Icon={Siren} color={RISK.critical} bg="#fef2f2"
                to={links.alerts()}
                footer={`${n(src.alerts.opposing)} opposing · ${n(src.alerts.supportive)} supportive`} />
            </div>
          </div>

          {/* ── B · SPOTLIGHTS ──────────────────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
            <Spotlight Icon={Users} accent="#2563eb" eyebrow={shortRole(p.role) || 'Leader'} title={p.name}
              pill={verdict(p.net, p.confident)} pillTone={verdictTone(p.net, p.confident)}
              figure={n(p.mentions)} unit="mentions naming them">
              {p.mentions > 0
                ? (
                  <div className="flex items-center gap-6">
                    <StancePie pro={p.pro} anti={p.anti} />
                    <StanceLegend pro={p.pro} anti={p.anti} />
                  </div>
                )
                : <div className="text-[11.5px] text-slate-400">No mentions named them</div>}
            </Spotlight>

            <Spotlight Icon={Users} accent="#7c3aed" eyebrow="Your party" title={party.name}
              pill={verdict(party.net, party.confident)} pillTone={verdictTone(party.net, party.confident)}
              figure={n(party.mentions)} unit="mentions naming the party">
              {party.mentions > 0
                ? (
                  <div className="flex items-center gap-6">
                    <StancePie pro={party.pro} anti={party.anti} />
                    <StanceLegend pro={party.pro} anti={party.anti} />
                  </div>
                )
                : <div className="text-[11.5px] text-slate-400">No mentions named the party</div>}
            </Spotlight>

            <Spotlight Icon={Layers} accent="#0d9488" eyebrow="Stance by source"
              title="Supportive against opposing" figure={n(comb.total)} unit="took a side">
              <div>
                <SourceRow Icon={MessageSquare} label="Mentions" stream={src.mentions} to={links.mentions({ stance: SIDED })} />
                <SourceRow Icon={Newspaper} label="Articles" stream={src.articles} to={links.articles({ stance: SIDED })} />
                <SourceRow Icon={Siren} label="Alerts" stream={src.alerts} to={links.alerts({ stance: SIDED })} />
              </div>
            </Spotlight>
          </div>

          {/* ── C · ISSUES + SHARE ──────────────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <div className="lg:col-span-8">
              <section className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden h-full">
                <header className="flex items-center justify-between gap-3 px-4 h-[48px] border-b border-slate-100">
                  <h3 className="text-[13.5px] font-semibold text-slate-900 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-slate-400" />Issue Tracker
                  </h3>
                  <div className="flex items-center gap-4">
                    <span className="text-[11.5px] text-slate-400 hidden sm:inline">Open an issue to see its trend</span>
                    <ViewAll to={links.mentions()} />
                  </div>
                </header>
                {tracking.map((t) => (
                  <IssueRow key={t.topic} track={t} open={openIssue === t.topic}
                    evidenceHref={links.mentions({ topic: t.topic })}
                    onToggle={() => setOpenIssue(openIssue === t.topic ? null : t.topic)} />
                ))}
                {!tracking.length && (
                  <div className="py-10 flex flex-col items-center gap-2 text-slate-400">
                    <Info className="h-5 w-5" />
                    <span className="text-[12.5px]">No issue yet carries enough mentions to track.</span>
                  </div>
                )}
              </section>
            </div>

            <Card Icon={PieIcon} title="Balance of opinion" className="lg:col-span-4">
              <div className="h-full flex flex-col justify-center">
                <Donut data={sentimentData} total={mentionsDecisive} totalLabel="Took a side" size={116} />
              </div>
            </Card>
          </div>

          {/* ── D · TREND + VOICES ──────────────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <Card Icon={Activity} title="Sentiment Trend" className="lg:col-span-8">
              <div className="flex items-center gap-4 mb-2.5">
                {[[Smile, 'Supportive', POS], [Frown, 'Opposing', NEG]].map(([Ic, nm, col]) => (
                  <span key={nm} className="flex items-center gap-1.5 text-[11.5px] text-slate-600">
                    <Ic className="h-3.5 w-3.5" style={{ color: col }} />{nm}
                  </span>
                ))}
              </div>
              {d.trend.length > 1 ? (
                <div style={{ height: 216 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={d.trend} margin={{ top: 4, right: 8, left: -22, bottom: 0 }}>
                      <CartesianGrid stroke="#eef2f7" vertical={false} />
                      <XAxis dataKey="d" tickFormatter={fmtDay} tick={{ fill: INK.mute, fontSize: 11 }}
                        axisLine={{ stroke: '#e2e8f0' }} tickLine={false} minTickGap={24} />
                      <YAxis tick={{ fill: INK.mute, fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                      <Tooltip content={<MainTrendTip />} />
                      <Line type="monotone" dataKey="positive" name="Supportive" stroke={POS} strokeWidth={2}
                        dot={{ r: 2.5, fill: POS, strokeWidth: 0 }} activeDot={{ r: 5 }} />
                      <Line type="monotone" dataKey="negative" name="Opposing" stroke={NEG} strokeWidth={2}
                        dot={{ r: 2.5, fill: NEG, strokeWidth: 0 }} activeDot={{ r: 5 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-[216px] flex flex-col items-center justify-center gap-2 text-slate-400">
                  <Info className="h-5 w-5" />
                  <span className="text-[12.5px]">Not enough days of data to draw a trend.</span>
                </div>
              )}
            </Card>

            <Card Icon={Users} title="Who Is Talking" className="lg:col-span-4">
              <Donut data={voiceData} totalLabel="Mentions collected" size={116} />
              <p className="mt-3 text-[11.5px] text-slate-500 flex items-start gap-1.5">
                <Info className="h-3.5 w-3.5 text-slate-300 shrink-0 mt-px" />
                Our own accounts, the opposition's and the press are counted separately and never
                folded into the public figure — otherwise a publicity push would read as a swing in opinion.
              </p>
            </Card>
          </div>

          {/* ── E · DECISIONS, THEN PLACES ──────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <Card Icon={AlertTriangle} title="Needs Attention" className="lg:col-span-8"
              action={<span className="text-[11.5px] text-slate-400">{d.decisions.length} found</span>}>
              <ul className="grid grid-cols-1 lg:grid-cols-2 gap-2 content-start max-h-[330px] overflow-y-auto -mr-1 pr-1">
                {d.decisions.map((x, i) => {
                  const col = SEV[x.severity] || INK.mute;
                  const href = recLink(x.link, links);
                  const external = x.link && x.link.page === 'external';
                  return (
                    <li key={`${x.headline}-${i}`} className="rounded-lg p-2.5"
                      style={{ background: `${col}0d`, borderLeft: `3px solid ${col}` }}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-[12px] font-semibold leading-snug" style={{ color: col }}>
                          {x.headline}
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[13px] font-bold tabular-nums leading-none" style={{ color: col }}>
                            {x.metric}
                          </div>
                          {x.unit && <div className="text-[9px] text-slate-400 mt-0.5">{x.unit}</div>}
                        </div>
                      </div>

                      {x.detail && (
                        <div className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">{x.detail}</div>
                      )}

                      {!!x.themes?.length && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {x.themes.map((t) => (
                            <span key={t.term}
                              className="px-1.5 py-0.5 rounded text-[10px] bg-white/70 text-slate-600 ring-1 ring-slate-200">
                              {t.term}<span className="text-slate-400 tabular-nums"> {t.posts}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {x.action && (
                        <div className="text-[11px] text-slate-800 mt-1.5 leading-relaxed">
                          <span className="text-slate-400">Do: </span>{x.action}
                          {x.action_source === 'model' && (
                            <span title="Written from the posts behind this finding"
                              className="ml-1.5 align-middle inline-flex items-center gap-0.5 px-1 rounded text-[9px] font-medium bg-indigo-50 text-indigo-600 ring-1 ring-indigo-100">
                              <Sparkles className="h-2.5 w-2.5" />AI
                            </span>
                          )}
                        </div>
                      )}

                      {href && external && (
                        <a href={href} target="_blank" rel="noopener noreferrer"
                          className="mt-1.5 inline-flex items-center gap-1 text-[10.5px] font-medium text-indigo-600 hover:underline">
                          Open the fastest post <ChevronRight className="h-3 w-3" />
                        </a>
                      )}
                      {href && !external && (
                        <Link to={href}
                          className="mt-1.5 inline-flex items-center gap-1 text-[10.5px] font-medium text-indigo-600 hover:underline">
                          See the evidence <ChevronRight className="h-3 w-3" />
                        </Link>
                      )}
                    </li>
                  );
                })}
                {!d.decisions.length && (
                  <li className="py-8 text-center text-[12px] text-slate-400">Nothing needs a decision.</li>
                )}
              </ul>
            </Card>

            <Card Icon={MapPin} title="Top Locations" className="lg:col-span-4">
              <table className="w-full">
                <thead>
                  <tr className="text-[10.5px] text-slate-400">
                    <th className="text-left pb-2 font-medium">District</th>
                    <th className="text-right pb-2 font-medium">Mentions</th>
                    <th className="text-right pb-2 font-medium">Adverse</th>
                  </tr>
                </thead>
                <tbody>
                  {topLocations.map((x) => (
                    <tr key={x.district} className="border-t border-slate-100 hover:bg-slate-50/60">
                      <td className="py-1.5 pr-3">
                        <Link to={links.district(x.district)}
                          className="text-[12px] text-slate-700 truncate hover:text-indigo-600 block">
                          {placeName(x.district)}
                        </Link>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden max-w-[120px]">
                          <div className="h-full rounded-full bg-indigo-500"
                            style={{ width: `${pct(x.mentions, maxLocation)}%` }} />
                        </div>
                      </td>
                      <td className="py-1.5 text-right text-[12px] font-semibold text-slate-900 tabular-nums align-top">
                        {n(x.mentions)}
                      </td>
                      <td className="py-1.5 text-right align-top">
                        <Pill tone={x.pressure >= 50 ? 'negative' : x.pressure >= 25 ? 'neutral' : 'positive'}>
                          {x.pressure}%
                        </Pill>
                      </td>
                    </tr>
                  ))}
                  {!topLocations.length && (
                    <tr><td colSpan={3} className="py-8 text-center text-[12px] text-slate-400">
                      No district above threshold.
                    </td></tr>
                  )}
                </tbody>
              </table>
            </Card>
          </div>

          {/* ── F · RECENT MENTIONS + MEDIA ─────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <div className="lg:col-span-8">
              <div className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden h-full">
                <header className="flex items-center justify-between gap-3 px-4 h-[48px] border-b border-slate-100">
                  <h3 className="text-[13.5px] font-semibold text-slate-900 flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-slate-400" />Recent Mentions
                  </h3>
                  <ViewAll to={links.everyone()} />
                </header>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px]">
                    <thead>
                      <tr className="text-[10.5px] font-medium text-slate-500 bg-slate-50 border-b border-slate-200">
                        <th className="text-left py-2 pl-4 pr-4 w-full">Mention</th>
                        <th className="text-left py-2 px-4 min-w-[142px]">Account</th>
                        <th className="hidden xl:table-cell text-left py-2 px-4 min-w-[150px]">Issue</th>
                        <th className="text-left py-2 px-4 w-[120px]">District</th>
                        <th className="text-left py-2 px-4 w-[104px]">Stance</th>
                        <th className="text-right py-2 px-4 pr-4 w-[80px]">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.recent.slice(0, 10).map((m) => {
                        const Ic = topicIcon(m.topic);
                        return (
                          <tr key={m.ref} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                            <td className="py-2.5 pl-4 pr-4 w-full max-w-0">
                              {m.url ? (
                                <a href={m.url} target="_blank" rel="noreferrer"
                                  className="text-[12px] text-slate-700 line-clamp-1 hover:text-indigo-600">
                                  {m.text || '—'}
                                </a>
                              ) : (
                                <div className="text-[12px] text-slate-700 line-clamp-1">{m.text || '—'}</div>
                              )}
                            </td>
                            <td className="py-2 px-4 text-[11.5px] text-slate-500 truncate max-w-[142px]">
                              {m.handle ? (
                                <Link to={links.account(m)}
                                  title={accountLabel(m)} className="hover:text-indigo-600">{accountLabel(m)}</Link>
                              ) : (m.platform || '—')}
                            </td>
                            <td className="hidden xl:table-cell py-2 px-4">
                              {m.topic ? (
                                <Link to={links.everyone({ topic: m.topic })}
                                  className="flex items-center gap-1.5 text-[11.5px] text-slate-600 truncate hover:text-indigo-600">
                                  <Ic className="h-3.5 w-3.5 text-slate-400 shrink-0" />{m.topic}
                                </Link>
                              ) : <span className="text-[11.5px] text-slate-400">—</span>}
                            </td>
                            <td className="py-2 px-4 text-[11.5px] text-slate-500 truncate">
                              {m.district ? (
                                <Link to={links.everyone({ district: m.district })}
                                  className="hover:text-indigo-600 whitespace-nowrap">{placeName(m.district)}</Link>
                              ) : '—'}
                            </td>
                            <td className="py-2 px-4">
                              {STANCE_PARAM[m.stance] ? (
                                <Link to={links.everyone({ stance: STANCE_PARAM[m.stance] })}>
                                  <Pill tone={STANCE_TONE[m.stance]}>{STANCE_WORD[m.stance]}</Pill>
                                </Link>
                              ) : <Pill tone={STANCE_TONE[m.stance]}>{STANCE_WORD[m.stance]}</Pill>}
                            </td>
                            <td className="py-2 px-4 pr-4 text-right text-[11px] text-slate-400 whitespace-nowrap">
                              {fmtDay(m.date)}
                            </td>
                          </tr>
                        );
                      })}
                      {!d.recent.length && (
                        <tr><td colSpan={6} className="py-10 text-center text-[12px] text-slate-400">
                          No mentions in this period.
                        </td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="lg:col-span-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 lg:grid-rows-[1fr_auto] gap-4">
              <Card Icon={Newspaper} title="Media Stance"
                action={<ViewAll to={links.articles()} />}>
                <ul className="space-y-2.5">
                  {d.outlets.slice(0, 7).map((o) => {
                    const scored = o.positive + o.neutral + o.negative;
                    return (
                      <li key={o.outlet}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] text-slate-700 truncate">{o.outlet}</span>
                          <span className="text-[12px] font-semibold tabular-nums shrink-0"
                            style={{ color: netColor(o.net) }}>{signed(o.net)}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="flex-1 min-w-0">
                            <StanceBar pro={o.positive} anti={o.negative} compact h={5} />
                          </div>
                          <span className="text-[10.5px] text-slate-400 tabular-nums shrink-0">
                            {o.negative} of {scored}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                  {!d.outlets.length && (
                    <li className="py-8 text-center text-[12px] text-slate-400">
                      No outlet has enough scored coverage yet.
                    </li>
                  )}
                </ul>
              </Card>
              <Card Icon={Siren} title="Alerts" action={<ViewAll to={links.alerts()} />}>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    [Siren, 'Opposing', src.alerts.opposing, NEG],
                    [Smile, 'Supportive', src.alerts.supportive, POS],
                    [Shield, 'High risk', src.alerts.risk?.high, RISK.high],
                    [Layers, 'All alerts', src.alerts.total, INK.mute],
                  ].map(([Ic, label, value, col]) => (
                    <div key={label} className="rounded-lg border border-slate-200 p-2.5">
                      <div className="flex items-center gap-1.5">
                        <Ic className="h-3.5 w-3.5 shrink-0" style={{ color: col }} />
                        <span className="text-[19px] font-bold tabular-nums leading-none" style={{ color: col }}>
                          {n(value)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1.5">{label}</div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>

          <p className="text-[11px] text-slate-400 pb-2 flex items-center gap-1.5"
            title={`Our own accounts (${n(d.voice.owned)}), the press (${n(d.voice.news)}) and opposition handles (${n(d.voice.opposition)}) are counted separately.`}>
            <Info className="h-3.5 w-3.5 shrink-0 text-slate-300" />
            Public voice only — our own accounts, the press and opposition handles are counted separately.
          </p>
        </div>
      </div>

      <BriefExportDialog open={exportOpen} onClose={() => setExportOpen(false)} brief={raw} />
    </>
  );
}

/** Exported for the panel tests — every component the page body renders. */
export const panels = {
  Kpi, Card, Spotlight, StanceBar, StancePie, Donut, IssueRow, IssueTrend,
};
export const helpers = {
  toView, n, pct, fmtDay, verdict, verdictTone, netColor, signed, topicIcon, recLink, linksFor, shortRole, count, accountLabel, placeName,
};
