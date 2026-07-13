import React, { useEffect, useState, useRef } from 'react';
import { CheckCircle, XCircle, Users, ExternalLink, Plus, Pencil, Trash2, X, MessageSquare, Send } from 'lucide-react';
import { axios, auth, ADMIN_BASE } from './adminApi';

const ORANGE = '#E05F27';
const STATUS_CLS = {
  approved: 'bg-green-50 text-green-700',
  pending: 'bg-amber-50 text-amber-700',
  rejected: 'bg-red-50 text-red-600',
  incomplete: 'bg-gray-100 text-gray-500',
};
const FILTERS = ['all', 'pending', 'approved', 'rejected', 'incomplete'];

const Influencers = () => {
  const [list, setList] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null = closed, {} = create, {...} = edit
  const [unreadCounts, setUnreadCounts] = useState({});
  const [activeChat, setActiveChat] = useState(null); // null = closed, {...} = active influencer

  const load = async () => {
    setLoading(true);
    const q = filter === 'all' ? '' : `?status=${filter}`;
    try {
      const [infRes, unreadRes] = await Promise.all([
        axios.get(`${ADMIN_BASE}/influencers${q}`, auth()),
        axios.get(`${ADMIN_BASE}/chat/unread`, auth()).catch(() => ({ data: { counts: {} } }))
      ]);
      setList(infRes.data.influencers || []);
      setUnreadCounts(unreadRes.data.counts || {});
    } catch (err) {
      console.error('Failed to load data', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);

  const approve = async (id) => { await axios.put(`${ADMIN_BASE}/influencers/${id}/approve`, {}, auth()); load(); };
  const reject = async (id) => {
    const reason = window.prompt('Rejection reason (optional):') || '';
    await axios.put(`${ADMIN_BASE}/influencers/${id}/reject`, { reason }, auth());
    load();
  };
  const remove = async (id) => {
    if (!window.confirm('Delete this influencer and all their bids, assignments and posts? This cannot be undone.')) return;
    await axios.delete(`${ADMIN_BASE}/influencers/${id}`, auth());
    load();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition ${filter === f ? 'text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              style={filter === f ? { background: ORANGE } : {}}>{f}</button>
          ))}
        </div>
        <button onClick={() => setEditing({})}
          className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> New influencer
        </button>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !list.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Users className="h-10 w-10 mb-2" /><p className="text-sm">No influencers in “{filter}”.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {list.map((inf) => (
              <div key={inf._id} className="bg-white rounded-xl border border-gray-100 p-5">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="font-bold text-gray-800">{inf.name || '(no name)'}</h3>
                    <p className="text-xs text-gray-500">{inf.email}</p>
                    <p className="text-xs text-gray-400 mt-0.5">{[inf.niche, inf.location].filter(Boolean).join(' · ')}</p>
                  </div>
                  <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[inf.status]}`}>{inf.status}</span>
                </div>

                {inf.bio && <p className="text-sm text-gray-600 mt-2">{inf.bio}</p>}

                <div className="mt-3 space-y-1">
                  <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                    Social handles · {Number(inf.totalFollowers || 0).toLocaleString()} total followers
                  </p>
                  {(inf.socialHandles || []).map((h, i) => (
                    <div key={i} className="flex items-center justify-between text-xs">
                      <a href={h.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-blue-600 hover:underline">
                        <ExternalLink className="h-3 w-3" /> {h.platform}
                      </a>
                      <span className="text-gray-500">{Number(h.followerCount || 0).toLocaleString()} followers
                        {h.screenshotUrl && <> · <a href={h.screenshotUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">proof</a></>}
                      </span>
                    </div>
                  ))}
                </div>

                {inf.status === 'rejected' && inf.rejectionReason && (
                  <p className="text-xs text-red-500 mt-2">Reason: {inf.rejectionReason}</p>
                )}

                <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-gray-50">
                  {(inf.status === 'pending' || inf.status === 'rejected') && (
                    <button onClick={() => approve(inf._id)}
                      className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-white bg-green-600 hover:bg-green-700">
                      <CheckCircle className="h-4 w-4" /> Approve
                    </button>
                  )}
                  {inf.status === 'pending' && (
                    <button onClick={() => reject(inf._id)}
                      className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
                      <XCircle className="h-4 w-4" /> Reject
                    </button>
                  )}
                  <button onClick={() => setEditing(inf)}
                    className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-55">
                    <Pencil className="h-4 w-4" /> Edit
                  </button>
                  <button onClick={() => setActiveChat(inf)}
                    className="relative flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-55">
                    <MessageSquare className="h-4 w-4" /> Chat
                    {unreadCounts[inf._id] > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 h-5 min-w-[20px] px-1.5 bg-red-500 text-white text-[9px] font-extrabold rounded-full flex items-center justify-center animate-pulse">
                        {unreadCounts[inf._id]}
                      </span>
                    )}
                  </button>
                  <button onClick={() => remove(inf._id)}
                    className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
                    <Trash2 className="h-4 w-4" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

      {editing !== null && (
        <EditModal influencer={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} />
      )}
      {activeChat !== null && (
        <ChatModal influencer={activeChat} onClose={() => setActiveChat(null)} onDone={() => { setActiveChat(null); load(); }} />
      )}
    </div>
  );
};

const emptyHandle = () => ({ platform: '', url: '', followerCount: 0, screenshotUrl: '' });

const EditModal = ({ influencer, onClose, onDone }) => {
  const isCreate = !influencer._id;
  const [form, setForm] = useState({
    email: influencer.email || '', password: '', name: influencer.name || '',
    phone: influencer.phone || '', niche: influencer.niche || '', location: influencer.location || '',
    bio: influencer.bio || '', status: influencer.status || 'approved',
    socialHandles: (influencer.socialHandles || []).length ? influencer.socialHandles : [emptyHandle()],
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const updateHandle = (i, key, val) => setForm((f) => {
    const h = [...f.socialHandles];
    h[i] = { ...h[i], [key]: key === 'followerCount' ? Number(val) || 0 : val };
    return { ...f, socialHandles: h };
  });

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true); setErr('');
    try {
      const handles = form.socialHandles.filter((h) => h.platform && h.url);
      const body = { ...form, socialHandles: handles };
      if (!isCreate && !body.password) delete body.password; // don't overwrite password unless set
      if (isCreate) await axios.post(`${ADMIN_BASE}/influencers`, body, auth());
      else await axios.put(`${ADMIN_BASE}/influencers/${influencer._id}`, body, auth());
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to save.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">{isCreate ? 'New influencer' : 'Edit influencer'}</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Email"><input type="email" required className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label={isCreate ? 'Password' : 'New password (optional)'}>
            <input type="text" required={isCreate} className={inputCls} value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={isCreate ? '' : 'leave blank to keep'} />
          </Field>
          <Field label="Full name"><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Phone"><input className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label="Niche"><input className={inputCls} value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })} /></Field>
          <Field label="Location"><input className={inputCls} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Status">
            <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {['approved', 'pending', 'rejected', 'incomplete'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
        </div>

        <Field label="Bio">
          <textarea rows={2} className={inputCls + ' h-auto py-2'} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Social handles</label>
            <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: [...f.socialHandles, emptyHandle()] }))}
              className="flex items-center gap-1 text-xs font-semibold" style={{ color: ORANGE }}><Plus className="h-3.5 w-3.5" /> Add</button>
          </div>
          {form.socialHandles.map((h, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 items-center">
              <input className="col-span-3 h-9 px-2 text-sm border border-gray-100 rounded-lg" placeholder="Platform" value={h.platform} onChange={(e) => updateHandle(i, 'platform', e.target.value)} />
              <input className="col-span-4 h-9 px-2 text-sm border border-gray-100 rounded-lg" placeholder="URL" value={h.url} onChange={(e) => updateHandle(i, 'url', e.target.value)} />
              <input type="number" className="col-span-2 h-9 px-2 text-sm border border-gray-100 rounded-lg" placeholder="Followers" value={h.followerCount} onChange={(e) => updateHandle(i, 'followerCount', e.target.value)} />
              <input className="col-span-2 h-9 px-2 text-sm border border-gray-100 rounded-lg" placeholder="Proof URL" value={h.screenshotUrl} onChange={(e) => updateHandle(i, 'screenshotUrl', e.target.value)} />
              <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: f.socialHandles.filter((_, j) => j !== i) }))}
                className="col-span-1 flex justify-center text-gray-300 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
        </div>

        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white disabled:opacity-60" style={{ background: ORANGE }}>
          {saving ? 'Saving…' : (isCreate ? 'Create influencer' : 'Save changes')}
        </button>
      </form>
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

const ChatModal = ({ influencer, onClose, onDone }) => {
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(true);
  const messagesEndRef = useRef();

  const load = async () => {
    try {
      const res = await axios.get(`${ADMIN_BASE}/chat/${influencer._id}?markRead=true`, auth());
      setMessages(res.data.messages || []);
    } catch (err) {
      console.error('Failed to load chat messages', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => {
      clearInterval(t);
      onDone();
    };
  }, [influencer._id]);

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const handleSend = async (e) => {
    e.preventDefault();
    if (!inputValue.trim()) return;
    const textToSend = inputValue.trim();
    setInputValue('');

    try {
      const res = await axios.post(`${ADMIN_BASE}/chat/${influencer._id}`, { text: textToSend }, auth());
      if (res.data.ok) {
        setMessages(prev => [...prev, res.data.message]);
      }
    } catch (err) {
      console.error('Failed to send admin message', err);
    }
  };

  const formatTime = (isoString) => {
    if (!isoString) return 'Just now';
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return 'Just now';
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} 
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg h-[500px] flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-100 flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-[#FFF7ED] text-[#F97316] border border-[#F97316]/10 flex items-center justify-center text-sm font-extrabold flex-shrink-0">
              {influencer.name ? influencer.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP'}
            </div>
            <div>
              <h3 className="font-bold text-gray-800 text-sm">{influencer.name || 'Influencer'}</h3>
              <p className="text-xs text-gray-400">{influencer.email}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-gray-600">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Message Area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50">
          {loading ? (
            <div className="text-center py-8 text-gray-450 text-xs">Loading chat history...</div>
          ) : messages.length === 0 ? (
            <div className="text-center py-12 text-gray-400 text-xs">No messages yet. Send a message to start chatting!</div>
          ) : (
            messages.map((m) => (
              <div 
                key={m._id} 
                className={`flex gap-2 max-w-[85%] ${m.sender === 'admin' ? 'ml-auto flex-row-reverse' : 'mr-auto'}`}
              >
                {m.sender !== 'admin' && (
                  <div className="h-7 w-7 rounded-full bg-[#F97316]/10 text-[#F97316] border border-[#F97316]/20 flex items-center justify-center text-[10px] font-extrabold flex-shrink-0 mt-0.5">
                    {influencer.name ? influencer.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP'}
                  </div>
                )}
                <div>
                  <div 
                    className={`rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-sm ${
                      m.sender === 'admin' 
                        ? 'bg-[#033A66] text-white rounded-tr-none' 
                        : 'bg-white text-gray-800 rounded-tl-none border border-gray-200/60'
                    }`}
                  >
                    <p>{m.text}</p>
                  </div>
                  <p className={`text-[9px] text-gray-400 mt-1 ${m.sender === 'admin' ? 'text-right' : 'text-left'}`}>
                    {formatTime(m.createdAt)}
                  </p>
                </div>
              </div>
            ))
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Input Box */}
        <form onSubmit={handleSend} className="p-4 border-t border-gray-100 flex items-center gap-2 flex-shrink-0 bg-white">
          <input 
            type="text" 
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Type your response..."
            className="flex-1 px-4 py-2.5 text-xs bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-[#033A66] text-gray-700 font-medium"
          />
          <button 
            type="submit"
            className="p-2.5 bg-[#033A66] hover:bg-[#022A4C] text-white rounded-xl transition-colors flex-shrink-0 flex items-center justify-center"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
};

export default Influencers;
