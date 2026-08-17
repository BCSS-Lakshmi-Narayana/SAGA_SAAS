import React, { useEffect, useRef, useState } from 'react';
import { Megaphone, Check, X, MapPin, Target, IndianRupee, Rocket, Plus, Clock, User, Video, Music, FileText, Link as LinkIcon, Upload, Trash2, Settings, ShieldCheck, ShieldAlert, Zap, ArrowRight, Ban, Layers, ChevronDown, ChevronRight } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';
import { useRegisterRefresh } from '../../components/PageRefresh';
import ConfirmDialog from '../../components/ConfirmDialog';

const MediaThumb = ({ m }) => {
  if (m.kind === 'image') return <img src={m.url} alt={m.name || ''} className="w-14 h-14 rounded-lg border border-gray-200 object-cover" />;
  const Icon = m.kind === 'video' ? Video : m.kind === 'audio' ? Music : m.kind === 'link' ? LinkIcon : FileText;
  return (
    <a href={m.url} target="_blank" rel="noreferrer" title={m.name || m.url}
      className="w-14 h-14 rounded-lg border border-gray-200 flex items-center justify-center bg-gray-50 text-gray-400 hover:text-gray-600">
      <Icon className="h-5 w-5" />
    </a>
  );
};

const ORANGE = '#E05F27';
const NAVY = '#033A66';
const STATUS_CLS = {
  pending: 'bg-amber-50 text-amber-700',
  open: 'bg-green-50 text-green-700',
  rejected: 'bg-red-50 text-red-600',
  cancelled: 'bg-gray-100 text-gray-400',
  assigned: 'bg-indigo-50 text-indigo-700',
  in_progress: 'bg-indigo-50 text-indigo-700',
  completed: 'bg-purple-50 text-purple-700',
};
const FILTERS = ['all', 'pending', 'open', 'rejected'];
const TENANT_TYPES = ['political', 'state', 'police'];
const PLATFORMS = ['Instagram', 'X', 'Facebook', 'YouTube'];
// Every content_type a saga request can carry — used by the auto-approval "allowed
// content types" filter (distinct from the create-form's shorter creative dropdown).
const ALL_CONTENT_TYPES = ['post', 'video', 'reel', 'story', 'tweet', 'short', 'image', 'audio', 'text'];

const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

// A tenant can raise a request without naming a budget or a reach at all. null, '', 0
// and NaN all mean "not stated" — never a real zero — so nothing ever renders "₹0".
const unset = (v) => v == null || v === '' || !Number.isFinite(Number(v)) || Number(v) <= 0;
const isOpenAmount = (r) => unset(r.budget);

// One source of truth for how each negotiated value reads. The pending approval panel
// and the post-approval summary both render through these, so the same number can never
// be formatted two different ways in the same card.
const fmtMoney = (v) => (unset(v) ? null : `₹${Number(v).toLocaleString('en-IN')}`);
const fmtReach = (v) => (unset(v) ? null : `${Number(v).toLocaleString('en-IN')} reach`);
// Returns null (→ "not specified") rather than the literal string "Invalid Date" that
// toLocaleDateString emits for junk, which would read as a real deadline.
const fmtDay = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null;
};

const sameNum = (a, b) => (unset(a) ? 0 : Number(a)) === (unset(b) ? 0 : Number(b));
// Compare the date part only: the tenant's value arrives as a full ISO timestamp while
// the admin's comes off a type="date" input, and those two must not look like an edit.
const sameDay = (a, b) => String(a || '').slice(0, 10) === String(b || '').slice(0, 10);

// Deltas are shown only where they carry meaning: both sides must be present, and a
// date shift needs both dates. Otherwise return null and drop the chip.
//
// Absolute difference, deliberately NOT a percentage. A percent change is arithmetically
// correct but useless off a small base — ₹1 → ₹18 renders as "+1700%" when what the
// reviewer actually needs to read is "+₹17". The absolute figure is the one they can act
// on at every scale, and it keeps all three rows (money, reach, days) consistent.
const absDelta = (fmt) => (a, b) => {
  if (unset(a) || unset(b)) return null;
  const d = Number(b) - Number(a);
  if (!Number.isFinite(d) || d === 0) return null;
  return `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
};
const dayDelta = (a, b) => {
  if (!a || !b) return null;
  const d = Math.round((new Date(String(b).slice(0, 10)) - new Date(String(a).slice(0, 10))) / 86400000);
  // An unparseable stored date yields NaN — drop the chip rather than print "+NaN days".
  if (!Number.isFinite(d) || d === 0) return null;
  return `${d > 0 ? '+' : '−'}${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'}`;
};

const DIFF = {
  money: { show: fmtMoney, same: sameNum, delta: absDelta(fmtMoney) },
  reach: { show: fmtReach, same: sameNum, delta: absDelta(fmtReach) },
  date: { show: fmtDay, same: sameDay, delta: dayDelta },
};

// ── Auto-approval PASS/FAIL badge + expandable per-check reasons ───────────────
const EvalBadge = ({ evaluation }) => {
  const [open, setOpen] = useState(false);
  if (!evaluation || !evaluation.total) {
    // No enforced criteria — nothing to show against this request.
    return null;
  }
  const pass = evaluation.result === 'pass';
  return (
    <div className="mt-2">
      <button type="button" onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full ${pass ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}
        title="Auto-approval evaluation">
        {pass ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
        {pass ? 'Passes auto-approval' : `Fails auto-approval (${evaluation.failed})`}
      </button>
      {open && (
        <ul className="mt-1.5 space-y-0.5 border-l-2 border-gray-100 pl-2.5">
          {evaluation.checks.map((c, i) => (
            <li key={i} className={`text-[11px] flex items-start gap-1.5 ${c.passed ? 'text-emerald-600' : 'text-amber-600'}`}>
              {c.passed ? <Check className="h-3 w-3 mt-0.5 shrink-0" /> : <X className="h-3 w-3 mt-0.5 shrink-0" />}
              <span><span className="font-semibold">{c.label}</span>{c.detail ? ` — ${c.detail}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const ViralRequests = () => {
  const [requests, setRequests] = useState([]);
  const [filter, setFilter] = useState('all');
  const [tenantFilter, setTenantFilter] = useState('all');   // filter by tenant_id
  const [evalFilter, setEvalFilter] = useState('all');       // all | pass | fail
  const [loading, setLoading] = useState(true);
  const [tenants, setTenants] = useState([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [autoMeta, setAutoMeta] = useState({ enabled: false, offerType: 'auction', total_auto_approved: 0 });
  const [autoMsg, setAutoMsg] = useState('');
  const [running, setRunning] = useState(false);
  const [rejectFor, setRejectFor] = useState(null); // the request the reject dialog is aimed at
  const [rejectBusy, setRejectBusy] = useState(false);
  const [rejectErr, setRejectErr] = useState('');
  const ranRef = useRef(false); // one auto-sweep per enabled session, avoids a run→reload loop

  const load = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${ADMIN_BASE}/viral-requests`, { ...auth(), params: { status: filter === 'all' ? undefined : filter } });
      setRequests(res.data.requests || []);
      if (res.data.auto_approval) setAutoMeta(res.data.auto_approval);
    } finally {
      setLoading(false);
    }
  };

  const loadTenants = async () => {
    try {
      const res = await axios.get(`${API_URL}/api/tenants`, auth());
      const t = res.data.tenants || {};
      setTenants(TENANT_TYPES.flatMap((type) => (t[type] || []).map((x) => ({ ...x, type }))));
    } catch { /* non-fatal — create modal just shows no tenants */ }
  };

  // Run the server-side auto-approval sweep, then refresh so approved ones move out
  // of the pending queue.
  const runAuto = async () => {
    setRunning(true); setAutoMsg('');
    try {
      const res = await axios.post(`${ADMIN_BASE}/viral-requests/auto-approval/run`, {}, auth());
      const { approved = 0, evaluated = 0 } = res.data || {};
      setAutoMsg(approved > 0 ? `Auto-approved ${approved} of ${evaluated} pending request${evaluated === 1 ? '' : 's'}.`
        : evaluated > 0 ? `Checked ${evaluated} pending request${evaluated === 1 ? '' : 's'} — none met all criteria.`
          : 'No pending requests to check.');
      await load();
    } catch (e) {
      setAutoMsg(e.response?.data?.message || 'Auto-approval run failed.');
    } finally { setRunning(false); }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);
  // Tenants come along too: they feed the "All tenants" filter, the create-request modal
  // and the auto-approval allow-list, so refreshing only the requests would leave a
  // newly onboarded client invisible on a page that looks like it just updated.
  useRegisterRefresh(() => Promise.all([load(), loadTenants()]), [filter]);
  useEffect(() => { loadTenants(); }, []);

  // When auto-approval is ON, sweep once per page-open (or when it's just been enabled).
  // Toggling it off resets the guard so re-enabling sweeps again.
  useEffect(() => {
    if (autoMeta.enabled && !ranRef.current) { ranRef.current = true; runAuto(); }
    if (!autoMeta.enabled) { ranRef.current = false; }
    /* eslint-disable-next-line */
  }, [autoMeta.enabled]);

  const closeReject = () => { setRejectFor(null); setRejectErr(''); };

  const confirmReject = async (reason) => {
    setRejectBusy(true); setRejectErr('');
    try {
      await axios.post(`${ADMIN_BASE}/viral-requests/${rejectFor.type}/${rejectFor.id}/reject`, { reason }, auth());
      closeReject();
      load();
    } catch (e) {
      // Stay open and say so — closing on a failed POST would read as a successful reject.
      setRejectErr(e.response?.data?.message || 'Could not reject this request. Try again.');
    } finally { setRejectBusy(false); }
  };

  // Client-side tenant + pass/fail filtering (evaluation is precomputed per request).
  const visible = requests.filter((r) => {
    if (tenantFilter !== 'all' && r.tenant_id !== tenantFilter) return false;
    if (evalFilter === 'pass' && r.evaluation?.result !== 'pass') return false;
    if (evalFilter === 'fail' && r.evaluation?.result !== 'fail') return false;
    return true;
  });

  return (
    <>
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition ${filter === f ? 'text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              style={filter === f ? { background: ORANGE } : {}}>{f === 'open' ? 'In auction' : f}</button>
          ))}
          <select value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}
            className="h-8 px-2 text-xs font-semibold text-gray-600 border border-gray-200 rounded-lg bg-white">
            <option value="all">All clients</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name || t.slug}</option>)}
          </select>
          <select value={evalFilter} onChange={(e) => setEvalFilter(e.target.value)}
            className="h-8 px-2 text-xs font-semibold text-gray-600 border border-gray-200 rounded-lg bg-white">
            <option value="all">All requests</option>
            <option value="pass">Passes criteria</option>
            <option value="fail">Fails criteria</option>
          </select>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowSettings(true)}
            className={`flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold border transition ${autoMeta.enabled ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
            title="Auto-approval settings">
            <Settings className="h-4 w-4" /> Auto-approval
            <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded ${autoMeta.enabled ? 'bg-emerald-600 text-white' : 'bg-gray-200 text-gray-500'}`}>{autoMeta.enabled ? 'ON' : 'OFF'}</span>
          </button>
          <button onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
            <Plus className="h-4 w-4" /> Create request
          </button>
        </div>
      </div>

      {autoMeta.enabled && (
        <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl border border-emerald-100 bg-emerald-50/60 px-4 py-2.5">
          <p className="text-xs text-emerald-800 flex items-center gap-1.5">
            <Zap className="h-4 w-4" />
            <span><b>Auto-approval is ON</b> — pending requests that pass all criteria are approved automatically.
              {autoMsg ? ` ${autoMsg}` : ''}
              {autoMeta.total_auto_approved ? ` (${autoMeta.total_auto_approved} auto-approved to date)` : ''}</span>
          </p>
          <button onClick={runAuto} disabled={running}
            className="shrink-0 flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-bold text-emerald-700 border border-emerald-200 bg-white hover:bg-emerald-50 disabled:opacity-60">
            <Zap className="h-3.5 w-3.5" /> {running ? 'Running…' : 'Run now'}
          </button>
        </div>
      )}

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !visible.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Megaphone className="h-10 w-10 mb-2" /><p className="text-sm">No requests match these filters.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {visible.map((r) => (
              <RequestCard key={`${r.type}:${r.id}`} r={r} onReject={() => { setRejectErr(''); setRejectFor(r); }} onApproved={load} />
            ))}
          </div>
        )}

      {showCreate && (
        <CreateRequestModal tenants={tenants} onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); load(); }} />
      )}
      {showSettings && (
        <AutoApprovalSettings
          tenants={tenants}
          onClose={() => setShowSettings(false)}
          onSaved={(cfg) => {
            setShowSettings(false);
            setAutoMeta((m) => ({ ...m, enabled: cfg.enabled, offerType: cfg.offerType }));
            // Reload the list (fresh evaluations) and, if enabled, sweep now.
            if (cfg.enabled) { ranRef.current = true; runAuto(); } else { load(); }
          }}
        />
      )}
    </div>

    {/* Outside the padded stack on purpose: as a child of `space-y-5` the dialog's
        `fixed inset-0` backdrop would inherit a margin-top and sit 20px off the top of
        the viewport. Owned by the page, not the card, so it centres on the screen
        rather than inside whichever card was clicked. */}
    <ConfirmDialog
      open={!!rejectFor}
      tone="danger"
      icon={Ban}
      title="Reject this request?"
      description={rejectFor && (
        <>
          <b className="text-gray-700">{rejectFor.title}</b> from <b className="text-gray-700">{rejectFor.tenant_name || rejectFor.tenant_id}</b> will
          be marked rejected and will never reach an influencer auction.
          {rejectErr && <span className="block mt-1.5 font-semibold text-red-500">{rejectErr}</span>}
        </>
      )}
      reasonLabel="Reason for rejection"
      reasonPlaceholder="Shown to the client on their request…"
      reasonRequired={false}
      reasonPresets={['Budget too low', 'Creative not usable', 'Duplicate request', 'Outside campaign policy']}
      confirmLabel="Reject request"
      busy={rejectBusy}
      onCancel={closeReject}
      onConfirm={confirmReject}
    />
    </>
  );
};

const HistoryTimeline = ({ history }) => {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)} className="text-[11px] text-gray-400 hover:text-gray-600 underline">
        {open ? 'Hide' : 'View'} history ({history.length})
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 border-l border-gray-100 pl-2">
          {history.map((h, i) => (
            <li key={i} className="text-[11px] text-gray-500">
              <span className="font-semibold capitalize">{String(h.action || '').replace(/_/g, ' ')}</span>
              {h.by ? ` · ${h.by}` : ''}{h.role ? ` (${h.role})` : ''}{h.at ? ` · ${fmt(h.at)}` : ''}
              {h.note ? ` — ${h.note}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// A value the tenant never gave was not overridden by the admin — it was filled in, so
// it gets a placeholder instead of a struck-through blank.
const NotSet = () => <span className="italic text-gray-300">not specified</span>;

/**
 * One row of the requested → approving read-out. A row that did not move prints its
 * value once and stays quiet — otherwise three untouched fields read as three edits and
 * the one number the admin actually re-cut stops standing out.
 */
const ChangeRow = ({ label, value, approved, format }) => {
  const { show, same, delta } = DIFF[format];
  const changed = !same(value, approved);
  const was = show(value);
  const now = show(approved);
  const chip = changed ? delta(value, approved) : null;
  return (
    <>
      <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{label}</span>
      {changed ? (
        <>
          <span className="text-xs text-gray-400">{was ? <s>{was}</s> : <NotSet />}</span>
          <span className="flex items-center gap-1.5 flex-wrap">
            <ArrowRight className="h-3 w-3 text-gray-300 shrink-0" />
            <span className="text-xs font-bold" style={{ color: NAVY }}>{now || <NotSet />}</span>
            {chip && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-orange-50 text-orange-600">{chip}</span>}
          </span>
        </>
      ) : (
        <span className="col-span-2 text-xs text-gray-600">{was || <NotSet />}</span>
      )}
    </>
  );
};

/**
 * Super-admin-only side-by-side of the tenant's ask against what is being (or was)
 * approved. It exists on this page alone — no tenant-facing view carries these fields,
 * so nobody on the other side learns their numbers were re-cut.
 */
const ComparePanel = ({ approvedLabel, children }) => (
  <div className="rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2.5">
    <div className="grid grid-cols-[5.5rem_1fr_1fr] gap-x-2 gap-y-1.5 items-center">
      <span />
      {/* "Client", not "tenant" — tenant is our internal word for the record, and the rest
          of this app already says client to the operator ("All clients", "Client Tenant"). */}
      <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Client requested</span>
      <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: NAVY }}>{approvedLabel}</span>
      {children}
    </div>
  </div>
);

// What the super admin settled on. Only an ABSENT override falls back to the tenant's
// ask — a stored null means the field was deliberately cleared during approval.
const settled = (approved, requested) => (approved === undefined ? requested : approved);

// Today as YYYY-MM-DD in the operator's OWN timezone. Deliberately not
// toISOString().slice(0,10), which is UTC and would still read as yesterday for the
// first 5½ hours of every IST day — letting a "past" date through the min= guard.
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ── What gets posted where ────────────────────────────────────────────────────
// The per-platform creative is the exact copy that will be published, so it is the
// most important content on this card — not a footnote and not something to hide
// behind a disclosure triangle. This section answers the one question both the
// reviewer and the client have ("what actually goes out on each platform?") without
// a single click.

const asText = (v) => String(v ?? '').trim();
const asList = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const filled = (v) => (Array.isArray(v) ? v.length > 0 : asText(v) !== '');

// What will REALLY be published on one platform. The fallback is per FIELD, not per
// block: an override that only rewrites the caption still ships the shared hashtags
// and media, so those are shown too — greyed, because they were not typed here.
// `own: false` is what the de-emphasis renders from.
const effectiveCreative = (shared, pc) => {
  const own = {
    title: asText(pc?.title),
    content_type: asText(pc?.content_type),
    caption: asText(pc?.caption),
    hashtags: asList(pc?.hashtags),
    media: asList(pc?.media),
  };
  const pick = (k) => (filled(own[k]) ? { value: own[k], own: true } : { value: shared[k], own: false });
  return {
    // An override whose every field is blank is indistinguishable from having no
    // override at all — it must read as inheriting, never as an empty "Custom" block.
    custom: Object.keys(own).some((k) => filled(own[k])),
    title: pick('title'),
    contentType: pick('content_type'),
    caption: pick('caption'),
    hashtags: pick('hashtags'),
    media: pick('media'),
  };
};

const PlatformPostRow = ({ platform, eff, orphan }) => {
  // Per-field provenance is only useful on a PARTLY customized row. On a fully
  // inherited one the header badge already says everything below came from above,
  // and repeating "shared" on every line would just be noise.
  const mark = (own) => (eff.custom && !own
    ? <span className="ml-1 align-middle text-[9px] font-bold uppercase tracking-wide text-gray-300">shared</span>
    : null);
  const tone = orphan ? 'border-amber-200 border-l-amber-400 bg-amber-50/50'
    : eff.custom ? 'border-orange-100 bg-orange-50/30'
      : 'border-gray-100 border-l-gray-200 bg-gray-50/60';
  return (
    <div className={`rounded-lg border border-l-[3px] px-2.5 py-2 ${tone}`}
      style={eff.custom && !orphan ? { borderLeftColor: ORANGE } : {}}>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-xs font-bold text-gray-800">{platform}</span>
        {eff.custom
          ? <span className="text-[9px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-full text-white" style={{ background: ORANGE }}>Custom</span>
          : <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-400">Uses shared creative</span>}
        {filled(eff.contentType.value) && (
          <span className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full ${eff.contentType.own ? 'bg-orange-100 text-orange-700' : 'bg-white text-gray-400 border border-gray-100'}`}>
            {eff.contentType.value}
          </span>
        )}
        {orphan && (
          <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
            Not in the platform list — won't be posted
          </span>
        )}
      </div>
      {filled(eff.title.value) && (
        <p className={`mt-1 text-[11px] font-semibold ${eff.title.own ? 'text-gray-700' : 'text-gray-400'}`}>{eff.title.value}{mark(eff.title.own)}</p>
      )}
      {/* Always rendered: "is the X copy right?" is the reviewer's question, and a row
          with no caption anywhere must say so rather than look like it just got cropped. */}
      <p className={`mt-1 text-xs whitespace-pre-wrap ${!filled(eff.caption.value) ? 'italic text-gray-300' : eff.caption.own ? 'text-gray-700' : 'text-gray-400'}`}>
        {filled(eff.caption.value) ? <>{eff.caption.value}{mark(eff.caption.own)}</> : 'No caption'}
      </p>
      {eff.hashtags.value.length > 0 && (
        <p className={`mt-1 text-[11px] ${eff.hashtags.own ? 'text-orange-600' : 'text-orange-300'}`}>
          {eff.hashtags.value.map((h) => `#${h}`).join(' ')}{mark(eff.hashtags.own)}
        </p>
      )}
      {eff.media.value.length > 0 && (
        <div className={`flex flex-wrap gap-1.5 mt-1.5 ${eff.media.own ? '' : 'opacity-50'}`}>
          {eff.media.value.map((m, i) => <MediaThumb key={i} m={m} />)}
        </div>
      )}
    </div>
  );
};

/**
 * Every selected platform, with the creative that will actually run on it. Listing the
 * platforms that were NOT customized matters as much as the ones that were: "Instagram
 * runs on the shared creative" is a decision the reviewer has to see, not an absence
 * they are left to infer from which platforms happen to be missing from a list.
 *
 * Collapsible as ONE unit and open by default — never one toggle per platform, which
 * is what made the previous <details> rows unreadable.
 */
const WhatGetsPostedWhere = ({ platforms, shared, platformContent }) => {
  const [open, setOpen] = useState(true);
  const selected = asList(platforms);
  const overrides = asList(platformContent).filter((pc) => pc && pc.platform);
  if (!selected.length) return null;   // nothing selected → nothing to promise

  // Stored platform names come from whatever the client's form sent; match on a
  // normalised key so "instagram" and "Instagram" are never two different platforms.
  const key = (p) => asText(p).toLowerCase();
  const byPlatform = new Map(overrides.map((pc) => [key(pc.platform), pc]));
  const base = {
    title: asText(shared?.title),
    content_type: asText(shared?.content_type),
    caption: asText(shared?.caption),
    hashtags: asList(shared?.hashtags),
    media: asList(shared?.media),
  };
  const rows = selected.map((p) => ({ platform: p, eff: effectiveCreative(base, byPlatform.get(key(p))) }));
  // An override belonging to a platform that is no longer selected would otherwise
  // vanish in silence — and on THIS screen the platform set is editable, so that is
  // one click away. Surface it instead of dropping written copy on the floor.
  const orphans = overrides.filter((pc) => !selected.some((p) => key(p) === key(pc.platform)));
  const customCount = rows.filter((row) => row.eff.custom).length;

  return (
    <div className="mt-3 rounded-xl border border-gray-100">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-1.5 px-2.5 py-2 text-left">
        {open ? <ChevronDown className="h-3.5 w-3.5 text-gray-300 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 text-gray-300 shrink-0" />}
        <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: NAVY }} />
        <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: NAVY }}>What gets posted where</span>
        <span className="text-[10px] text-gray-400">
          {customCount ? `${customCount} of ${rows.length} customized` : `all ${rows.length} on the shared creative`}
        </span>
      </button>
      {open && (
        <div className="px-2.5 pb-2.5 space-y-1.5">
          {rows.map(({ platform, eff }) => <PlatformPostRow key={platform} platform={platform} eff={eff} />)}
          {orphans.map((pc) => <PlatformPostRow key={`orphan:${pc.platform}`} platform={pc.platform} eff={effectiveCreative(base, pc)} orphan />)}
          {customCount > 0 && <p className="text-[10px] text-gray-300">Greyed values are inherited from the shared creative above.</p>}
        </div>
      )}
    </div>
  );
};

const RequestCard = ({ r, onReject, onApproved }) => {
  const [budget, setBudget] = useState(r.approved_budget ?? r.budget ?? '');
  const [offerType, setOfferType] = useState(r.offer_type || 'auction');
  const [fixedAmount, setFixedAmount] = useState(r.fixed_amount ?? '');
  const [targetReach, setTargetReach] = useState(r.approved_target_reach ?? r.target_reach ?? '');
  // type="date" only accepts YYYY-MM-DD; the stored value is a full ISO timestamp.
  const [deadline, setDeadline] = useState(String(r.approved_deadline ?? r.deadline ?? '').slice(0, 10));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approveErr, setApproveErr] = useState('');
  // Editable here for the same reason budget and reach are: the reviewer settles the terms.
  // It also rescues a request raised before platforms were mandatory, which would otherwise
  // be unapprovable and unfixable from this screen.
  const [platformsSel, setPlatformsSel] = useState(() =>
    (Array.isArray(r.target_platforms) ? r.target_platforms : []).filter(Boolean));
  const togglePlatform = (name) => setPlatformsSel((prev) =>
    (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  const isPending = r.status === 'pending';
  const openAmount = isOpenAmount(r);
  // The money that actually goes out depends on the offer type, so the comparison and
  // the confirm dialog both read the same effective amount rather than just budgetMax.
  const finalAmount = offerType === 'fixed' ? fixedAmount : budget;
  // Both are string YYYY-MM-DD, so a plain comparison is a correct date comparison and
  // stays free of any timezone reinterpretation.
  const deadlinePast = !!deadline && deadline < todayStr();
  // Nothing downstream works without a platform: deliverables fall back to one post per
  // platform, the creator is never told where to post, and the portal has nothing to match on.
  const noPlatforms = platformsSel.length === 0;

  const approve = async () => {
    setBusy(true);
    setApproveErr('');
    try {
      await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/approve`, {
        tenant_id: r.tenant_id, tenant_name: r.tenant_name, title: r.title, description: r.description,
        content_type: r.content_type, target_platforms: platformsSel,
        // Reach and deadline are the admin's edited values, not the tenant's originals, and
        // they are ALWAYS sent — an omitted key is stripped by JSON.stringify, which would
        // leave the saga holding the tenant's ask and reporting it back as "approved".
        // Blanking a field is a decision ("no reach commitment" / "open-ended"), so it
        // travels as 0 / null rather than as nothing at all.
        target_reach: Number(targetReach) || 0,
        deadline: deadline || null,
        budgetMax: budget, offerType, fixedAmount,
        media: r.media, caption: r.caption, hashtags: r.hashtags,   // carry the creative to the auction
        // …and the per-platform overrides with it. Omitting these publishes an auction
        // holding only the shared caption, so the awarded creator would never see the
        // copy written for their platform. The auto-approval sweep already passes it
        // (approvalBodyFromRequest); a manual approval must not be the path that loses it.
        platform_content: r.platform_content,
      }, auth());
      setConfirmOpen(false);
      onApproved();
    } catch (e) {
      // Leave the dialog open holding the admin's numbers — silently returning the button
      // to its resting state just invites the same click again.
      setApproveErr(e.response?.data?.message || 'Could not publish this auction. Please try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-gray-800">{r.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">{r.tenant_name || r.tenant_id} · <span className="capitalize">{r.type}</span> · {r.content_type || 'topic'}</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Without this the missing budget just reads as an absent line and the admin
              can't tell a forgotten field from a deliberate "you decide". */}
          {openAmount && (
            <span className="text-[10px] font-bold uppercase px-2 py-1 rounded-full bg-violet-50 text-violet-700"
              title="Client did not specify a budget — you decide the amount">Open amount</span>
          )}
          <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[r.status] || ''}`}>{r.status === 'open' ? 'In auction' : r.status}</span>
        </div>
      </div>
      {/* Auto-approval evaluation — shown whenever criteria are configured, so admins
          see what would (not) auto-approve even while the feature is off. */}
      {r.status === 'pending' && <EvalBadge evaluation={r.evaluation} />}
      {/* pre-line: AI-generated briefs are multi-line (objective / copy / talking points). */}
      {r.description && <p className="text-sm text-gray-600 mt-2 whitespace-pre-line">{r.description}</p>}
      {r.caption && <p className="text-sm text-gray-700 mt-2 bg-gray-50 rounded-lg p-2 whitespace-pre-line"><span className="font-semibold">Caption: </span>{r.caption}</p>}
      {Array.isArray(r.media) && r.media.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-2">{r.media.map((m, i) => <MediaThumb key={i} m={m} />)}</div>
      )}
      {Array.isArray(r.hashtags) && r.hashtags.length > 0 && (
        <p className="text-xs text-orange-600 mt-1.5">{r.hashtags.map((h) => `#${h}`).join(' ')}</p>
      )}

      {/* While the request is still pending these are the reviewer's working set, not a
          read-out — so they toggle. Once approved they are settled and render flat. */}
      <div className="flex flex-wrap gap-2 mt-2">
        {isPending
          ? PLATFORMS.map((p) => {
            const on = platformsSel.includes(p);
            return (
              <button key={p} type="button" onClick={() => togglePlatform(p)}
                className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full border transition ${
                  on ? 'text-white border-transparent' : 'bg-white text-gray-400 border-gray-200 hover:border-gray-300'}`}
                style={on ? { background: NAVY } : {}}>
                {p}
              </button>
            );
          })
          : (r.target_platforms || []).map((p) => (
            <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
          ))}
      </div>
      {isPending && noPlatforms && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>No platform selected. Pick at least one — otherwise the creator is never told where to post, and delivery cannot be counted.</span>
        </p>
      )}

      {/* Sits under the platform chips on purpose: pick where it runs, then read what
          runs there. While pending it reads the reviewer's LIVE chip selection, so
          toggling a platform immediately shows what that platform would publish. */}
      <WhatGetsPostedWhere
        platforms={isPending ? platformsSel : (r.target_platforms || [])}
        shared={{ title: r.title, content_type: r.content_type, caption: r.caption, hashtags: r.hashtags, media: r.media }}
        platformContent={r.platform_content}
      />

      <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-gray-500">
        {/* Always render the money column — dropping it entirely made the row silently
            lose a cell and the reach slid into its place. */}
        <span className={`flex items-center gap-1 ${openAmount ? 'italic text-gray-300' : ''}`}>
          <IndianRupee className="h-3 w-3 shrink-0" /> Requested: {openAmount ? 'Open amount' : fmtMoney(r.budget)}
        </span>
        {r.target_reach != null && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> {Number(r.target_reach).toLocaleString()} reach</span>}
        {r.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.location}</span>}
      </div>

      {isPending ? (
        <div className="mt-4 pt-4 border-t border-gray-50 space-y-3">
          <ComparePanel approvedLabel="You're approving">
            <ChangeRow label={offerType === 'fixed' ? 'Payout' : 'Budget'} value={r.budget} approved={finalAmount} format="money" />
            <ChangeRow label="Target reach" value={r.target_reach} approved={targetReach} format="reach" />
            <ChangeRow label="Deadline" value={r.deadline} approved={deadline} format="date" />
          </ComparePanel>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Offer type</span>
              <select value={offerType} onChange={(e) => setOfferType(e.target.value)} className={inp}>
                <option value="auction">Auction (bids)</option>
                <option value="fixed">Fixed price</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{offerType === 'fixed' ? 'Fixed payout (₹)' : 'Budget max (₹)'}</span>
              {offerType === 'fixed'
                ? <input type="number" min={0} value={fixedAmount} onChange={(e) => setFixedAmount(e.target.value)} className={inp} />
                : <input type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)} className={inp} />}
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Target reach</span>
              <input type="number" min={0} value={targetReach} onChange={(e) => setTargetReach(e.target.value)} className={inp} placeholder="Not specified" />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Deadline</span>
              <input type="date" min={todayStr()} value={deadline} onChange={(e) => setDeadline(e.target.value)} className={inp} />
            </label>
          </div>
          {/* A request can sit in the queue past the date the tenant asked for, so the
              seeded value is often already stale. Publishing it would hand every
              influencer an auction that isBiddingClosed() rejects on sight, and the
              closure sweep would cancel it within the next tick — after the "new
              auction" notification had already gone out to everyone. */}
          {deadlinePast && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2">
              <Clock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>This deadline has already passed. Pick a future date — published as-is, the auction would be closed to bids immediately.</span>
            </p>
          )}
          <div className="flex gap-2">
            <button onClick={() => setConfirmOpen(true)} disabled={busy || deadlinePast || noPlatforms}
              title={deadlinePast ? 'Set a future deadline before publishing'
                : noPlatforms ? 'Pick at least one platform before publishing' : undefined}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60 disabled:cursor-not-allowed" style={{ background: ORANGE }}>
              <Rocket className="h-4 w-4" /> {busy ? 'Publishing…' : 'Approve → auction'}
            </button>
            <button onClick={onReject} disabled={busy}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
              <X className="h-4 w-4" /> Reject
            </button>
          </div>
        </div>
      ) : r.status === 'open' ? (
        <div className="mt-3 pt-3 border-t border-gray-50 space-y-2">
          <p className="text-xs text-green-600 flex items-center gap-1">
            <Check className="h-3.5 w-3.5" /> Approved · running as {r.offer_type === 'fixed' ? 'a fixed-price offer' : 'an auction'}
          </p>
          {/* Keeps the negotiation on the record: once approved, only the final numbers
              are live anywhere else, so this is the last place the original ask survives.
              settled() falls back ONLY when nothing was ever stored (a row approved before
              reach/deadline were editable, where the tenant's value stood). A stored null
              is the admin deliberately clearing the field, and must not read as the ask. */}
          <ComparePanel approvedLabel="Approved">
            <ChangeRow label="Budget" value={r.budget} approved={settled(r.approved_budget, r.budget)} format="money" />
            <ChangeRow label="Target reach" value={r.target_reach} approved={settled(r.approved_target_reach, r.target_reach)} format="reach" />
            <ChangeRow label="Deadline" value={r.deadline} approved={settled(r.approved_deadline, r.deadline)} format="date" />
          </ComparePanel>
        </div>
      ) : r.status === 'rejected' && r.rejection_reason ? (
        <p className="mt-3 pt-3 border-t border-gray-50 text-xs text-red-500">Reason: {r.rejection_reason}</p>
      ) : null}

      {/* ── Audit / tracking ── */}
      <div className="mt-3 pt-3 border-t border-gray-50 space-y-1 text-[11px] text-gray-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="flex items-center gap-1"><User className="h-3 w-3" /> Created by <span className="font-semibold text-gray-600">{r.created_by || r.requested_by || '—'}</span></span>
          <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 uppercase text-[9px]">{r.created_by_role === 'superadmin' ? 'super admin' : 'client'}</span>
          {r.created_at && <span className="flex items-center gap-0.5"><Clock className="h-3 w-3" /> {fmt(r.created_at)}</span>}
        </div>
        {r.approved_by && <div className="text-green-600 flex items-center gap-1"><Check className="h-3 w-3" /> Approved by <span className="font-semibold">{r.approved_by}</span>{r.approved_at ? ` · ${fmt(r.approved_at)}` : ''}</div>}
        {r.rejected_by && <div className="text-red-500 flex items-center gap-1"><X className="h-3 w-3" /> Rejected by <span className="font-semibold">{r.rejected_by}</span>{r.rejected_at ? ` · ${fmt(r.rejected_at)}` : ''}</div>}
        {Array.isArray(r.history) && r.history.length > 0 && <HistoryTimeline history={r.history} />}
      </div>

      {/* Deliberately outside the approval panel: that panel is a `space-y-3` stack, and
          the margin it injects would shift this dialog's `fixed inset-0` backdrop off the
          top of the viewport. */}
      <ConfirmDialog
        open={confirmOpen}
        tone="primary"
        icon={Rocket}
        title="Publish to influencers?"
        description={(
          <>
            <b className="text-gray-700">{r.title}</b> goes live as {offerType === 'fixed' ? 'a fixed-price offer' : 'an auction'} at{' '}
            <b className="text-gray-700">{fmtMoney(finalAmount) || 'no stated amount'}</b>
            {offerType === 'fixed' ? ' per influencer' : ' maximum'}. Influencers can see it immediately.
            {approveErr && (
              <span className="mt-2 block rounded-lg bg-red-50 px-2.5 py-2 text-xs font-semibold text-red-600">{approveErr}</span>
            )}
          </>
        )}
        confirmLabel="Approve & publish"
        busy={busy}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={approve}
      />
    </div>
  );
};

// Split a raw hashtags string into clean tags (no leading #, no blanks, deduped).
const splitTags = (s) => {
  const seen = new Set();
  return String(s || '')
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, '').trim())
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
};

// Hashtags "tags input" (bootstrap-tagsinput style): type + Enter/comma → removable
// #pill, Backspace deletes the last. String-in / string-out so the payload is unchanged.
const TagsInput = ({ value, onChange, placeholder }) => {
  const [draft, setDraft] = useState('');
  const tags = splitTags(value);
  const commit = (next) => onChange(splitTags(next.join(' ')).join(' '));
  const addDraft = () => {
    const parts = splitTags(draft);
    setDraft('');
    if (parts.length) commit([...tags, ...parts]);
  };
  const removeAt = (i) => commit(tags.filter((_, idx) => idx !== i));
  const onKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addDraft(); }
    else if (e.key === 'Backspace' && !draft && tags.length) { e.preventDefault(); commit(tags.slice(0, -1)); }
  };
  return (
    <div className={inp + ' h-auto min-h-9 flex flex-wrap items-center gap-1.5 py-1.5'}
      onClick={(e) => { const el = e.currentTarget.querySelector('input'); if (el) el.focus(); }}>
      {tags.map((t, i) => (
        <span key={i} className="inline-flex items-center gap-1 bg-orange-100 text-orange-700 text-xs font-semibold rounded-full pl-2 pr-1 py-0.5">
          #{t}
          <button type="button" onClick={(e) => { e.stopPropagation(); removeAt(i); }} className="hover:text-orange-900" aria-label={`Remove ${t}`}>
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input className="flex-1 min-w-[8ch] bg-transparent outline-none text-sm"
        value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKeyDown} onBlur={addDraft}
        placeholder={tags.length ? '' : (placeholder || 'Type a tag, press Enter')} />
    </div>
  );
};

// Content types + upload plumbing shared by the main creative AND per-platform ones.
// Platform-appropriate formats, mirroring the tenant form: offering "tweet" on YouTube
// or "short" on Instagram invites a brief no creator can deliver. "_shared" is the
// default creative, which has to cover every platform at once.
const CONTENT_TYPES_BY_PLATFORM = {
  _shared: ['post', 'image', 'video', 'reel', 'story', 'audio', 'text'],
  Instagram: ['reel', 'post', 'story', 'image', 'video'],
  X: ['tweet', 'post', 'image', 'video'],
  YouTube: ['video', 'short'],
  Facebook: ['post', 'reel', 'story', 'image', 'video'],
};
const typesFor = (platform) => CONTENT_TYPES_BY_PLATFORM[platform || '_shared'] || CONTENT_TYPES_BY_PLATFORM._shared;
const MAX_UPLOAD_MB = 200;
const kindFromUrl = (u) => (
  /\.(mp4|mov|webm|mkv)$/i.test(u) ? 'video'
    : /\.(mp3|wav|ogg|m4a)$/i.test(u) ? 'audio'
      : /\.(png|jpe?g|gif|webp|svg)$/i.test(u) ? 'image' : 'link'
);
// Upload to the super-admin backend → absolute { url, kind, name }[] (throws on failure).
const uploadCreativeFiles = async (files) => {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  const res = await axios.post(`${ADMIN_BASE}/viral-requests/upload`, fd, {
    ...auth(), headers: { ...auth().headers, 'Content-Type': 'multipart/form-data' }, timeout: 600000,
  });
  return res.data?.uploads || [];
};

// One creative block (title + content type + caption + hashtags + media). Used for the
// shared creative and, per platform, for the optional overrides — same as the tenant
// form. `platform` set = an override: it narrows the format list and reveals the Title
// field, which the shared creative does not need (the campaign Title above IS its title).
const PlatformCreative = ({ value, onChange, platform }) => {
  const [urlDraft, setUrlDraft] = useState('');
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState('');
  const media = value.media || [];
  const patch = (v) => onChange({ ...value, ...v });
  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const tooBig = files.find((f) => f.size > MAX_UPLOAD_MB * 1024 * 1024);
    if (tooBig) { setUpErr(`"${tooBig.name}" is ${(tooBig.size / 1048576).toFixed(0)}MB — max ${MAX_UPLOAD_MB}MB. Compress it or paste a URL instead.`); return; }
    setUploading(true); setUpErr('');
    try { patch({ media: [...media, ...(await uploadCreativeFiles(files))] }); }
    catch (e) { setUpErr(e.response?.data?.message || (e.code === 'ECONNABORTED' ? 'Upload timed out — try a smaller file or paste a URL.' : 'Upload failed — you can paste a URL instead.')); }
    finally { setUploading(false); }
  };
  const addUrl = () => { const u = urlDraft.trim(); if (!u) return; patch({ media: [...media, { url: u, kind: kindFromUrl(u), name: u }] }); setUrlDraft(''); };
  const removeMedia = (i) => patch({ media: media.filter((_, idx) => idx !== i) });
  return (
    <div className="space-y-2.5">
      {platform && (
        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Title <span className="font-normal text-gray-400">(optional)</span></span>
          <input value={value.title || ''} onChange={(e) => patch({ title: e.target.value })} className={inp}
            placeholder="Leave blank to run under the campaign title" />
        </label>
      )}
      <label className="block space-y-1">
        <span className="text-xs font-bold text-gray-500">Content type</span>
        <select value={value.content_type || 'post'} onChange={(e) => patch({ content_type: e.target.value })} className={inp}>
          {typesFor(platform).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <label className="block space-y-1">
        <span className="text-xs font-bold text-gray-500">Caption / post text</span>
        <textarea value={value.caption || ''} onChange={(e) => patch({ caption: e.target.value })} rows={2} className={inp} placeholder="The exact copy the influencer should post…" />
      </label>
      <label className="block space-y-1">
        <span className="text-xs font-bold text-gray-500">Hashtags</span>
        <TagsInput value={value.hashtags || ''} onChange={(v) => patch({ hashtags: v })} placeholder="#campaign #topic — Enter or comma to add" />
      </label>
      <div className="space-y-1.5">
        <span className="text-xs font-bold text-gray-500">Media <span className="font-normal text-gray-400">(image / video / audio — upload or paste a URL)</span></span>
        <div className="flex items-center gap-2">
          <label className={`shrink-0 h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-gray-300 text-xs font-semibold text-gray-500 cursor-pointer hover:bg-gray-50 ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
            <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : 'Upload'}
            <input type="file" multiple accept="image/*,video/*,audio/*" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          </label>
          <input value={urlDraft} onChange={(e) => setUrlDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addUrl(); } }} className={inp} placeholder="…or paste a URL" />
          <button type="button" onClick={addUrl} className="shrink-0 h-9 px-3 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-50">Add</button>
        </div>
        {upErr && <p className="text-xs text-red-500">{upErr}</p>}
        {media.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {media.map((m, i) => (
              <div key={i} className="relative group">
                <MediaThumb m={m} />
                <button type="button" onClick={() => removeMedia(i)} title="Remove"
                  className="absolute -top-1.5 -right-1.5 bg-white rounded-full border border-gray-200 p-0.5 text-gray-400 hover:text-red-500 shadow-sm">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// ── Auto-approval settings drawer ─────────────────────────────────────────────
const Switch = ({ checked, onChange }) => (
  <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? '' : 'bg-gray-200'}`}
    style={checked ? { background: '#059669' } : {}}>
    <span className={`inline-block h-5 w-5 mt-0.5 rounded-full bg-white shadow transform transition ${checked ? 'translate-x-5' : 'translate-x-0.5'}`} />
  </button>
);

// Multi-select "chip" group — click to toggle each value. Empty selection = "any".
const ChipGroup = ({ options, selected, onToggle, labelOf }) => (
  <div className="flex flex-wrap gap-1.5">
    {options.map((o) => {
      const on = selected.includes(o);
      return (
        <button key={o} type="button" onClick={() => onToggle(o)}
          className={`text-xs px-2.5 py-1 rounded-full border transition-colors capitalize ${on ? 'text-white border-transparent' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
          style={on ? { background: ORANGE } : {}}>{labelOf ? labelOf(o) : o}</button>
      );
    })}
  </div>
);

const AutoApprovalSettings = ({ tenants, onClose, onSaved }) => {
  const [cfg, setCfg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const res = await axios.get(`${ADMIN_BASE}/viral-requests/auto-approval/config`, auth());
        const c = res.data.config || {};
        setCfg({ enabled: !!c.enabled, offerType: c.offerType || 'auction', criteria: { budgetMin: 0, budgetMax: 0, minTargetReach: 0, allowedPlatforms: [], allowedContentTypes: [], requireMedia: false, requireCaption: false, allowedTenantTypes: [], tenantScope: 'all', tenantAllowlist: [], ...(c.criteria || {}) } });
      } catch (e) { setErr(e.response?.data?.message || 'Could not load settings.'); }
    })();
  }, []);

  const patchC = (v) => setCfg((s) => ({ ...s, criteria: { ...s.criteria, ...v } }));
  const toggleIn = (key, val) => patchC({ [key]: cfg.criteria[key].includes(val) ? cfg.criteria[key].filter((x) => x !== val) : [...cfg.criteria[key], val] });

  const save = async () => {
    setBusy(true); setErr('');
    try {
      const res = await axios.put(`${ADMIN_BASE}/viral-requests/auto-approval/config`, {
        enabled: cfg.enabled, offerType: cfg.offerType, criteria: cfg.criteria,
      }, auth());
      onSaved(res.data.config || cfg);
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to save.');
    } finally { setBusy(false); }
  };

  const numField = (key, label, prefix) => (
    <label className="block space-y-1">
      <span className="text-xs font-bold text-gray-500">{label}</span>
      <div className="flex items-center gap-1">
        {prefix && <span className="text-sm text-gray-400">{prefix}</span>}
        <input type="number" min={0} value={cfg.criteria[key] || ''} onChange={(e) => patchC({ [key]: Math.max(0, Number(e.target.value) || 0) })}
          className={inp} placeholder="0 = no limit" />
      </div>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800 flex items-center gap-2"><Settings className="h-4 w-4 text-gray-400" /> Auto-approval settings</h3>
          <button onClick={onClose}><X className="h-5 w-5 text-gray-400" /></button>
        </div>

        {!cfg ? (
          err ? (
            <div className="space-y-3">
              <p className="text-sm text-red-500">{err}</p>
              <button onClick={onClose} className="h-9 px-4 rounded-lg text-xs font-bold text-gray-500 border border-gray-200">Close</button>
            </div>
          ) : <p className="text-sm text-gray-400">Loading…</p>
        ) : (
          <>
            {err && <p className="text-sm text-red-500">{err}</p>}

            {/* Master toggle */}
            <div className="flex items-start justify-between gap-3 rounded-xl border border-gray-100 bg-gray-50/50 p-3">
              <div>
                <p className="text-sm font-bold text-gray-800">Enable auto-approval</p>
                <p className="text-[11px] text-gray-500 mt-0.5">When ON, pending requests that pass every criterion below are approved & published automatically. When OFF, you approve everything manually.</p>
              </div>
              <Switch checked={cfg.enabled} onChange={(v) => setCfg((s) => ({ ...s, enabled: v }))} />
            </div>

            <div className="space-y-3">
              <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Approve only when a request meets ALL of these</p>
              <p className="text-[11px] text-gray-400 -mt-2">Leave a threshold at 0 or a list empty to not enforce it.</p>

              <div className="grid grid-cols-2 gap-2">
                {numField('budgetMin', 'Min budget', '₹')}
                {numField('budgetMax', 'Max budget', '₹')}
                {numField('minTargetReach', 'Min target reach')}
              </div>

              <div className="space-y-1">
                <span className="text-xs font-bold text-gray-500">Allowed platforms</span>
                <ChipGroup options={PLATFORMS} selected={cfg.criteria.allowedPlatforms} onToggle={(v) => toggleIn('allowedPlatforms', v)} />
              </div>
              <div className="space-y-1">
                <span className="text-xs font-bold text-gray-500">Allowed content types</span>
                <ChipGroup options={ALL_CONTENT_TYPES} selected={cfg.criteria.allowedContentTypes} onToggle={(v) => toggleIn('allowedContentTypes', v)} />
              </div>
              <div className="space-y-1">
                <span className="text-xs font-bold text-gray-500">Allowed client types</span>
                <ChipGroup options={TENANT_TYPES} selected={cfg.criteria.allowedTenantTypes} onToggle={(v) => toggleIn('allowedTenantTypes', v)} />
              </div>

              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-xs font-semibold text-gray-600 cursor-pointer">
                  <input type="checkbox" checked={cfg.criteria.requireMedia} onChange={(e) => patchC({ requireMedia: e.target.checked })} /> Require media attached
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-gray-600 cursor-pointer">
                  <input type="checkbox" checked={cfg.criteria.requireCaption} onChange={(e) => patchC({ requireCaption: e.target.checked })} /> Require a caption
                </label>
              </div>

              <div className="space-y-1.5 rounded-xl border border-gray-100 p-3">
                <span className="text-xs font-bold text-gray-500">Which clients</span>
                <div className="flex gap-3 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="scope" checked={cfg.criteria.tenantScope === 'all'} onChange={() => patchC({ tenantScope: 'all' })} /> All clients</label>
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="scope" checked={cfg.criteria.tenantScope === 'allowlist'} onChange={() => patchC({ tenantScope: 'allowlist' })} /> Only selected tenants</label>
                </div>
                {cfg.criteria.tenantScope === 'allowlist' && (
                  <div className="pt-1 max-h-32 overflow-y-auto space-y-1">
                    {tenants.length === 0 && <p className="text-[11px] text-gray-400">No clients loaded.</p>}
                    {tenants.map((t) => (
                      <label key={t.id} className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                        <input type="checkbox" checked={cfg.criteria.tenantAllowlist.includes(t.id)}
                          onChange={() => toggleIn('tenantAllowlist', t.id)} />
                        {t.name || t.slug} <span className="text-gray-300">· {t.type}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-bold text-gray-500">Auto-approved auction offer type</span>
                <select value={cfg.offerType} onChange={(e) => setCfg((s) => ({ ...s, offerType: e.target.value }))} className={inp}>
                  <option value="auction">Auction (influencers bid)</option>
                  <option value="fixed">Fixed payout (= requested budget)</option>
                </select>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={onClose} className="h-9 px-4 rounded-lg text-xs font-bold text-gray-500 border border-gray-200">Cancel</button>
              <button onClick={save} disabled={busy} className="h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60" style={{ background: ORANGE }}>
                {busy ? 'Saving…' : 'Save settings'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

const CreateRequestModal = ({ tenants, onClose, onCreated }) => {
  const [tenantKey, setTenantKey] = useState('');
  const [form, setForm] = useState({ title: '', description: '', content_type: 'video', target_reach: '', budget: '', location: '', caption: '', hashtags: '', media: [] });
  const [platforms, setPlatforms] = useState([]);
  const [overrides, setOverrides] = useState({});  // { [platform]: { title, content_type, caption, hashtags, media } }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const togglePlatform = (p) => setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  // Key order matters only in that it keeps this payload identical to the tenant form's:
  // both spread the override after `platform`, so both send the same shape.
  const toggleOverride = (p, on) => setOverrides((o) => {
    const next = { ...o };
    if (on) next[p] = { title: '', content_type: typesFor(p)[0], caption: '', hashtags: '', media: [] };
    else delete next[p];
    return next;
  });

  const submit = async () => {
    if (!tenantKey) { setErr('Pick a client.'); return; }
    if (!form.title.trim()) { setErr('Title is required.'); return; }
    // A campaign with no platform cannot be delivered or measured: deliverables fall back
    // to one post per platform (max(1, platforms.length) — see services/deliverables.js),
    // the portal's profile match has nothing to match on, and the auto-approval platform
    // rule fails an empty list by design. Refuse it at the source.
    if (!platforms.length) { setErr('Pick at least one platform — a campaign with none cannot be assigned or measured.'); return; }
    const [type, id] = tenantKey.split(':');
    setBusy(true); setErr('');
    try {
      await axios.post(`${ADMIN_BASE}/viral-requests/${type}/${id}/create`, {
        title: form.title.trim(),
        description: form.description.trim(),
        content_type: form.content_type,
        target_platforms: platforms,
        target_reach: Number(form.target_reach) || undefined,
        budget: Number(form.budget) || undefined,
        location: form.location.trim() || undefined,
        caption: form.caption.trim(),
        hashtags: form.hashtags,
        media: form.media,
        // Per-platform overrides (only the platforms the admin chose to customize).
        // Byte-for-byte the tenant form's shape — { platform, title, content_type,
        // caption, hashtags, media } with hashtags still a raw string, which
        // viralCreative.buildCreative accepts as string OR array. Both paths hit the
        // same sanitizer, so neither can drift into storing something the other cannot.
        platform_content: platforms.filter((p) => overrides[p]).map((p) => ({ platform: p, ...overrides[p] })),
      }, auth());
      onCreated();
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to create request.');
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Create viral request for a client</h3>
          <button onClick={onClose}><X className="h-5 w-5 text-gray-400" /></button>
        </div>
        <p className="text-xs text-gray-400">The request lands in the client's own app as <b>pending</b> — then you approve it here like any other.</p>
        {err && <p className="text-sm text-red-500">{err}</p>}

        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Client</span>
          <select value={tenantKey} onChange={(e) => setTenantKey(e.target.value)} className={inp}>
            <option value="">Select a client…</option>
            {tenants.map((t) => <option key={`${t.type}:${t.id}`} value={`${t.type}:${t.id}`}>{(t.name || t.slug)} — {t.type}</option>)}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Title</span>
          <input value={form.title} onChange={(e) => set('title', e.target.value)} className={inp} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Brief / context</span>
          <textarea value={form.description} onChange={(e) => set('description', e.target.value)} rows={2} className={inp} />
        </label>
        {/* Shared creative — used for every platform by default (mirrors the tenant form) */}
        <div className="border border-gray-100 rounded-xl p-3 bg-gray-50/40">
          <p className="text-xs font-bold text-gray-600 mb-2">Creative <span className="font-normal text-gray-400">— used for every platform by default</span></p>
          <PlatformCreative
            value={{ content_type: form.content_type, caption: form.caption, hashtags: form.hashtags, media: form.media }}
            onChange={(v) => setForm((f) => ({ ...f, ...v }))}
          />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label className="block space-y-1">
            <span className="text-xs font-bold text-gray-500">Location</span>
            <input value={form.location} onChange={(e) => set('location', e.target.value)} className={inp} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-bold text-gray-500">Target reach</span>
            <input type="number" min={0} value={form.target_reach} onChange={(e) => set('target_reach', e.target.value)} className={inp} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-bold text-gray-500">Budget (₹)</span>
            <input type="number" min={0} value={form.budget} onChange={(e) => set('budget', e.target.value)} className={inp} />
          </label>
        </div>
        <div className="space-y-1">
          <span className="text-xs font-bold text-gray-500">Platforms</span>
          <div className="flex flex-wrap gap-1.5">
            {PLATFORMS.map((p) => (
              <button key={p} type="button" onClick={() => togglePlatform(p)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${platforms.includes(p) ? 'text-white border-transparent' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                style={platforms.includes(p) ? { background: ORANGE } : {}}>{p}</button>
            ))}
          </div>
        </div>

        {/* Per-platform overrides — same as the tenant form. Toggle a platform to give
            it its own title / format / caption / media; otherwise it uses the creative
            above. Only SELECTED platforms appear: an override for a platform nobody is
            posting to is copy that can never ship. */}
        {platforms.length > 0 && (
          <div className="space-y-2">
            <span className="text-xs font-bold text-gray-500">Platform-specific content <span className="font-normal text-gray-400">(optional)</span></span>
            <p className="text-[11px] text-gray-400">Toggle a platform to give it its own title, format, caption and media. Otherwise it uses the creative above.</p>
            {platforms.map((p) => {
              const on = !!overrides[p];
              return (
                <div key={p} className="border border-gray-100 rounded-xl p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-gray-700">{p}</span>
                    <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer">
                      <input type="checkbox" checked={on} onChange={(e) => toggleOverride(p, e.target.checked)} /> Customize
                    </label>
                  </div>
                  {on && (
                    <div className="mt-3">
                      <PlatformCreative platform={p} value={overrides[p]} onChange={(v) => setOverrides((o) => ({ ...o, [p]: v }))} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="h-9 px-4 rounded-lg text-xs font-bold text-gray-500 border border-gray-200">Cancel</button>
          <button onClick={submit} disabled={busy} className="h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60" style={{ background: ORANGE }}>
            {busy ? 'Creating…' : 'Create request'}
          </button>
        </div>
      </div>
    </div>
  );
};

const inp = 'w-full h-9 px-2 text-sm border border-gray-100 rounded-lg bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';

export default ViralRequests;