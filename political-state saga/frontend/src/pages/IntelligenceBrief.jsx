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
 * configured — the party leader when the client is out of power. It therefore
 * has to say how much to trust each figure, and it takes every caveat from the
 * backend rather than deciding for itself:
 *
 *   voice.registry.usable   can our own accounts be told apart from the public?
 *   headline.analysed_share how much of the window was actually scored?
 *   counts.comparable       does this period-on-period change mean anything?
 *
 * Those render as a caveat band ABOVE band A, in this page's own visual idiom.
 * A figure whose caveat is one hover away is a figure that gets screenshotted
 * without it.
 *
 * ═══ THE ONE RULE ═══════════════════════════════════════════════════════════
 * Labels arrive RESOLVED from the backend. This file maps a label word to a
 * colour and never re-derives a stance from a tone, a score or a sign.
 *
 * ═══ LINKS ══════════════════════════════════════════════════════════════════
 * Every figure is a claim, so it links to the rows it was counted from — but
 * only ever with parameters the destination actually reads. In this app that
 * is /grievances (stance · grievance_type · location · handle · search) and
 * /alerts (category · platform · search). Neither reads from/to, so the window
 * is NOT emitted: a link that silently ignores half its query is worse than a
 * link that admits it opens the whole list.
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
  CircleDot, Layers, ExternalLink, ShieldAlert,
} from 'lucide-react';
import { fetchBrief } from '../lib/briefReport';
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
const qs = (obj) => {
  const u = new URLSearchParams();
  Object.entries(obj).forEach(([k, v]) => {
    if (v !== null && v !== undefined && v !== '') u.set(k, String(v));
  });
  const q = u.toString();
  return q ? `?${q}` : '';
};

/**
 * Only parameters the destination reads are emitted. Grievances.js reads
 * stance · grievance_type · location · handle · search; Alerts.js reads
 * category · platform · search — so an alert link carries no risk filter,
 * because that page has none.
 */
const LINKS = {
  mentions: (extra = {}) => {
    const { topic, stance, location, handle, search } = extra;
    return `/grievances${qs({ stance, grievance_type: topic, location, handle, search })}`;
  },
  // News lives on the Grievances screen behind a tab, so the link says so.
  articles: () => '/grievances',
  alerts: () => '/alerts',
  district: (name) => `/grievances${qs({ location: name })}`,
};

/** A finding carries where its evidence lives; this turns that into an href. */
const recLink = (link) => {
  if (!link || !link.page) return null;
  const { page, topic, stance, district, url } = link;
  if (page === 'external') return url || null;
  if (page === 'district' && district) return LINKS.district(district);
  if (page === 'articles') return LINKS.articles();
  if (page === 'alerts') return LINKS.alerts();
  if (page === 'mentions') return LINKS.mentions({ topic, stance });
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
  const ps = d.principal_sentiment || {};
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
      name: d.principal?.name || ps.name || '—',
      role: d.principal?.title || ps.role || '',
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

    decisions: d.findings || [],

    outlets: (d.narrative?.outlets || []).map((o) => ({
      outlet: o.outlet,
      positive: o.supportive || 0,
      negative: o.opposing || 0,
      neutral: o.neutral || 0,
      net: o.net ?? null,
    })),

    recent: (d.recent_mentions || []).map((m, i) => ({
      ref: m.url || `${m.handle || 'row'}-${i}`,
      url: m.url, text: m.text, handle: m.handle, platform: m.platform,
      topic: m.topic, district: m.district, date: m.posted_at,
      // Labels arrive resolved — mapped to a word, never re-derived.
      stance: m.label === 'supportive' ? 'pro'
        : m.label === 'opposing' ? 'anti'
          : m.label === 'neutral' ? 'neutral' : 'unrelated',
    })),

    available_leaders: d.available_leaders || [],
    available_handles: d.available_handles || [],

    // Caveats, straight from the backend — this page never decides them.
    caveats: {
      registry_unusable: d.voice?.registry?.usable === false,
      handles: d.voice?.registry?.handles ?? 0,
      analysed_share: d.combined?.analysed_share ?? null,
      low_volume: (d.by_source?.public?.total || 0) < (d.min_confident || 0),
      public_total: d.by_source?.public?.total || 0,
      floor: d.min_confident,
      not_comparable: d.counts?.comparable === false,
      reason: d.counts?.reason || null,
      // How much the principal scope held back. Shown whenever it excluded anything,
      // because the alternative is a reader comparing this page to Mentions and
      // concluding one of them is broken.
      scope_excluded: (d.scope || {}).kind === 'principal'
        && Number.isFinite(d.scope.of_total)
        && d.scope.of_total > d.scope.in_scope
        ? { in_scope: d.scope.in_scope, of_total: d.scope.of_total, leader: d.scope.leader }
        : null,
    },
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
      className={`bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] p-3.5 flex flex-col h-full ${
        to ? 'hover:border-indigo-300 hover:shadow-[0_4px_12px_rgba(16,24,40,0.08)] transition-all' : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: bg }}>
          <Glyph className="h-4 w-4" style={{ color }} />
        </span>
        <div className="text-[12px] font-medium truncate text-right" style={{ color }}>{label}</div>
      </div>
      <div className="flex items-baseline gap-1.5 mt-2.5">
        <span className="text-[26px] font-bold tracking-[-0.02em] text-slate-900 tabular-nums leading-none">{value}</span>
        {share !== undefined && share !== null && (
          <span className="text-[12px] text-slate-500 tabular-nums">({share}%)</span>
        )}
      </div>
      <div className="mt-auto pt-2.5 h-[24px] flex items-center gap-2 text-[11px] text-slate-500 truncate">{footer}</div>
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
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: `${accent}14` }}>
            <Glyph className="h-[18px] w-[18px]" style={{ color: accent }} />
          </span>
          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">{eyebrow}</div>
            <div className="text-[14px] font-semibold text-slate-900 truncate">{title}</div>
          </div>
        </div>
        {pill && <Pill tone={pillTone}>{pill}</Pill>}
      </div>
      <div className="flex items-baseline gap-2 mt-2.5">
        <span className="text-[26px] font-bold text-slate-900 tabular-nums leading-none">{figure}</span>
        <span className="text-[11.5px] text-slate-500 truncate">{unit}</span>
      </div>
      <div className="mt-2.5">{children}</div>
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
        <div className="w-[168px] shrink-0 min-w-0">
          <div className="text-[12.5px] font-medium text-slate-800 truncate leading-tight">{track.topic}</div>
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

/**
 * Caveats — this product's addition, in the page's own idiom.
 *
 * Each one comes from the backend. None is computed here, and none is hidden
 * behind a tooltip: a figure whose caveat is one hover away is a figure that
 * gets screenshotted without it.
 */
export const Caveats = ({ c }) => {
  if (!c) return null;
  const rows = [];
  if (c.registry_unusable) {
    rows.push({
      tone: 'rose', Icon: ShieldAlert,
      text: `Our own accounts cannot be separated from the public — the roster carries ${n(c.handles)} handles. `
        + 'Every "public" figure below may include our own posting. Add handles to the leader roster to fix this.',
    });
  }
  if (c.low_volume) {
    rows.push({
      tone: 'amber', Icon: Info,
      text: `${n(c.public_total)} public posts, against a confidence floor of ${n(c.floor)}. `
        + 'The direction may be real; the exact numbers are not stable at this volume.',
    });
  }
  if (c.scope_excluded) {
    const { in_scope, of_total, leader } = c.scope_excluded;
    rows.push({
      tone: 'slate', Icon: Info,
      text: `Showing the ${n(in_scope)} of ${n(of_total)} posts in this window that name `
        + `${leader} or cover his constituency. The rest is statewide chatter and is `
        + 'left out on purpose — it is still on the Mentions page.',
    });
  }
  if (c.not_comparable) {
    rows.push({
      tone: 'amber', Icon: Info,
      text: c.reason === 'collection_started_mid_baseline'
        ? 'Collection began part-way through the previous period, so period-on-period change reports when monitoring started, not what the public did.'
        : 'There is not enough of a previous period to compare against.',
    });
  }
  if (!rows.length) return null;
  const tones = {
    rose: 'bg-rose-50 border-rose-200 text-rose-900',
    amber: 'bg-amber-50 border-amber-200 text-amber-900',
    slate: 'bg-slate-50 border-slate-200 text-slate-700',
  };
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className={`flex items-start gap-2.5 px-4 py-2.5 rounded-lg border text-[12.5px] leading-snug ${tones[r.tone]}`}>
          <r.Icon className="h-4 w-4 shrink-0 mt-px" />
          <span>{r.text}</span>
        </div>
      ))}
    </div>
  );
};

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

  const loadingWhat = [
    leader ? `for ${leader}` : 'across the roster',
    handle ? `from @${handle}` : null,
    `over the last ${days} days`,
  ].filter(Boolean).join(' ');

  if (busy && !d) {
    return (
      <div className="h-full flex items-center justify-center bg-[#f6f7fb]">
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
      <div className="h-full flex items-center justify-center bg-[#f6f7fb] p-6">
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
    <div className="h-full overflow-auto bg-[#f6f7fb]">
      <div className="p-5 lg:p-6 space-y-5 max-w-[1800px] mx-auto">

        {/* ── header ────────────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[23px] font-bold text-slate-900 tracking-[-0.02em]">Intelligence Brief</h1>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              {d.scoped ? (
                <>
                  Every figure covers posts, articles and alerts that name{' '}
                  <span className="font-semibold text-slate-700">{d.scope.leader}</span>
                  {p.role ? <> ({p.role})</> : null}
                  {d.scope.seat ? <> or his constituency{' '}
                    <span className="font-semibold text-slate-700">{d.scope.seat}</span></> : null}
                  {d.scope.district && d.scope.district !== d.scope.seat
                    ? <> and {d.scope.district} district</> : null}
                  . Every link opens those rows.
                </>
              ) : (
                <>
                  Statewide view — every post, article and alert this tenant holds
                  {d.scope?.reason === 'no_principal_in_roster'
                    ? ', because no principal is marked on the leader roster' : ''}
                  {d.state ? <> · {d.state}</> : null}.
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="flex items-center bg-white rounded-lg border border-slate-200 p-0.5">
              {WINDOWS.map((dd) => (
                <button key={dd} type="button" onClick={() => setDays(dd)}
                  className={`px-3 py-1.5 text-[12.5px] font-medium rounded-md transition-colors tabular-nums ${
                    days === dd ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
                  {dd}d
                </button>
              ))}
            </div>
            {options.leaders.length > 0 && (
              <select value={leader} onChange={(e) => setLeader(e.target.value)}
                className="px-3 py-2 bg-white rounded-lg border border-slate-200 text-[12.5px] text-slate-700 max-w-[190px]">
                <option value="">All leaders</option>
                {options.leaders.map((l) => (
                  <option key={l.name} value={l.name}>{l.name} ({l.mentions})</option>
                ))}
              </select>
            )}
            {options.handles.length > 0 && (
              <select value={handle} onChange={(e) => setHandle(e.target.value)}
                className="px-3 py-2 bg-white rounded-lg border border-slate-200 text-[12.5px] text-slate-700 max-w-[170px]">
                <option value="">Any handle</option>
                {options.handles.map((h) => (
                  <option key={h.handle} value={h.handle}>@{h.handle} ({h.total})</option>
                ))}
              </select>
            )}
            <button type="button" onClick={load} title="Refresh"
              className="flex items-center justify-center h-[38px] w-[38px] bg-white rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
              <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            </button>
            <button type="button" onClick={() => setExportOpen(true)}
              className="flex items-center gap-2 px-3.5 py-2 bg-white rounded-lg border border-slate-200 text-[13px] font-medium text-slate-700 hover:bg-slate-50">
              <Download className="h-4 w-4" /> Export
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

        <Caveats c={d.caveats} />

        <div className={busy && d ? 'opacity-50 pointer-events-none transition-opacity' : 'contents'}>

          {/* ── A · SIGNALS ─────────────────────────────────────────────── */}
          <div className="grid grid-cols-2 xl:grid-cols-5 gap-3.5 items-stretch">
            <Kpi label="Total items" value={n(totalItems)} Icon={Layers} color="#475569" bg="#f1f5f9"
              footer={`${n(src.mentions.total)} mentions · ${n(src.articles.total)} articles · ${n(src.alerts.total)} alerts`} />
            <Kpi label="Took a side" value={n(comb.total)} share={pct(comb.total, totalItems)}
              Icon={Megaphone} color="#2563eb" bg="#eff6ff"
              footer={`${n(src.mentions.decisive)} mentions · ${n(src.articles.decisive)} articles · ${n(src.alerts.decisive)} alerts`} />
            <Kpi label="Supportive" value={n(comb.supportive)} share={pct(comb.supportive, comb.total)}
              Icon={Smile} color={POS} bg="#f0fdf4"
              footer={`${n(src.mentions.supportive)} mentions · ${n(src.articles.supportive)} articles · ${n(src.alerts.supportive)} alerts`} />
            <Kpi label="Opposing" value={n(comb.opposing)} share={pct(comb.opposing, comb.total)}
              Icon={Frown} color={NEG} bg="#fef2f2"
              footer={`${n(src.mentions.opposing)} mentions · ${n(src.articles.opposing)} articles · ${n(src.alerts.opposing)} alerts`} />
            <Kpi label="Alerts" value={n(src.alerts.total)} Icon={Siren} color={RISK.critical} bg="#fef2f2"
              to={LINKS.alerts()}
              footer={`${n(src.alerts.opposing)} opposing · ${n(src.alerts.supportive)} supportive`} />
          </div>

          {/* ── B · SPOTLIGHTS ──────────────────────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
            <Spotlight Icon={Users} accent="#2563eb" eyebrow={p.role || 'Principal'} title={p.name}
              pill={verdict(p.net, p.confident)} pillTone={verdictTone(p.net, p.confident)}
              figure={n(p.mentions)} unit="mentions naming them">
              {p.mentions > 0
                ? (
                  <div className="flex items-center gap-4">
                    <StancePie pro={p.pro} anti={p.anti} />
                    <StanceLegend pro={p.pro} anti={p.anti} />
                  </div>
                )
                : <div className="text-[11.5px] text-slate-400">No mentions named them</div>}
            </Spotlight>

            <Spotlight Icon={Users} accent="#7c3aed" eyebrow="Your Party" title={party.name}
              pill={verdict(party.net, party.confident)} pillTone={verdictTone(party.net, party.confident)}
              figure={n(party.mentions)} unit="mentions naming the party">
              {party.mentions > 0
                ? (
                  <div className="flex items-center gap-4">
                    <StancePie pro={party.pro} anti={party.anti} />
                    <StanceLegend pro={party.pro} anti={party.anti} />
                  </div>
                )
                : <div className="text-[11.5px] text-slate-400">No mentions named the party</div>}
            </Spotlight>

            <Spotlight Icon={Layers} accent="#0d9488" eyebrow="Stance by source"
              title="Supportive against opposing" figure={n(comb.total)} unit="took a side">
              <div>
                <SourceRow Icon={MessageSquare} label="Mentions" stream={src.mentions} to={LINKS.mentions()} />
                <SourceRow Icon={Newspaper} label="Articles" stream={src.articles} to={LINKS.articles()} />
                <SourceRow Icon={Siren} label="Alerts" stream={src.alerts} to={LINKS.alerts()} />
              </div>
            </Spotlight>
          </div>

          {/* ── C · ISSUES + SHARE ──────────────────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            <div className="xl:col-span-8">
              <section className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden">
                <header className="flex items-center justify-between gap-3 px-4 h-[48px] border-b border-slate-100">
                  <h3 className="text-[13.5px] font-semibold text-slate-900 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-slate-400" />Issue Tracker
                  </h3>
                  <div className="flex items-center gap-4">
                    <span className="text-[11.5px] text-slate-400 hidden sm:inline">Open an issue to see its trend</span>
                    <ViewAll to={LINKS.mentions()} />
                  </div>
                </header>
                {tracking.map((t) => (
                  <IssueRow key={t.topic} track={t} open={openIssue === t.topic}
                    evidenceHref={LINKS.mentions({ topic: t.topic })}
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

            <div className="xl:col-span-4 space-y-4">
              <Card Icon={PieIcon} title="Balance of opinion">
                <Donut data={sentimentData} total={mentionsDecisive} totalLabel="Took a side" size={140} />
              </Card>
              <Card Icon={Siren} title="Alerts" action={<ViewAll to={LINKS.alerts()} />}>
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

          {/* ── D · TREND + VOICES ──────────────────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            <Card Icon={Activity} title="Sentiment Trend" className="xl:col-span-8">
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

            <Card Icon={Users} title="Who Is Talking" className="xl:col-span-4">
              <Donut data={voiceData} totalLabel="Mentions collected" size={140} />
              <p className="mt-3 text-[11.5px] text-slate-500 flex items-start gap-1.5">
                <Info className="h-3.5 w-3.5 text-slate-300 shrink-0 mt-px" />
                Our own accounts, the opposition's and the press are counted separately and never
                folded into the public figure — otherwise a publicity push would read as a swing in opinion.
              </p>
            </Card>
          </div>

          {/* ── E · DECISIONS, THEN PLACES ──────────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            <Card Icon={AlertTriangle} title="Needs Attention" className="xl:col-span-8"
              action={<span className="text-[11.5px] text-slate-400">{d.decisions.length} found</span>}>
              <ul className="grid grid-cols-1 lg:grid-cols-2 gap-2 content-start max-h-[330px] overflow-y-auto -mr-1 pr-1">
                {d.decisions.map((x, i) => {
                  const col = SEV[x.severity] || INK.mute;
                  const href = recLink(x.link);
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

            <Card Icon={MapPin} title="Top Locations" className="xl:col-span-4">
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
                        <Link to={LINKS.district(x.district)}
                          className="text-[12px] text-slate-700 truncate hover:text-indigo-600 block">
                          {x.district}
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
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            <div className="xl:col-span-8">
              <div className="bg-white rounded-xl border border-slate-200 shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden h-full">
                <header className="flex items-center justify-between gap-3 px-4 h-[48px] border-b border-slate-100">
                  <h3 className="text-[13.5px] font-semibold text-slate-900 flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-slate-400" />Recent Mentions
                  </h3>
                  <ViewAll to={LINKS.mentions()} />
                </header>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[840px]">
                    <thead>
                      <tr className="text-[10.5px] font-medium text-slate-500 bg-slate-50 border-b border-slate-200">
                        <th className="text-left py-2 pl-4 pr-4">Mention</th>
                        <th className="text-left py-2 px-4 w-[142px]">Account</th>
                        <th className="text-left py-2 px-4 w-[168px]">Issue</th>
                        <th className="text-left py-2 px-4 w-[120px]">District</th>
                        <th className="text-left py-2 px-4 w-[104px]">Stance</th>
                        <th className="text-right py-2 px-4 pr-4 w-[80px]">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.recent.map((m) => {
                        const Ic = topicIcon(m.topic);
                        return (
                          <tr key={m.ref} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                            <td className="py-2 pl-4 pr-4 max-w-[420px]">
                              {m.url ? (
                                <a href={m.url} target="_blank" rel="noreferrer"
                                  className="text-[12px] text-slate-700 line-clamp-1 hover:text-indigo-600">
                                  {m.text || '—'}
                                </a>
                              ) : (
                                <div className="text-[12px] text-slate-700 line-clamp-1">{m.text || '—'}</div>
                              )}
                            </td>
                            <td className="py-2 px-4 text-[11.5px] text-slate-500 truncate">
                              {m.handle ? (
                                <Link to={LINKS.mentions({ handle: m.handle })}
                                  className="hover:text-indigo-600">@{m.handle}</Link>
                              ) : (m.platform || '—')}
                            </td>
                            <td className="py-2 px-4">
                              {m.topic ? (
                                <Link to={LINKS.mentions({ topic: m.topic })}
                                  className="flex items-center gap-1.5 text-[11.5px] text-slate-600 truncate hover:text-indigo-600">
                                  <Ic className="h-3.5 w-3.5 text-slate-400 shrink-0" />{m.topic}
                                </Link>
                              ) : <span className="text-[11.5px] text-slate-400">—</span>}
                            </td>
                            <td className="py-2 px-4 text-[11.5px] text-slate-500 truncate">
                              {m.district ? (
                                <Link to={LINKS.mentions({ location: m.district })}
                                  className="hover:text-indigo-600">{m.district}</Link>
                              ) : '—'}
                            </td>
                            <td className="py-2 px-4">
                              {STANCE_PARAM[m.stance] ? (
                                <Link to={LINKS.mentions({ stance: STANCE_PARAM[m.stance] })}>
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

            <Card Icon={Newspaper} title="Media Stance" className="xl:col-span-4"
              action={<ViewAll to={LINKS.articles()} />}>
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
          </div>

          <p className="text-[11px] text-slate-400 pb-2 flex items-center gap-1.5"
            title={`Our own accounts (${n(d.voice.owned)}), the press (${n(d.voice.news)}) and opposition handles (${n(d.voice.opposition)}) are counted separately. Anything under ${n(d.min_confident)} public posts is marked low volume.`}>
            <Info className="h-3.5 w-3.5 shrink-0 text-slate-300" />
            Public voice only — our own accounts, the press and opposition handles are counted separately.
          </p>
        </div>
      </div>

      <BriefExportDialog open={exportOpen} onClose={() => setExportOpen(false)} brief={raw} />
    </div>
  );
}

/** Exported for the panel tests — every component the page body renders. */
export const panels = {
  Caveats, Kpi, Card, Spotlight, StanceBar, StancePie, Donut, IssueRow, IssueTrend,
};
export const helpers = {
  toView, n, pct, fmtDay, verdict, verdictTone, netColor, signed, topicIcon, recLink, LINKS,
};
