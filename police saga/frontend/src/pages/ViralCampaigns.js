import React, { useEffect, useState } from 'react';
import { Megaphone, Plus, X, MapPin, Target, IndianRupee, Calendar } from 'lucide-react';
import api from '../lib/api';
import { useRbac } from '../contexts/RbacContext';
import DistrictField, { hasValidDistrictSelection } from '../components/DistrictField';
import { useScopedLocation } from '../hooks/useScopedLocation';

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

const PLATFORMS = ['Instagram', 'X', 'YouTube', 'Facebook'];

const ViralCampaigns = () => {
  const { hasFeatureAccess } = useRbac();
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
            <p className="text-sm text-gray-500">Request a topic, image or video to be trended on social media.</p>
          </div>
        </div>
        {hasFeatureAccess('/viral-campaigns', 'raise_request') && (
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
                {r.description && <p className="text-sm text-gray-600 mt-1">{r.description}</p>}
                <div className="flex flex-wrap gap-2 mt-2">
                  {(r.target_platforms || []).map((p) => (
                    <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-gray-500">
                  {r.budget != null && <span className="flex items-center gap-1"><IndianRupee className="h-3 w-3" /> Requested ₹{Number(r.budget).toLocaleString()}</span>}
                  {r.target_reach != null && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> {Number(r.target_reach).toLocaleString()} reach</span>}
                  {r.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.location}</span>}
                  {r.deadline && <span className="flex items-center gap-1"><Calendar className="h-3 w-3" /> {new Date(r.deadline).toLocaleDateString()}</span>}
                  {r.districts?.length > 0 && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.districts.join(', ')}</span>}
                </div>
                {(r.requested_by || r.created_at) && (
                  <p className="text-[11px] text-gray-400 mt-2">
                    {r.requested_by && <>Requested by {r.requested_by}</>}
                    {r.created_at && <> · {new Date(r.created_at).toLocaleDateString()}</>}
                  </p>
                )}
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
  const { state: scopedState } = useScopedLocation();
  const [form, setForm] = useState({
    title: '', description: '', content_type: 'post', target_platforms: [],
    target_reach: '', budget: '', location: '', deadline: '', content_url: '', districts: [],
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const togglePlatform = (p) => setForm((f) => ({
    ...f,
    target_platforms: f.target_platforms.includes(p)
      ? f.target_platforms.filter((x) => x !== p)
      : [...f.target_platforms, p],
  }));

  const submit = async (e) => {
    e.preventDefault();
    if (!hasValidDistrictSelection(form.districts)) {
      setErr('Please select at least one district');
      return;
    }
    setSaving(true); setErr('');
    try {
      await api.post('/viral-campaigns', { ...form, state: scopedState || '' });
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
        <Field label="What do you want trended? (description)">
          <textarea rows={3} className={inp + ' h-auto py-2'} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Content type">
            <select className={inp} value={form.content_type} onChange={(e) => setForm({ ...form, content_type: e.target.value })}>
              {['post', 'video', 'reel', 'story'].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Target reach"><input type="number" min={0} className={inp} value={form.target_reach} onChange={(e) => setForm({ ...form, target_reach: e.target.value })} /></Field>
          <Field label="Budget (₹)"><input type="number" min={0} className={inp} value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} /></Field>
          <Field label="Location (optional)"><input className={inp} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Deadline"><input type="date" className={inp} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></Field>
          <Field label="Reference URL (optional)"><input className={inp} value={form.content_url} onChange={(e) => setForm({ ...form, content_url: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="State"><input disabled value={scopedState || 'No state assigned'} className={inp + ' bg-gray-100 text-gray-500'} /></Field>
          <Field label="Districts *"><DistrictField value={form.districts} onChange={(v) => setForm({ ...form, districts: v })} /></Field>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Platforms</label>
          <div className="flex flex-wrap gap-2">
            {PLATFORMS.map((p) => (
              <button key={p} type="button" onClick={() => togglePlatform(p)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${form.target_platforms.includes(p) ? 'bg-orange-600 text-white border-orange-600' : 'border-gray-200 text-gray-500'}`}>
                {p}
              </button>
            ))}
          </div>
        </div>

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

const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default ViralCampaigns;
