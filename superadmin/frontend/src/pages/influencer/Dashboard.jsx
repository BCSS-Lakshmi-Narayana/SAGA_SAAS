import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Save, CheckCircle, Clock, XCircle, AlertCircle } from 'lucide-react';
import inf, { setInfluencerSession, getInfluencerUser } from './api';

const ORANGE = '#E05F27';

const STATUS_BADGE = {
  approved: { label: 'Approved', cls: 'bg-green-50 text-green-700 border-green-200', Icon: CheckCircle },
  pending: { label: 'Pending admin approval', cls: 'bg-amber-50 text-amber-700 border-amber-200', Icon: Clock },
  rejected: { label: 'Rejected', cls: 'bg-red-50 text-red-700 border-red-200', Icon: XCircle },
  incomplete: { label: 'Profile incomplete', cls: 'bg-gray-50 text-gray-600 border-gray-200', Icon: AlertCircle },
};

const emptyHandle = () => ({ platform: '', url: '', followerCount: 0, screenshotUrl: '' });

const Dashboard = () => {
  const [profile, setProfile] = useState(null);
  const [form, setForm] = useState({ name: '', phone: '', niche: '', location: '', bio: '', socialHandles: [] });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  const load = async () => {
    const res = await inf.get('/me');
    const p = res.data.influencer;
    setProfile(p);
    setForm({
      name: p.name || '', phone: p.phone || '', niche: p.niche || '',
      location: p.location || '', bio: p.bio || '',
      socialHandles: (p.socialHandles || []).length ? p.socialHandles : [emptyHandle()],
    });
  };

  useEffect(() => { load(); }, []);

  const updateHandle = (i, key, val) => {
    setForm((f) => {
      const h = [...f.socialHandles];
      h[i] = { ...h[i], [key]: key === 'followerCount' ? Number(val) || 0 : val };
      return { ...f, socialHandles: h };
    });
  };

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMsg('');
    try {
      const handles = form.socialHandles.filter((h) => h.platform && h.url);
      const res = await inf.put('/profile', { ...form, socialHandles: handles });
      const p = res.data.influencer;
      setProfile(p);
      // Refresh the cached session user so the header / status stay current.
      const u = getInfluencerUser();
      setInfluencerSession(localStorage.getItem('influencer_token'), { ...u, status: p.status, name: p.name });
      setMsg('Profile saved.');
    } catch (err) {
      setMsg(err.response?.data?.message || 'Failed to save.');
    } finally {
      setSaving(false);
    }
  };

  if (!profile) return <div className="text-gray-400 text-sm">Loading…</div>;

  const badge = STATUS_BADGE[profile.status] || STATUS_BADGE.incomplete;

  return (
    <div className="space-y-6">
      <div className={`flex items-center gap-3 p-4 rounded-xl border ${badge.cls}`}>
        <badge.Icon className="h-5 w-5 flex-shrink-0" />
        <div>
          <p className="font-bold text-sm">Account status: {badge.label}</p>
          {profile.status === 'rejected' && profile.rejectionReason && (
            <p className="text-xs mt-0.5">Reason: {profile.rejectionReason}</p>
          )}
          {profile.status === 'incomplete' && (
            <p className="text-xs mt-0.5">Add at least one social handle and save to submit for approval.</p>
          )}
          {profile.status === 'approved' && (
            <p className="text-xs mt-0.5">You can now bid on auctions and submit posts.</p>
          )}
        </div>
      </div>

      <form onSubmit={save} className="bg-white rounded-xl border border-gray-100 p-6 space-y-5">
        <h2 className="font-bold text-gray-800">Your profile</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="Full name" value={form.name} onChange={(v) => setForm({ ...form, name: v })} />
          <Input label="Phone" value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} />
          <Input label="Niche" value={form.niche} onChange={(v) => setForm({ ...form, niche: v })} placeholder="e.g. Politics, Lifestyle" />
          <Input label="Location" value={form.location} onChange={(v) => setForm({ ...form, location: v })} />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Bio</label>
          <textarea value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} rows={3}
            className="w-full text-sm border border-gray-100 rounded-xl p-3 bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10" />
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Social handles</label>
            <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: [...f.socialHandles, emptyHandle()] }))}
              className="flex items-center gap-1 text-xs font-semibold" style={{ color: ORANGE }}>
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
          {form.socialHandles.map((h, i) => (
            <div key={i} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-gray-50/60 p-3 rounded-xl">
              <input className="sm:col-span-2 h-10 px-3 text-sm border border-gray-100 rounded-lg" placeholder="Platform"
                value={h.platform} onChange={(e) => updateHandle(i, 'platform', e.target.value)} />
              <input className="sm:col-span-4 h-10 px-3 text-sm border border-gray-100 rounded-lg" placeholder="Profile URL"
                value={h.url} onChange={(e) => updateHandle(i, 'url', e.target.value)} />
              <input type="number" className="sm:col-span-2 h-10 px-3 text-sm border border-gray-100 rounded-lg" placeholder="Followers"
                value={h.followerCount} onChange={(e) => updateHandle(i, 'followerCount', e.target.value)} />
              <input className="sm:col-span-3 h-10 px-3 text-sm border border-gray-100 rounded-lg" placeholder="Screenshot URL"
                value={h.screenshotUrl} onChange={(e) => updateHandle(i, 'screenshotUrl', e.target.value)} />
              <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: f.socialHandles.filter((_, j) => j !== i) }))}
                className="sm:col-span-1 flex justify-center text-gray-300 hover:text-red-500">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <button type="submit" disabled={saving}
            className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2 disabled:opacity-60" style={{ background: ORANGE }}>
            <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save profile'}
          </button>
          {msg && <span className="text-sm text-gray-500">{msg}</span>}
        </div>
      </form>
    </div>
  );
};

const Input = ({ label, value, onChange, placeholder }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
      className="w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10" />
  </div>
);

export default Dashboard;
