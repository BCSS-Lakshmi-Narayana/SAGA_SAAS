import React, { useEffect, useState } from 'react';
import {
  Megaphone, Plus, X, MapPin, Target, IndianRupee, Calendar,
  Upload, Video, Music, FileText, Link as LinkIcon, ChevronDown, ChevronUp,
} from 'lucide-react';
import api from '../lib/api';
import { useRbac } from '../contexts/RbacContext';
import { useRegisterRefresh } from '../components/PageRefresh';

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
// Platform-appropriate content formats. "_shared" drives the default creative.
const CONTENT_TYPES_BY_PLATFORM = {
  _shared: ['post', 'image', 'video', 'reel', 'story', 'audio', 'text'],
  Instagram: ['reel', 'post', 'story', 'image', 'video'],
  X: ['tweet', 'post', 'image', 'video'],
  YouTube: ['video', 'short'],
  Facebook: ['post', 'reel', 'story', 'image', 'video'],
};

// Today as YYYY-MM-DD in the user's OWN timezone. Deliberately not
// toISOString().slice(0,10), which is UTC and reads as yesterday for the first 5½ hours
// of every IST day — letting an actual past date slip past the min= guard.
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const kindOf = (file) => {
  const t = (file.type || '').split('/')[0];
  return ['image', 'video', 'audio'].includes(t) ? t : 'document';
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
                {r.description && <p className="text-sm text-gray-600 mt-1">{r.description}</p>}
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

// Split a raw hashtags string into clean tags (no leading #, no blanks, deduped).
const splitTags = (s) => {
  const seen = new Set();
  return String(s || '')
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, '').trim())
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
};

// ── Hashtags "tags input" (bootstrap-tagsinput style) ─────────────────────────
// Type + Enter/comma turns text into a removable #pill; Backspace on an empty box
// deletes the last tag. Kept string-in / string-out (space-joined) so the payload
// contract and the backend's hashtag splitter are untouched — only the UI changed.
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
    <div className={inp + ' h-auto min-h-10 flex flex-wrap items-center gap-1.5 py-1.5'}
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

// ── Reusable creative editor (used for the shared creative AND per-platform) ──
const CreativeEditor = ({ value, onChange, platform, compact, withTitle }) => {
  const types = CONTENT_TYPES_BY_PLATFORM[platform || '_shared'] || CONTENT_TYPES_BY_PLATFORM._shared;
  const [uploading, setUploading] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [upErr, setUpErr] = useState('');
  const patch = (p) => onChange({ ...value, ...p });

  const MAX_MB = 200;
  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    // Fail fast with a clear message rather than a slow, silent failure.
    const tooBig = files.find((f) => f.size > MAX_MB * 1024 * 1024);
    if (tooBig) {
      setUpErr(`"${tooBig.name}" is ${(tooBig.size / 1048576).toFixed(0)}MB — max ${MAX_MB}MB. Compress it or paste a URL instead.`);
      return;
    }
    setUploading(true); setUpErr('');
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append('files', f));
      const res = await api.post('/uploads/s3', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 600000, // large videos need time to upload
      });
      const uploaded = (res.data?.uploads || []).map((u, i) => ({ url: u.url, kind: kindOf(files[i]), name: files[i].name }));
      patch({ media: [...(value.media || []), ...uploaded] });
    } catch (e) {
      setUpErr(
        e.response?.data?.message
        || (e.code === 'ECONNABORTED'
          ? 'Upload timed out — the file may be too large. Try a smaller file or paste a URL.'
          : 'Upload failed — you can paste a URL instead.'),
      );
    } finally { setUploading(false); }
  };
  const addUrl = () => {
    if (!urlInput.trim()) return;
    patch({ media: [...(value.media || []), { url: urlInput.trim(), kind: 'link', name: urlInput.trim() }] });
    setUrlInput('');
  };
  const removeMedia = (i) => patch({ media: (value.media || []).filter((_, idx) => idx !== i) });

  return (
    <div className="space-y-2.5">
      {/* Per-platform only. The shared creative already runs under the campaign's own
          Title field above this editor, so rendering a second one there would just
          duplicate it. Left blank the override inherits that campaign title — so it is
          deliberately NOT pre-filled: a copy would silently stop tracking the original. */}
      {withTitle && (
        <Field label="Title (optional)">
          <input className={inp} value={value.title || ''}
            placeholder="Defaults to the campaign title"
            onChange={(e) => patch({ title: e.target.value })} />
        </Field>
      )}
      <Field label="Content type">
        <select className={inp} value={value.content_type} onChange={(e) => patch({ content_type: e.target.value })}>
          {types.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </Field>
      <Field label="Caption / post text">
        <textarea rows={compact ? 2 : 3} className={inp + ' h-auto py-2'}
          placeholder="The exact copy the influencer should post…"
          value={value.caption || ''} onChange={(e) => patch({ caption: e.target.value })} />
      </Field>
      <Field label="Hashtags">
        <TagsInput value={value.hashtags || ''} onChange={(v) => patch({ hashtags: v })}
          placeholder="#campaign #topic — Enter or comma to add" />
      </Field>

      <div className="space-y-1.5">
        <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Media (image / video / audio)</label>
        <div className="flex items-center gap-2">
          <label className="cursor-pointer inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-dashed border-gray-300 text-xs text-gray-600 hover:bg-gray-50 whitespace-nowrap">
            <Upload className="h-3.5 w-3.5" /> {uploading ? 'Uploading…' : 'Upload'}
            <input type="file" multiple accept="image/*,video/*,audio/*" className="hidden" disabled={uploading}
              onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          </label>
          <input className={inp + ' flex-1'} placeholder="…or paste a URL" value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addUrl(); } }} />
          <button type="button" onClick={addUrl}
            className="h-9 px-3 rounded-lg text-xs font-semibold border border-gray-200 text-gray-600 hover:bg-gray-50">Add</button>
        </div>
        {upErr && <p className="text-xs text-red-500">{upErr}</p>}
        {(value.media || []).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {value.media.map((m, i) => (
              <div key={i} className="relative">
                <MediaThumb m={m} />
                <button type="button" onClick={() => removeMedia(i)}
                  className="absolute -top-1.5 -right-1.5 bg-white border border-gray-200 rounded-full p-0.5 text-gray-400 hover:text-red-500 shadow-sm">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

const MediaThumb = ({ m }) => {
  if (m.kind === 'image') {
    return <img src={m.url} alt={m.name || ''} className="w-16 h-16 rounded-lg border border-gray-200 object-cover" />;
  }
  const Icon = m.kind === 'video' ? Video : m.kind === 'audio' ? Music : m.kind === 'link' ? LinkIcon : FileText;
  return (
    <a href={m.url} target="_blank" rel="noreferrer" title={m.name || m.url}
      className="w-16 h-16 rounded-lg border border-gray-200 flex items-center justify-center overflow-hidden bg-gray-50 text-gray-400 hover:text-gray-600">
      <Icon className="h-6 w-6" />
    </a>
  );
};

// ── "What gets posted where" ─────────────────────────────────────────────────
// The per-platform creative IS the answer to "what will actually be published",
// so it renders as a first-class section rather than the grey "Custom content
// for: …" footnote it used to be — a tenant could not tell their per-platform
// copy had saved at all.
//
// Two rules make it honest:
//  · EVERY selected platform gets a row, not only the customized ones. A platform
//    running on the shared creative is a decision worth showing, not an absence
//    the reader has to infer.
//  · Fields fall back individually, so a row shows what really goes out: the
//    override's value when it has one, otherwise the shared value rendered muted.

// Hashtags arrive as an array from the API but as a raw string from the live form,
// so normalise before rendering pills.
const asTags = (v) => (Array.isArray(v) ? v : splitTags(v));

// -> { value, inherited }. `inherited` drives the visual de-emphasis, so a reader
// can always tell a typed-per-platform value from one showing through from above.
const pickValue = (own, sharedValue) => {
  const filled = Array.isArray(own) ? own.length > 0 : String(own ?? '').trim() !== '';
  return filled ? { value: own, inherited: false } : { value: sharedValue, inherited: true };
};

// An override toggled on but never filled in is not a custom variant — it inherits.
const isCustomised = (pc) => !!pc && !!(
  String(pc.title || '').trim() || String(pc.content_type || '').trim() || String(pc.caption || '').trim()
  || asTags(pc.hashtags).length || (pc.media || []).length
);

const PlatformRow = ({ platform, pc, shared }) => {
  const custom = isCustomised(pc);
  const title = pickValue(pc && pc.title, shared.title);
  const type = pickValue(pc && pc.content_type, shared.content_type);
  const caption = pickValue(pc && pc.caption, shared.caption);
  const hashtags = pickValue(pc && pc.hashtags, shared.hashtags);
  const media = pickValue(pc && pc.media, shared.media);
  const tagList = asTags(hashtags.value);
  const mediaList = Array.isArray(media.value) ? media.value : [];
  const empty = !String(caption.value || '').trim() && !tagList.length && !mediaList.length;

  return (
    <div className="rounded-lg border border-gray-100 bg-white px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs font-bold text-gray-800">{platform}</span>
            {type.value && (
              <span className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${type.inherited ? 'bg-gray-50 text-gray-400' : 'bg-gray-100 text-gray-600'}`}>
                {type.value}
              </span>
            )}
          </div>
          {title.value && (
            <p className={`text-xs mt-0.5 break-words ${title.inherited ? 'text-gray-400' : 'font-semibold text-gray-700'}`}>
              {title.value}
            </p>
          )}
        </div>
        <span className={`shrink-0 whitespace-nowrap text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
          custom ? 'bg-orange-50 text-orange-700 border-orange-100' : 'bg-white text-gray-400 border-gray-200'}`}>
          {custom ? 'Custom' : 'Uses shared creative'}
        </span>
      </div>
      {String(caption.value || '').trim() && (
        <p className={`text-xs mt-1.5 whitespace-pre-wrap break-words ${caption.inherited ? 'text-gray-400' : 'text-gray-700'}`}>
          {caption.value}
        </p>
      )}
      {tagList.length > 0 && (
        <p className={`text-[11px] mt-1 break-words ${hashtags.inherited ? 'text-gray-400' : 'text-orange-600'}`}>
          {tagList.map((h) => `#${h}`).join(' ')}
        </p>
      )}
      {mediaList.length > 0 && (
        <div className={`flex flex-wrap gap-2 mt-1.5 ${media.inherited ? 'opacity-60' : ''}`}>
          {mediaList.map((m, i) => <MediaThumb key={i} m={m} />)}
        </div>
      )}
      {empty && <p className="text-[11px] text-gray-300 mt-1">No creative attached — the brief is the description above.</p>}
    </div>
  );
};

const PlatformBreakdown = ({ platforms, shared, overrides, defaultOpen = true, className = '' }) => {
  // One toggle for the WHOLE section, open by default — never one per platform.
  // The reader's question is "is the X copy right?", which a click can only delay.
  const [open, setOpen] = useState(defaultOpen);
  const list = (platforms || []).filter(Boolean);
  if (!list.length) return null; // nothing selected → nothing to say

  const byPlatform = {};
  (overrides || []).forEach((pc) => { if (pc && pc.platform) byPlatform[pc.platform] = pc; });
  const customCount = list.filter((p) => isCustomised(byPlatform[p])).length;

  return (
    <div className={`mt-3 rounded-xl border border-gray-100 bg-gray-50/40 ${className}`}>
      <button type="button" onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left">
        <span className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">What gets posted where</span>
        <span className="flex items-center gap-1 text-[10px] text-gray-400 shrink-0">
          {customCount ? `${customCount} of ${list.length} custom` : 'all shared'}
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-2">
          {list.map((p) => <PlatformRow key={p} platform={p} pc={byPlatform[p]} shared={shared || {}} />)}
        </div>
      )}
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

const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default ViralCampaigns;
