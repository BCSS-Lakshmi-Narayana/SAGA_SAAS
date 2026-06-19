import React, { useEffect, useRef, useState } from 'react';
import { Plus, Upload, Send, Trash2, Gavel, X, Award, FileText } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';

const ORANGE = '#E05F27';
const STATUS_CLS = {
  Draft: 'bg-gray-100 text-gray-500',
  Published: 'bg-blue-50 text-blue-700',
  Awarded: 'bg-green-50 text-green-700',
  Completed: 'bg-purple-50 text-purple-700',
  Cancelled: 'bg-red-50 text-red-600',
};

const Campaigns = () => {
  const [campaigns, setCampaigns] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [bidsFor, setBidsFor] = useState(null);

  const loadCampaigns = async () => {
    const res = await axios.get(`${ADMIN_BASE}/campaigns`, auth());
    setCampaigns(res.data.campaigns || []);
  };
  const loadTenants = async () => {
    const res = await axios.get(`${API_URL}/api/tenants`, auth());
    const t = res.data.tenants || {};
    const flat = [...(t.political || []).map((x) => ({ ...x, type: 'political' })),
                  ...(t.police || []).map((x) => ({ ...x, type: 'police' }))];
    setTenants(flat);
  };

  useEffect(() => {
    (async () => {
      setLoading(true);
      try { await Promise.all([loadCampaigns(), loadTenants()]); } finally { setLoading(false); }
    })();
  }, []);

  const publish = async (id) => { await axios.put(`${ADMIN_BASE}/campaigns/${id}/publish`, {}, auth()); loadCampaigns(); };
  const remove = async (id) => {
    if (!window.confirm('Delete this campaign and all its bids/assignments/posts?')) return;
    await axios.delete(`${ADMIN_BASE}/campaigns/${id}`, auth()); loadCampaigns();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex justify-end">
        <button onClick={() => setCreating(true)}
          className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> New auction
        </button>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !campaigns.length ? <div className="text-gray-400 text-sm">No campaigns yet. Create an auction for a client.</div>
        : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {campaigns.map((c) => (
              <CampaignCard key={c._id} c={c} onPublish={publish} onDelete={remove}
                onUploaded={loadCampaigns} onViewBids={() => setBidsFor(c)} />
            ))}
          </div>
        )}

      {creating && (
        <CreateModal tenants={tenants} onClose={() => setCreating(false)}
          onDone={() => { setCreating(false); loadCampaigns(); }} />
      )}
      {bidsFor && (
        <BidsModal campaign={bidsFor} onClose={() => setBidsFor(null)}
          onAwarded={() => { loadCampaigns(); }} />
      )}
    </div>
  );
};

const CampaignCard = ({ c, onPublish, onDelete, onUploaded, onViewBids }) => {
  const fileRef = useRef();
  const [uploading, setUploading] = useState(false);

  const upload = async (e) => {
    const files = e.target.files;
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      await axios.post(`${ADMIN_BASE}/campaigns/${c._id}/assets`, fd, {
        headers: { ...auth().headers, 'Content-Type': 'multipart/form-data' },
      });
      onUploaded();
    } finally { setUploading(false); }
  };

  const removeAsset = async (url) => {
    if (!window.confirm('Remove this content from the campaign?')) return;
    // axios DELETE with a body needs the `data` option.
    await axios.delete(`${ADMIN_BASE}/campaigns/${c._id}/assets`, { ...auth(), data: { url } });
    onUploaded();
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-start justify-between">
        <div>
          <h3 className="font-bold text-gray-800">{c.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">
            {c.tenantName || c.tenantId} · <span className="capitalize">{c.tenantType}</span> · {c.mediaType}
            {' · '}{c.offerType === 'fixed' ? `Fixed ₹${Number(c.fixedAmount || 0).toLocaleString()}` : 'Auction'}
            {c.targetReach > 0 && ` · ${Number(c.targetReach).toLocaleString()} reach`}
          </p>
        </div>
        <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[c.status]}`}>{c.status}</span>
      </div>
      {c.description && <p className="text-sm text-gray-600 mt-2">{c.description}</p>}

      <div className="flex flex-wrap gap-2 mt-2">
        {(c.platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      {(c.assets || []).length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {c.assets.map((a, i) => (
            <span key={i} className="text-xs font-medium pl-2 pr-1 py-1 rounded bg-blue-50 text-blue-700 flex items-center gap-1">
              <a href={`${API_URL}${a.url}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline">
                <FileText className="h-3 w-3" /> {a.originalName || a.type}
              </a>
              <button onClick={() => removeAsset(a.url)} title="Remove content"
                className="ml-0.5 text-blue-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}

      <p className="text-xs text-gray-400 mt-3">{c.bidCount} bids · {c.assignmentCount} awarded</p>

      <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-gray-50">
        <input ref={fileRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={upload} />
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-50 disabled:opacity-50">
          <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : 'Content'}
        </button>
        {c.status === 'Draft' && (
          <button onClick={() => onPublish(c._id)}
            className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
            <Send className="h-4 w-4" /> Publish
          </button>
        )}
        <button onClick={onViewBids}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-blue-700 border border-blue-200 hover:bg-blue-50">
          <Gavel className="h-4 w-4" /> Bids ({c.bidCount})
        </button>
        <button onClick={() => onDelete(c._id)}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
          <Trash2 className="h-4 w-4" /> Delete
        </button>
      </div>
    </div>
  );
};

const CreateModal = ({ tenants, onClose, onDone }) => {
  const [form, setForm] = useState({
    tenantKey: '', title: '', description: '', mediaType: 'topic',
    platforms: '', budgetMax: '', deadline: '',
    offerType: 'auction', fixedAmount: '', targetReach: '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    const tenant = tenants.find((t) => `${t.type}:${t.id}` === form.tenantKey);
    if (!tenant) { setErr('Please select a client tenant.'); return; }
    setSaving(true); setErr('');
    try {
      await axios.post(`${ADMIN_BASE}/campaigns`, {
        tenantId: tenant.id, tenantType: tenant.type, tenantName: tenant.name || tenant.slug,
        title: form.title, description: form.description, mediaType: form.mediaType,
        platforms: form.platforms.split(',').map((s) => s.trim()).filter(Boolean),
        budgetMax: form.budgetMax, deadline: form.deadline || undefined,
        offerType: form.offerType, fixedAmount: form.fixedAmount, targetReach: form.targetReach,
      }, auth());
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to create campaign.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit} className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">New auction campaign</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        <Field label="Client tenant">
          <select value={form.tenantKey} onChange={(e) => setForm({ ...form, tenantKey: e.target.value })} required className={inputCls}>
            <option value="">Select a client…</option>
            {tenants.map((t) => (
              <option key={`${t.type}:${t.id}`} value={`${t.type}:${t.id}`}>
                {(t.name || t.slug || t.id)} — {t.type}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title"><input className={inputCls} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required /></Field>
        <Field label="Description">
          <textarea rows={3} className={inputCls + ' h-auto py-2'} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Media type">
            <select className={inputCls} value={form.mediaType} onChange={(e) => setForm({ ...form, mediaType: e.target.value })}>
              <option value="topic">Topic</option><option value="image">Image</option><option value="video">Video</option>
            </select>
          </Field>
          <Field label="Budget max (₹)"><input type="number" min={0} className={inputCls} value={form.budgetMax} onChange={(e) => setForm({ ...form, budgetMax: e.target.value })} /></Field>
        </div>
        <Field label="Platforms (comma separated)"><input className={inputCls} placeholder="Instagram, X, YouTube" value={form.platforms} onChange={(e) => setForm({ ...form, platforms: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Offer type">
            <select className={inputCls} value={form.offerType} onChange={(e) => setForm({ ...form, offerType: e.target.value })}>
              <option value="auction">Auction (bids)</option><option value="fixed">Fixed price</option>
            </select>
          </Field>
          {form.offerType === 'fixed'
            ? <Field label="Fixed payout (₹)"><input type="number" min={0} className={inputCls} value={form.fixedAmount} onChange={(e) => setForm({ ...form, fixedAmount: e.target.value })} /></Field>
            : <Field label="Target reach"><input type="number" min={0} className={inputCls} value={form.targetReach} onChange={(e) => setForm({ ...form, targetReach: e.target.value })} /></Field>}
        </div>
        {form.offerType === 'fixed' && (
          <Field label="Target reach"><input type="number" min={0} className={inputCls} value={form.targetReach} onChange={(e) => setForm({ ...form, targetReach: e.target.value })} /></Field>
        )}
        <Field label="Deadline"><input type="date" className={inputCls} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></Field>

        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white disabled:opacity-60" style={{ background: ORANGE }}>
          {saving ? 'Creating…' : 'Create as Draft'}
        </button>
        <p className="text-center text-xs text-gray-400">You can upload content and publish after creating.</p>
      </form>
    </div>
  );
};

const BidsModal = ({ campaign, onClose, onAwarded }) => {
  const [bids, setBids] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const res = await axios.get(`${ADMIN_BASE}/campaigns/${campaign._id}/bids`, auth());
    setBids(res.data.bids || []);
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const award = async (bidId) => {
    if (!window.confirm('Award this bid? This creates an assignment for the influencer.')) return;
    await axios.post(`${ADMIN_BASE}/bids/${bidId}/award`, {}, auth());
    await load();
    onAwarded();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="font-bold text-gray-800">Bids — {campaign.title}</h3>
            <p className="text-xs text-gray-400">Amounts & declared reach are admin-only</p>
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        {loading ? <p className="text-gray-400 text-sm">Loading…</p>
          : !bids.length ? <p className="text-gray-400 text-sm">No bids yet.</p>
          : (
            <div className="space-y-2">
              {bids.map((b) => {
                const inf = b.influencerId || {};
                return (
                  <div key={b._id} className="flex items-center justify-between gap-4 p-3 rounded-xl border border-gray-100">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-800 text-sm truncate">{inf.name || inf.email}</p>
                      <p className="text-xs text-gray-400">{[inf.niche, inf.location].filter(Boolean).join(' · ')}</p>
                      <p className="text-[11px] text-gray-500 mt-1">
                        Declared: {Number(b.declaredFollowers).toLocaleString()} followers · {b.declaredLikes} likes · {b.declaredComments} comments
                      </p>
                      {b.note && <p className="text-xs text-gray-500 mt-0.5 italic">“{b.note}”</p>}
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="font-bold text-gray-800">₹{Number(b.amount).toLocaleString()}</p>
                      {b.status === 'Awarded'
                        ? <span className="text-[10px] font-bold uppercase text-green-700">Awarded</span>
                        : b.status === 'Active'
                          ? <button onClick={() => award(b._id)} className="mt-1 flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
                              <Award className="h-3.5 w-3.5" /> Award
                            </button>
                          : <span className="text-[10px] font-bold uppercase text-gray-400">{b.status}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </div>
    </div>
  );
};

const inputCls = 'w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default Campaigns;
