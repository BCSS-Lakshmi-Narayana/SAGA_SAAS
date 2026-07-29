import React, { useState, useEffect, useMemo, useRef } from 'react';
import axios from 'axios';
import { Plus, Trash2, X, Users, MapPin, Pencil, Upload, Loader2, User2 } from 'lucide-react';
import MapPicker from './MapPicker';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Read a File as a base64 data-URL for the disk-storage upload endpoint.
const readAsDataURL = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

const POSITIONS = [
  { value: 'cm', label: 'Chief Minister', level: 'state' },
  { value: 'mp', label: 'MP (Lok Sabha)', level: 'pc' },
  { value: 'mla', label: 'MLA (Assembly)', level: 'ac' },
  { value: 'mlc', label: 'MLC', level: 'ac' },
  { value: 'minister', label: 'Minister', level: 'ac' },
  { value: 'other', label: 'Other', level: 'ac' },
];

// Super Admin candidate manager for STATE‑party tenants. Proxies to the state saga via
// /api/tenants/:tenantId/state/candidates. `stateSlug` comes from the tenant's state_config.
const CandidatesManager = ({ tenantId, type, stateSlug, stateName }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } }), []);

  const [candidates, setCandidates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null); // candidate being edited (null = add)
  const [err, setErr] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const r = await axios.get(`${apiBase}/candidates`, auth);
      setCandidates(Array.isArray(r.data.candidates) ? r.data.candidates : []);
      setErr('');
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to load candidates');
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [tenantId, type]);

  const remove = async (id) => {
    if (!window.confirm('Delete this candidate?')) return;
    await axios.delete(`${apiBase}/candidates/${id}`, auth);
    load();
  };

  const [retagging, setRetagging] = useState(false);
  const retag = async () => {
    setRetagging(true); setErr('');
    try {
      const r = await axios.post(`${apiBase}/retag-grievances`, {}, auth);
      const n = r.data?.retagged ?? 0;
      window.alert(`Re-tagged ${n} grievance${n === 1 ? '' : 's'} to their constituencies. The dashboard's per-candidate views will now populate.`);
    } catch (e) {
      setErr(e.response?.data?.message || 'Re-tag failed');
    } finally { setRetagging(false); }
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-[#033A66]" />
          <h3 className="font-bold text-gray-800">Candidates <span className="text-gray-400 font-normal">· {stateName || 'state'}</span></h3>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={retag} disabled={!stateSlug || retagging} title="Re-run location tagging over existing grievances"
            className="h-9 px-3 rounded-lg text-xs font-bold text-[#033A66] border border-[#033A66]/30 bg-[#033A66]/5 hover:bg-[#033A66]/10 disabled:opacity-50">
            {retagging ? 'Re-tagging…' : 'Re-tag grievances'}
          </button>
          <button onClick={() => { setEditing(null); setShowForm(true); }} disabled={!stateSlug}
            className="h-9 px-4 rounded-lg text-xs font-bold text-white bg-[#033A66] disabled:opacity-50 flex items-center gap-2">
            <Plus className="h-4 w-4" /> Add candidate
          </button>
        </div>
      </div>
      {!stateSlug && <p className="text-xs text-amber-600 mb-3">Set this tenant's state (Configuration) before adding candidates.</p>}
      {err && <p className="text-sm text-red-500 mb-3">{err}</p>}

      {loading ? <p className="text-sm text-gray-400">Loading…</p>
        : !candidates.length ? <p className="text-sm text-gray-400">No candidates yet.</p>
        : (
          <div className="space-y-2">
            {candidates.map((c) => (
              <div key={c.id} className="flex items-center justify-between p-3 rounded-xl border border-gray-100">
                <div>
                  <p className="font-semibold text-gray-800 text-sm">
                    {c.name}
                    <span className="text-[10px] uppercase text-orange-600 font-bold ml-1">{(POSITIONS.find((p) => p.value === c.position) || {}).label || c.position}</span>
                    {c.party_name && <span className="text-[10px] text-gray-400 ml-1">· {c.party_name}</span>}
                    <span className={`text-[9px] uppercase font-bold ml-1 px-1.5 py-0.5 rounded-full ${c.result === 'won' ? 'bg-green-100 text-green-700' : c.result === 'lost' ? 'bg-red-100 text-red-600' : 'bg-amber-100 text-amber-700'}`}>{c.result || 'won'}</span>
                  </p>
                  <p className="text-xs text-gray-400 flex items-center gap-1"><MapPin className="h-3 w-3" /> {c.constituency?.selected_constituency || 'No constituency'}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button title="Edit" onClick={() => { setEditing(c); setShowForm(true); }} className="p-1.5 text-gray-300 hover:text-[#033A66]"><Pencil className="h-4 w-4" /></button>
                  <button title="Delete" onClick={() => remove(c.id)} className="p-1.5 text-gray-300 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
                </div>
              </div>
            ))}
          </div>
        )}

      {showForm && (
        <CandidateForm apiBase={apiBase} auth={auth} type={type} stateSlug={stateSlug} stateName={stateName} candidate={editing}
          onClose={() => { setShowForm(false); setEditing(null); }} onDone={() => { setShowForm(false); setEditing(null); load(); }} />
      )}
    </div>
  );
};

const CandidateForm = ({ apiBase, auth, type, stateSlug, stateName, candidate, onClose, onDone }) => {
  const isEdit = !!candidate;
  const [form, setForm] = useState({
    name: candidate?.name || '',
    position: candidate?.position || 'mla',
    party_name: candidate?.party_name || '',
    result: candidate?.result || 'won',
    photo_url: candidate?.photo_url || '',
    keywords: (candidate?.monitoring?.default_keywords || []).join(', '),
  });
  // Track the constituency the candidate was originally saved with, so on edit we only
  // re-resolve the geo when it actually changes.
  const originalConst = candidate?.constituency?.selected_constituency || '';
  const [constValue, setConstValue] = useState(originalConst);
  // A statewide leader (CM) covers the whole state but still holds one assembly
  // seat — recorded separately so their profile can open on it.
  const originalHome = candidate?.constituency?.home_constituency || '';
  const [homeValue, setHomeValue] = useState(originalHome);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const level = (POSITIONS.find((p) => p.value === form.position) || {}).level || 'ac';

  // Photo upload → disk storage on the state saga backend (same approach as branding).
  const photoInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  // Local base64 preview shown immediately after picking (the saved URL is relative to
  // the tenant subdomain, so it may not resolve from the super-admin origin).
  const [preview, setPreview] = useState('');

  const handlePhoto = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setErr('Please select an image file.'); return; }
    if (file.size > 5 * 1024 * 1024) { setErr('Image too large (max 5MB).'); return; }
    setUploading(true); setErr('');
    try {
      const dataUrl = await readAsDataURL(file);
      setPreview(dataUrl);
      const r = await axios.post(`${apiBase}/candidate-photo-upload`, { image: dataUrl }, auth);
      setForm((f) => ({ ...f, photo_url: r.data.url || f.photo_url }));
    } catch (e) {
      setErr(e.response?.data?.message || 'Photo upload failed.');
      setPreview('');
    } finally { setUploading(false); }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (level !== 'state' && !constValue) { setErr('Select a constituency.'); return; }
    setSaving(true); setErr('');
    const monitoring = { default_keywords: form.keywords.split(',').map((s) => s.trim()).filter(Boolean) };
    try {
      if (isEdit) {
        // 1) core fields
        await axios.put(`${apiBase}/candidates/${candidate.id}`, {
          name: form.name, position: form.position, party_name: form.party_name,
          result: form.result, photo_url: form.photo_url, monitoring,
        }, auth);
        // 2) constituency only if it (or the seat level) changed
        const levelChanged = (candidate?.constituency?.constituency_level || 'ac') !== level;
        if (level !== 'state' && (constValue !== originalConst || levelChanged)) {
          await axios.put(`${apiBase}/candidates/${candidate.id}/constituency`, { level, value: constValue, state_slug: stateSlug }, auth);
        } else if (level === 'state' && (levelChanged || homeValue !== originalHome)) {
          await axios.put(`${apiBase}/candidates/${candidate.id}/constituency`, {
            level: 'state', value: '', state_slug: stateSlug, home_constituency: homeValue,
          }, auth);
        }
      } else {
        await axios.post(`${apiBase}/candidates`, {
          name: form.name, position: form.position, party_name: form.party_name, result: form.result,
          photo_url: form.photo_url, monitoring,
          constituency: { level, value: constValue, state_slug: stateSlug, home_constituency: homeValue },
        }, auth);
      }
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || `Failed to ${isEdit ? 'update' : 'add'} candidate.`);
      setSaving(false);
    }
  };

  const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit} className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">{isEdit ? 'Edit' : 'Add'} candidate <span className="text-gray-400 font-normal">· {stateName || 'state'}</span></h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <input className={inp} placeholder="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />

        {/* Candidate photo — direct upload to disk storage on the saga backend. */}
        <div className="flex items-center gap-3">
          <div className="h-16 w-16 rounded-xl bg-gray-50 border border-gray-200 overflow-hidden flex items-center justify-center shrink-0">
            {(preview || form.photo_url)
              ? <img src={preview || form.photo_url} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
              : <User2 className="h-6 w-6 text-gray-300" />}
          </div>
          <div className="flex-1">
            <input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => handlePhoto(e.target.files?.[0])} />
            <button type="button" onClick={() => photoInput.current?.click()} disabled={uploading}
              className="h-9 px-3 rounded-lg text-xs font-bold text-[#033A66] border border-[#033A66]/30 bg-[#033A66]/5 hover:bg-[#033A66]/10 disabled:opacity-60 flex items-center gap-2">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {uploading ? 'Uploading…' : (form.photo_url ? 'Change photo' : 'Upload photo')}
            </button>
            <p className="text-[11px] text-gray-400 mt-1.5">JPG / PNG / WebP · max 5MB.</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <select className={inp} value={form.position} onChange={(e) => { setForm({ ...form, position: e.target.value }); setConstValue(''); }}>
            {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <input className={inp} placeholder="Party" value={form.party_name} onChange={(e) => setForm({ ...form, party_name: e.target.value })} />
          <select className={inp} value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })}>
            <option value="won">Won</option><option value="lost">Lost</option><option value="contesting">Contesting</option>
          </select>
        </div>

        {/* Constituency — real map picker. State is the tenant's state; seat type
            (MP=PC / MLA=AC) is driven by the chosen position. CM = whole state. */}
        {level === 'state'
          ? <input className={inp} value={`Statewide — ${stateName || ''}`} disabled />
          : (
            <div className="rounded-2xl border border-gray-200 overflow-hidden">
              <MapPicker
                value={{ state_slug: stateSlug, level, constituency: constValue }}
                product={type}
                lockState lockLevel height="360px"
                onSelect={(sel) => setConstValue(sel.constituency)}
              />
            </div>
          )}
        {level !== 'state' && (
          <p className="text-[11px] text-gray-400">
            Selected {level === 'pc' ? 'parliamentary' : 'assembly'} constituency: <span className="font-semibold text-gray-700">{constValue || '— pick on the map —'}</span>
          </p>
        )}

        {/* Statewide scope, but a CM still represents one seat — record which, so
            their profile opens on it before widening to the state. */}
        {level === 'state' && (
          <>
            <div className="rounded-2xl border border-gray-200 overflow-hidden">
              <MapPicker
                value={{ state_slug: stateSlug, level: 'ac', constituency: homeValue }}
                product={type}
                lockState lockLevel height="360px"
                onSelect={(sel) => setHomeValue(sel.constituency)}
              />
            </div>
            <p className="text-[11px] text-gray-400">
              Home assembly constituency (optional): <span className="font-semibold text-gray-700">{homeValue || '— pick on the map —'}</span>
              {homeValue && (
                <button type="button" onClick={() => setHomeValue('')} className="ml-2 text-[#033A66] hover:underline font-semibold">clear</button>
              )}
            </p>
          </>
        )}

        <input className={inp} placeholder="Monitoring keywords (comma separated)" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white bg-[#033A66] disabled:opacity-60">
          {saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Add candidate')}
        </button>
      </form>
    </div>
  );
};

export default CandidatesManager;
