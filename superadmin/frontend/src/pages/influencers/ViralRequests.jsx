import React, { useEffect, useRef, useState } from 'react';
import { Megaphone, Check, X, MapPin, Target, IndianRupee, Rocket, Plus, Clock, User, Video, Music, FileText, Link as LinkIcon, Upload, Trash2, Settings, ShieldCheck, ShieldAlert, Zap } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';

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
  useEffect(() => { loadTenants(); }, []);

  // When auto-approval is ON, sweep once per page-open (or when it's just been enabled).
  // Toggling it off resets the guard so re-enabling sweeps again.
  useEffect(() => {
    if (autoMeta.enabled && !ranRef.current) { ranRef.current = true; runAuto(); }
    if (!autoMeta.enabled) { ranRef.current = false; }
    /* eslint-disable-next-line */
  }, [autoMeta.enabled]);

  const reject = async (r) => {
    const reason = window.prompt('Rejection reason (optional):') || '';
    await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/reject`, { reason }, auth());
    load();
  };

  // Client-side tenant + pass/fail filtering (evaluation is precomputed per request).
  const visible = requests.filter((r) => {
    if (tenantFilter !== 'all' && r.tenant_id !== tenantFilter) return false;
    if (evalFilter === 'pass' && r.evaluation?.result !== 'pass') return false;
    if (evalFilter === 'fail' && r.evaluation?.result !== 'fail') return false;
    return true;
  });

  return (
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
            <option value="all">All tenants</option>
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
              <RequestCard key={`${r.type}:${r.id}`} r={r} onReject={() => reject(r)} onApproved={load} />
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

const RequestCard = ({ r, onReject, onApproved }) => {
  const [budget, setBudget] = useState(r.approved_budget ?? r.budget ?? '');
  const [offerType, setOfferType] = useState(r.offer_type || 'auction');
  const [fixedAmount, setFixedAmount] = useState(r.fixed_amount ?? '');
  const [busy, setBusy] = useState(false);
  const isPending = r.status === 'pending';

  const approve = async () => {
    if (!window.confirm('Approve and publish this as an influencer auction?')) return;
    setBusy(true);
    try {
      await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/approve`, {
        tenant_id: r.tenant_id, tenant_name: r.tenant_name, title: r.title, description: r.description,
        content_type: r.content_type, target_platforms: r.target_platforms, target_reach: r.target_reach,
        deadline: r.deadline, budgetMax: budget, offerType, fixedAmount,
        media: r.media, caption: r.caption, hashtags: r.hashtags,   // carry the creative to the auction
      }, auth());
      onApproved();
    } finally { setBusy(false); }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-gray-800">{r.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">{r.tenant_name || r.tenant_id} · <span className="capitalize">{r.type}</span> · {r.content_type || 'topic'}</p>
        </div>
        <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[r.status] || ''}`}>{r.status === 'open' ? 'In auction' : r.status}</span>
      </div>
      {/* Auto-approval evaluation — shown whenever criteria are configured, so admins
          see what would (not) auto-approve even while the feature is off. */}
      {r.status === 'pending' && <EvalBadge evaluation={r.evaluation} />}
      {r.description && <p className="text-sm text-gray-600 mt-2">{r.description}</p>}
      {r.caption && <p className="text-sm text-gray-700 mt-2 bg-gray-50 rounded-lg p-2"><span className="font-semibold">Caption: </span>{r.caption}</p>}
      {Array.isArray(r.media) && r.media.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-2">{r.media.map((m, i) => <MediaThumb key={i} m={m} />)}</div>
      )}
      {Array.isArray(r.hashtags) && r.hashtags.length > 0 && (
        <p className="text-xs text-orange-600 mt-1.5">{r.hashtags.map((h) => `#${h}`).join(' ')}</p>
      )}
      {Array.isArray(r.platform_content) && r.platform_content.length > 0 && (
        <div className="mt-2 space-y-1">
          {r.platform_content.map((pc, i) => (
            <details key={i} className="text-xs text-gray-500 bg-gray-50 rounded-lg px-2 py-1">
              <summary className="cursor-pointer font-semibold text-gray-600">{pc.platform} · {pc.content_type || '—'}</summary>
              {pc.caption && <p className="mt-1 text-gray-600">{pc.caption}</p>}
              {Array.isArray(pc.media) && pc.media.length > 0 && <div className="flex flex-wrap gap-2 mt-1">{pc.media.map((m, j) => <MediaThumb key={j} m={m} />)}</div>}
              {Array.isArray(pc.hashtags) && pc.hashtags.length > 0 && <p className="text-orange-600 mt-1">{pc.hashtags.map((h) => `#${h}`).join(' ')}</p>}
            </details>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        {(r.target_platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-gray-500">
        {r.budget != null && <span className="flex items-center gap-1"><IndianRupee className="h-3 w-3" /> Requested ₹{Number(r.budget).toLocaleString()}</span>}
        {r.target_reach != null && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> {Number(r.target_reach).toLocaleString()} reach</span>}
        {r.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.location}</span>}
      </div>

      {isPending ? (
        <div className="mt-4 pt-4 border-t border-gray-50 space-y-3">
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
          </div>
          <div className="flex gap-2">
            <button onClick={approve} disabled={busy}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60" style={{ background: ORANGE }}>
              <Rocket className="h-4 w-4" /> {busy ? 'Publishing…' : 'Approve → auction'}
            </button>
            <button onClick={onReject} disabled={busy}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
              <X className="h-4 w-4" /> Reject
            </button>
          </div>
        </div>
      ) : r.status === 'open' ? (
        <p className="mt-3 pt-3 border-t border-gray-50 text-xs text-green-600 flex items-center gap-1">
          <Check className="h-3.5 w-3.5" /> Approved · running as an auction{r.approved_budget ? ` (₹${Number(r.approved_budget).toLocaleString()}, ${r.offer_type})` : ''}
        </p>
      ) : r.status === 'rejected' && r.rejection_reason ? (
        <p className="mt-3 pt-3 border-t border-gray-50 text-xs text-red-500">Reason: {r.rejection_reason}</p>
      ) : null}

      {/* ── Audit / tracking ── */}
      <div className="mt-3 pt-3 border-t border-gray-50 space-y-1 text-[11px] text-gray-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="flex items-center gap-1"><User className="h-3 w-3" /> Created by <span className="font-semibold text-gray-600">{r.created_by || r.requested_by || '—'}</span></span>
          <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 uppercase text-[9px]">{r.created_by_role || 'tenant'}</span>
          {r.created_at && <span className="flex items-center gap-0.5"><Clock className="h-3 w-3" /> {fmt(r.created_at)}</span>}
        </div>
        {r.approved_by && <div className="text-green-600 flex items-center gap-1"><Check className="h-3 w-3" /> Approved by <span className="font-semibold">{r.approved_by}</span>{r.approved_at ? ` · ${fmt(r.approved_at)}` : ''}</div>}
        {r.rejected_by && <div className="text-red-500 flex items-center gap-1"><X className="h-3 w-3" /> Rejected by <span className="font-semibold">{r.rejected_by}</span>{r.rejected_at ? ` · ${fmt(r.rejected_at)}` : ''}</div>}
        {Array.isArray(r.history) && r.history.length > 0 && <HistoryTimeline history={r.history} />}
      </div>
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
const CONTENT_TYPES = ['post', 'video', 'reel', 'story'];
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

// One creative block (content type + caption + hashtags + media). Used for the shared
// creative and, per platform, for the optional overrides — same as the tenant form.
const PlatformCreative = ({ value, onChange }) => {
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
      <label className="block space-y-1">
        <span className="text-xs font-bold text-gray-500">Content type</span>
        <select value={value.content_type || 'post'} onChange={(e) => patch({ content_type: e.target.value })} className={inp}>
          {CONTENT_TYPES.map((c) => <option key={c} value={c}>{c}</option>)}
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
                <span className="text-xs font-bold text-gray-500">Allowed tenant types</span>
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
                <span className="text-xs font-bold text-gray-500">Which tenants</span>
                <div className="flex gap-3 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="scope" checked={cfg.criteria.tenantScope === 'all'} onChange={() => patchC({ tenantScope: 'all' })} /> All tenants</label>
                  <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="scope" checked={cfg.criteria.tenantScope === 'allowlist'} onChange={() => patchC({ tenantScope: 'allowlist' })} /> Only selected tenants</label>
                </div>
                {cfg.criteria.tenantScope === 'allowlist' && (
                  <div className="pt-1 max-h-32 overflow-y-auto space-y-1">
                    {tenants.length === 0 && <p className="text-[11px] text-gray-400">No tenants loaded.</p>}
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
  const [overrides, setOverrides] = useState({});  // { [platform]: { content_type, caption, hashtags, media } }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const togglePlatform = (p) => setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  const toggleOverride = (p, on) => setOverrides((o) => {
    const next = { ...o };
    if (on) next[p] = { content_type: 'post', caption: '', hashtags: '', media: [] };
    else delete next[p];
    return next;
  });

  const submit = async () => {
    if (!tenantKey) { setErr('Pick a tenant.'); return; }
    if (!form.title.trim()) { setErr('Title is required.'); return; }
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
          <h3 className="font-bold text-gray-800">Create viral request for a tenant</h3>
          <button onClick={onClose}><X className="h-5 w-5 text-gray-400" /></button>
        </div>
        <p className="text-xs text-gray-400">The request lands in the tenant's saga as <b>pending</b> — then you approve it here like any other.</p>
        {err && <p className="text-sm text-red-500">{err}</p>}

        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Tenant</span>
          <select value={tenantKey} onChange={(e) => setTenantKey(e.target.value)} className={inp}>
            <option value="">Select a tenant…</option>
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
            it its own format / caption / media; otherwise it uses the creative above. */}
        {platforms.length > 0 && (
          <div className="space-y-2">
            <span className="text-xs font-bold text-gray-500">Platform-specific content <span className="font-normal text-gray-400">(optional)</span></span>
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
                      <PlatformCreative value={overrides[p]} onChange={(v) => setOverrides((o) => ({ ...o, [p]: v }))} />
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
