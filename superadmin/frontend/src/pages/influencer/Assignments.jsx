import React, { useEffect, useState } from 'react';
import { Briefcase, Plus, X, ExternalLink } from 'lucide-react';
import inf, { API_URL } from './api';

const ORANGE = '#E05F27';

const Assignments = () => {
  const [assignments, setAssignments] = useState([]);
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [postFor, setPostFor] = useState(null);

  const load = async () => {
    setLoading(true);
    const [a, p] = await Promise.all([inf.get('/assignments'), inf.get('/posts')]);
    setAssignments(a.data.assignments || []);
    setPosts(p.data.posts || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  if (loading) return <div className="text-gray-400 text-sm">Loading…</div>;
  if (!assignments.length) return <div className="text-gray-400 text-sm">No assignments yet. Win an auction to get started.</div>;

  const postsFor = (assignmentId) => posts.filter((p) => String(p.assignmentId) === String(assignmentId));

  return (
    <div className="space-y-4">
      {assignments.map((a) => {
        const c = a.campaign || {};
        const myPosts = postsFor(a._id);
        return (
          <div key={a._id} className="bg-white rounded-xl border border-gray-100 p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-lg flex items-center justify-center bg-gray-50">
                  <Briefcase className="h-5 w-5 text-gray-500" />
                </div>
                <div>
                  <h3 className="font-bold text-gray-800">{c.title}</h3>
                  <p className="text-sm text-gray-500 mt-0.5">{c.description}</p>
                  <p className="text-xs text-gray-400 mt-1">
                    Final amount: ₹{Number(a.finalAmount).toLocaleString()} · {a.status}
                    {' · '}
                    <span className={a.paymentStatus === 'paid' ? 'text-green-600 font-semibold' : 'text-amber-600 font-semibold'}>
                      {a.paymentStatus === 'paid' ? 'Paid' : 'Payment pending'}
                    </span>
                  </p>
                  {a.notes && <p className="text-xs text-gray-500 mt-1">Admin note: {a.notes}</p>}
                </div>
              </div>
              <button onClick={() => setPostFor(a)}
                className="h-9 px-4 rounded-lg font-bold text-xs text-white flex items-center gap-2 flex-shrink-0" style={{ background: ORANGE }}>
                <Plus className="h-4 w-4" /> Log post
              </button>
            </div>

            {(c.assets || []).length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {c.assets.map((asset, i) => (
                  <a key={i} href={`${API_URL}${asset.url}`} target="_blank" rel="noreferrer"
                    className="text-xs font-medium px-2 py-1 rounded bg-blue-50 text-blue-700 hover:underline">
                    {asset.type === 'video' ? '🎬' : '🖼️'} {asset.originalName || 'content'}
                  </a>
                ))}
              </div>
            )}

            {myPosts.length > 0 && (
              <div className="mt-4 pt-3 border-t border-gray-50">
                <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">Posts logged ({myPosts.length})</p>
                <div className="space-y-1">
                  {myPosts.map((p) => (
                    <div key={p._id} className="flex items-center justify-between text-sm">
                      <a href={p.postUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-blue-600 hover:underline truncate max-w-[55%]">
                        <ExternalLink className="h-3 w-3 flex-shrink-0" /> {p.platform || 'post'}
                      </a>
                      <span className="text-xs text-gray-500">{p.reach} reach · {p.likes} likes · {p.comments} comments</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {postFor && <PostModal assignment={postFor} onClose={() => setPostFor(null)} onDone={() => { setPostFor(null); load(); }} />}
    </div>
  );
};

const PostModal = ({ assignment, onClose, onDone }) => {
  const c = assignment.campaign || {};
  const [platform, setPlatform] = useState((c.platforms || [])[0] || '');
  const [postUrl, setPostUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [likes, setLikes] = useState('');
  const [comments, setComments] = useState('');
  const [reach, setReach] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      await inf.post(`/assignments/${assignment._id}/posts`, { platform, postUrl, caption, likes, comments, reach });
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to log post.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit} className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Log a post</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Platform</label>
          <input value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="e.g. Instagram"
            className="w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50" />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Post URL</label>
          <input value={postUrl} onChange={(e) => setPostUrl(e.target.value)} required placeholder="https://…"
            className="w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50" />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Num label="Reach" value={reach} onChange={setReach} />
          <Num label="Likes" value={likes} onChange={setLikes} />
          <Num label="Comments" value={comments} onChange={setComments} />
        </div>
        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving}
          className="w-full h-10 rounded-xl font-bold text-xs text-white disabled:opacity-60" style={{ background: ORANGE }}>
          {saving ? 'Saving…' : 'Save post'}
        </button>
      </form>
    </div>
  );
};

const Num = ({ label, value, onChange }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    <input type="number" min={0} value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50" />
  </div>
);

export default Assignments;
