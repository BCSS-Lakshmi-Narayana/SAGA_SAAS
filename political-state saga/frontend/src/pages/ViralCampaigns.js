import React, { useEffect, useState } from 'react';
import {
  Megaphone, Plus, X, MapPin, Target, IndianRupee, Calendar,
} from 'lucide-react';
import api from '../lib/api';
import { useRbac } from '../contexts/RbacContext';
import { useRegisterRefresh } from '../components/PageRefresh';
// Shared with the AI Suggestions flow so both raise identical requests — see
// components/viral/creative.jsx.
import {
  PLATFORMS, CONTENT_TYPES_BY_PLATFORM, todayStr,
  inp, Field, CreativeEditor, MediaThumb, PlatformBreakdown,
} from '../components/viral/creative';

const STATUS_BADGE = {
  pending: 'bg-amber-100 text-amber-700',
  open: 'bg-blue-100 text-blue-700',
  assigned: 'bg-indigo-100 text-indigo-700',
  in_progress: 'bg-indigo-100 text-indigo-700',
  completed: 'bg-green-100 text-green-700',
  rejected: 'bg-red-100 text-red-600',
  cancelled: 'bg-gray-100 text-gray-500',
};
const STATUS_LABEL = {
  pending: 'Pending review', open: 'In auction', assigned: 'Assigned',
  in_progress: 'In progress', completed: 'Completed', rejected: 'Rejected', cancelled: 'Cancelled',
};

const ViralCampaigns = () => {
  const { hasFeatureAccess } = useRbac();
  const canRaiseRequest = hasFeatureAccess('/viral-campaigns', 'raise_request');
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get('/viral-campaigns', { params: { status: 'all' } });
      setRequests(Array.isArray(res.data) ? res.data : []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // The whole screen is this one request. It always asks for status: 'all' and
  // nothing narrows it afterwards, so the loader closes over no page state.
  useRegisterRefresh(load, []);

  const cancel = async (id) => {
    if (!window.confirm('Cancel this request?')) return;
    await api.put(`/viral-campaigns/${id}/cancel`);
    load();
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-lg bg-orange-50 flex items-center justify-center">
            <Megaphone className="h-5 w-5 text-orange-600" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-800">Viral Campaign</h1>
            <p className="text-sm text-gray-500">Request a topic, image, video or audio to be trended on social media.</p>
          </div>
        </div>
        {canRaiseRequest && (
          <button onClick={() => setShowForm(true)}
            className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 flex items-center gap-2">
            <Plus className="h-4 w-4" /> Raise request
          </button>
        )}
      </div>

      {loading ? <p className="text-gray-400 text-sm">Loading…</p>
        : !requests.length ? (
          <div className="text-center py-16 text-gray-300">
            <Megaphone className="h-10 w-10 mx-auto mb-2" />
            <p className="text-sm">No requests yet. Raise your first viral-campaign request.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {requests.map((r) => (
              <div key={r.id} className="bg-white rounded-xl border border-gray-100 p-5 shadow-sm">
                <div className="flex items-start justify-between">
                  <h3 className="font-bold text-gray-800">{r.title}</h3>
                  <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_BADGE[r.status] || ''}`}>
                    {STATUS_LABEL[r.status] || r.status}
                  </span>
                </div>
                {/* pre-line: AI-generated briefs are multi-line (objective / copy / talking points). */}
                {r.description && <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">{r.description}</p>}
                {r.caption && <p className="text-sm text-gray-700 mt-2 bg-gray-50 rounded-lg p-2"><span className="font-semibold">Caption: </span>{r.caption}</p>}
                {Array.isArray(r.media) && r.media.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">{r.media.map((m, i) => <MediaThumb key={i} m={m} />)}</div>
                )}
                {Array.isArray(r.hashtags) && r.hashtags.length > 0 && (
                  <p className="text-xs text-orange-600 mt-1.5">{r.hashtags.map((h) => `#${h}`).join(' ')}</p>
                )}
                <div className="flex flex-wrap gap-2 mt-2">
                  {(r.target_platforms || []).map((p) => (
                    <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
                  ))}
                </div>
                <PlatformBreakdown
                  platforms={r.target_platforms}
                  shared={{ title: r.title, content_type: r.content_type, caption: r.caption, hashtags: r.hashtags, media: r.media }}
                  overrides={r.platform_content}
                />
                <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-gray-500">
                  {r.budget != null && <span className="flex items-center gap-1"><IndianRupee className="h-3 w-3" /> Requested ₹{Number(r.budget).toLocaleString()}</span>}
                  {r.target_reach != null && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> {Number(r.target_reach).toLocaleString()} reach</span>}
                  {r.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.location}</span>}
                  {r.deadline && <span className="flex items-center gap-1"><Calendar className="h-3 w-3" /> {new Date(r.deadline).toLocaleDateString()}</span>}
                </div>
                {r.status === 'rejected' && r.rejection_reason && (
                  <p className="text-xs text-red-500 mt-2">Reason: {r.rejection_reason}</p>
                )}
                {r.status === 'open' && (
                  <p className="text-xs text-blue-600 mt-2">Approved by admin · now running as an auction.</p>
                )}
                {r.results && (r.results.posts || r.results.reach || r.results.likes || r.results.comments) ? (
                  <div className="mt-3 pt-3 border-t border-gray-50">
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Results so far</p>
                    <div className="grid grid-cols-4 gap-2 text-center">
                      <Metric label="Posts" value={r.results.posts} />
                      <Metric label="Reach" value={r.results.reach} />
                      <Metric label="Likes" value={r.results.likes} />
                      <Metric label="Comments" value={r.results.comments} />
                    </div>
                  </div>
                ) : null}
                {r.status === 'pending' && (
                  <button onClick={() => cancel(r.id)} className="mt-3 text-xs font-semibold text-red-500 hover:underline">Cancel request</button>
                )}
              </div>
            ))}
          </div>
        )}

      {showForm && <RequestModal onClose={() => setShowForm(false)} onDone={() => { setShowForm(false); load(); }} />}
    </div>
  );
};

const RequestModal = ({ onClose, onDone }) => {
  const [form, setForm] = useState({
    title: '', description: '', target_platforms: [],
    target_reach: '', budget: '', location: '', deadline: '',
    // shared creative:
    content_type: 'post', caption: '', hashtags: '', media: [],
  });
  const [overrides, setOverrides] = useState({}); // { [platform]: { content_type, caption, hashtags, media } }
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const togglePlatform = (p) => setForm((f) => ({
    ...f,
    target_platforms: f.target_platforms.includes(p)
      ? f.target_platforms.filter((x) => x !== p)
      : [...f.target_platforms, p],
  }));

  const toggleOverride = (p, on) => setOverrides((o) => {
    const next = { ...o };
    if (on) next[p] = { title: '', content_type: (CONTENT_TYPES_BY_PLATFORM[p] || ['post'])[0], caption: '', hashtags: '', media: [] };
    else delete next[p];
    return next;
  });

  const submit = async (e) => {
    e.preventDefault();
    // Deadline can't be in the past — a campaign that hasn't launched can't be due yesterday.
    if (form.deadline && form.deadline < todayStr()) {
      setErr('Deadline cannot be in the past — pick today or a future date.');
      return;
    }
    // Without a platform there is nothing to brief an influencer with: the number of posts
    // owed defaults to one per platform, so an empty list means nobody can be told where to
    // post and nothing can be counted as delivered. The backend refuses it too.
    if (!form.target_platforms.length) {
      setErr('Select at least one platform — we need to know where this should be posted.');
      return;
    }
    setSaving(true); setErr('');
    try {
      const payload = {
        title: form.title,
        description: form.description,
        target_platforms: form.target_platforms,
        target_reach: form.target_reach,
        budget: form.budget,
        location: form.location,
        deadline: form.deadline,
        content_type: form.content_type,
        caption: form.caption,
        hashtags: form.hashtags,   // string; backend splits into an array
        media: form.media,
        platform_content: form.target_platforms
          .filter((p) => overrides[p])
          .map((p) => ({ platform: p, ...overrides[p] })),
      };
      await api.post('/viral-campaigns', payload);
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to submit request.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Raise a viral-campaign request</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        <Field label="Title"><input className={inp} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="Brief / context (what & why — for the reviewer)">
          <textarea rows={2} className={inp + ' h-auto py-2'} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>

        {/* ── Shared creative ── */}
        <div className="border border-gray-100 rounded-xl p-3 bg-gray-50/40">
          <p className="text-xs font-bold text-gray-600 mb-2">Creative <span className="font-normal text-gray-400">— used for every platform by default</span></p>
          <CreativeEditor
            value={{ content_type: form.content_type, caption: form.caption, hashtags: form.hashtags, media: form.media }}
            onChange={(v) => setForm((f) => ({ ...f, ...v }))}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Target reach"><input type="number" min={0} className={inp} value={form.target_reach} onChange={(e) => setForm({ ...form, target_reach: e.target.value })} /></Field>
          <Field label="Budget (₹)"><input type="number" min={0} className={inp} value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} /></Field>
          <Field label="Location (optional)"><input className={inp} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Deadline"><input type="date" min={todayStr()} className={inp} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></Field>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">
            Platforms <span className="text-orange-600">*</span>
          </label>
          <div className="flex flex-wrap gap-2">
            {PLATFORMS.map((p) => (
              <button key={p} type="button" onClick={() => togglePlatform(p)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${form.target_platforms.includes(p) ? 'bg-orange-600 text-white border-orange-600' : 'border-gray-200 text-gray-500'}`}>
                {p}
              </button>
            ))}
          </div>
        </div>

        {/* ── Per-platform overrides ── */}
        {form.target_platforms.length > 0 && (
          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Platform-specific content (optional)</label>
            <p className="text-[11px] text-gray-400 -mt-1">Toggle a platform to give it its own format, caption and media. Otherwise it uses the creative above.</p>
            {form.target_platforms.map((p) => {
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
                      <CreativeEditor platform={p} compact withTitle value={overrides[p]} onChange={(v) => setOverrides((o) => ({ ...o, [p]: v }))} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving}
          className="w-full h-10 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
          {saving ? 'Submitting…' : 'Submit request'}
        </button>
        <p className="text-center text-xs text-gray-400">The super admin will review your request and set it up as an influencer campaign.</p>
      </form>
    </div>
  );
};

const Metric = ({ label, value }) => (
  <div className="bg-gray-50 rounded-lg py-2">
    <p className="text-sm font-bold text-gray-800">{Number(value || 0).toLocaleString()}</p>
    <p className="text-[10px] text-gray-400 uppercase tracking-wide">{label}</p>
  </div>
);

export default ViralCampaigns;
