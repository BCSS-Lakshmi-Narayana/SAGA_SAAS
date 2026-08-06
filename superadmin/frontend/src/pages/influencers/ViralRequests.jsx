import React, { useEffect, useState } from 'react';
import { Megaphone, Check, X, MapPin, Target, IndianRupee, Rocket, Plus, Clock, User, Video, Music, FileText, Link as LinkIcon, Upload, Trash2 } from 'lucide-react';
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

const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

const ViralRequests = () => {
  const [requests, setRequests] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [tenants, setTenants] = useState([]);
  const [showCreate, setShowCreate] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${ADMIN_BASE}/viral-requests`, { ...auth(), params: { status: filter === 'all' ? undefined : filter } });
      setRequests(res.data.requests || []);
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

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);
  useEffect(() => { loadTenants(); }, []);

  const reject = async (r) => {
    const reason = window.prompt('Rejection reason (optional):') || '';
    await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/reject`, { reason }, auth());
    load();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition ${filter === f ? 'text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              style={filter === f ? { background: ORANGE } : {}}>{f === 'open' ? 'In auction' : f}</button>
          ))}
        </div>
        <button onClick={() => setShowCreate(true)}
          className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> Create request
        </button>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !requests.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Megaphone className="h-10 w-10 mb-2" /><p className="text-sm">No requests in “{filter}”.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {requests.map((r) => (
              <RequestCard key={`${r.type}:${r.id}`} r={r} onReject={() => reject(r)} onApproved={load} />
            ))}
          </div>
        )}

      {showCreate && (
        <CreateRequestModal tenants={tenants} onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); load(); }} />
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

const CreateRequestModal = ({ tenants, onClose, onCreated }) => {
  const [tenantKey, setTenantKey] = useState('');
  const [form, setForm] = useState({ title: '', description: '', content_type: 'video', target_reach: '', budget: '', location: '', caption: '', hashtags: '' });
  const [platforms, setPlatforms] = useState([]);
  const [media, setMedia] = useState([]);          // [{ url, kind, name }]
  const [urlDraft, setUrlDraft] = useState('');
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const togglePlatform = (p) => setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  // Upload picked files to the super-admin backend → absolute URLs (same media shape
  // the tenant form produces), so the creative shows everywhere it's later rendered.
  const MAX_MB = 200;
  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const tooBig = files.find((f) => f.size > MAX_MB * 1024 * 1024);
    if (tooBig) { setUpErr(`"${tooBig.name}" is ${(tooBig.size / 1048576).toFixed(0)}MB — max ${MAX_MB}MB. Compress it or paste a URL instead.`); return; }
    setUploading(true); setUpErr('');
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append('files', f));
      const res = await axios.post(`${ADMIN_BASE}/viral-requests/upload`, fd, {
        ...auth(), headers: { ...auth().headers, 'Content-Type': 'multipart/form-data' }, timeout: 600000,
      });
      setMedia((prev) => [...prev, ...(res.data?.uploads || [])]);
    } catch (e) {
      setUpErr(e.response?.data?.message || (e.code === 'ECONNABORTED' ? 'Upload timed out — try a smaller file or paste a URL.' : 'Upload failed — you can paste a URL instead.'));
    } finally { setUploading(false); }
  };
  const addUrl = () => {
    const u = urlDraft.trim();
    if (!u) return;
    const kind = /\.(mp4|mov|webm|mkv)$/i.test(u) ? 'video' : /\.(mp3|wav|ogg|m4a)$/i.test(u) ? 'audio' : /\.(png|jpe?g|gif|webp|svg)$/i.test(u) ? 'image' : 'link';
    setMedia((prev) => [...prev, { url: u, kind, name: u }]);
    setUrlDraft('');
  };
  const removeMedia = (i) => setMedia((prev) => prev.filter((_, idx) => idx !== i));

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
        media,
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
        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Caption / post text</span>
          <textarea value={form.caption} onChange={(e) => set('caption', e.target.value)} rows={2} className={inp} placeholder="The exact copy the influencer should post…" />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-bold text-gray-500">Hashtags</span>
          <TagsInput value={form.hashtags} onChange={(v) => set('hashtags', v)} placeholder="#campaign #topic — Enter or comma to add" />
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
        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-1">
            <span className="text-xs font-bold text-gray-500">Content type</span>
            <select value={form.content_type} onChange={(e) => set('content_type', e.target.value)} className={inp}>
              {['post', 'video', 'reel', 'story'].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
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
