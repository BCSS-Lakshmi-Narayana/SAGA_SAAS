import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Users, Plus, Trash2, MapPin, X, CheckCircle2, Trophy, TrendingDown, Clock, Pencil, Upload, Loader2, User2, Star } from 'lucide-react';
import api, { resolveMediaUrl } from '../lib/api';
import { useTenant } from '../context/TenantContext';
import { useCandidate } from '../context/CandidateContext';
import { useRbac } from '../contexts/RbacContext';
import MapPicker from '../components/MapPicker';

// Read a File as a base64 data-URL for the disk-storage upload endpoint.
const readAsDataURL = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

const POSITIONS = [
  { value: 'cm', label: 'Chief Minister', level: 'state', group: 'Leadership' },
  { value: 'minister', label: 'Minister', level: 'ac', group: 'Leadership' },
  { value: 'mp', label: 'MP (Lok Sabha)', level: 'pc', group: 'MPs' },
  { value: 'mla', label: 'MLA (Assembly)', level: 'ac', group: 'MLAs' },
  { value: 'mlc', label: 'MLC', level: 'ac', group: 'MLAs' },
  { value: 'other', label: 'Other', level: 'ac', group: 'Others' },
];
const posMeta = (v) => POSITIONS.find((p) => p.value === v) || { label: v, group: 'Others' };
const GROUP_ORDER = ['Leadership', 'MPs', 'MLAs', 'Others'];

const RESULT = {
  won: { label: 'Won', cls: 'bg-green-100 text-green-700', Icon: Trophy },
  lost: { label: 'Lost', cls: 'bg-red-100 text-red-600', Icon: TrendingDown },
  contesting: { label: 'Contesting', cls: 'bg-amber-100 text-amber-700', Icon: Clock },
};

const Candidates = () => {
  const navigate = useNavigate();
  const { tenant } = useTenant();
  const { candidates, refreshCandidates, selectCandidate, selectedId } = useCandidate();
  const { hasFeatureAccess } = useRbac();
  const canAddCandidate = hasFeatureAccess('/candidates', 'add_candidate');
  const canEditCandidate = hasFeatureAccess('/candidates', 'edit_candidate');
  const canDeleteCandidate = hasFeatureAccess('/candidates', 'delete_candidate');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null); // candidate being edited (null = add)
  const [groupBy, setGroupBy] = useState('party'); // 'party' | 'position'

  const stateSlug = tenant?.state_config?.state_slug || '';
  const stateName = tenant?.state_config?.state || tenant?.political_config?.state || '';

  const remove = async (id) => {
    if (!window.confirm('Delete this candidate and stop monitoring them?')) return;
    await api.delete(`/candidates/${id}`);
    if (selectedId === id) selectCandidate('');
    refreshCandidates();
  };
  const open = (id) => { selectCandidate(id); navigate('/dashboard'); };

  // Candidates are a state-party ('state' type) concept — single-politician
  // tenants have no Candidate docs, and a state tenant with exactly one
  // candidate sees that candidate's profile directly on /dashboard instead
  // (see DashboardNew.js). Guard the route itself (nav link + permission are
  // already hidden) in case of a stale bookmark/direct URL.
  const hideCandidatesPage = tenant?.type === 'political' || (tenant?.type === 'state' && candidates?.length === 1);
  useEffect(() => {
    if (hideCandidatesPage) navigate('/dashboard', { replace: true });
  }, [hideCandidatesPage, navigate]);

  // Group candidates by party (default) or by position‑group.
  const groups = useMemo(() => {
    const map = new Map();
    (candidates || []).forEach((c) => {
      const key = groupBy === 'party' ? (c.party_name || 'Independent / Unknown') : posMeta(c.position).group;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    });
    let entries = [...map.entries()];
    if (groupBy === 'position') entries.sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
    else entries.sort((a, b) => b[1].length - a[1].length); // biggest party first
    return entries;
  }, [candidates, groupBy]);

  const CandidateCard = (c) => {
    const r = RESULT[c.result] || RESULT.won;
    return (
      <div key={c.id} className={`bg-white rounded-xl border p-4 ${selectedId === c.id ? 'border-orange-400 ring-1 ring-orange-200' : 'border-gray-100'}`}>
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-full bg-gray-100 overflow-hidden flex items-center justify-center flex-shrink-0">
            {c.photo_url ? <img src={resolveMediaUrl(c.photo_url)} alt={c.name} className="h-full w-full object-cover" /> : <Users className="h-5 w-5 text-gray-400" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-gray-800 truncate flex items-center gap-1.5">
                {c.name}
                {c.is_featured && <Star className="h-3.5 w-3.5 text-amber-400 fill-amber-400 shrink-0" title="Shown in dashboard widget" />}
              </h3>
              <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full flex items-center gap-1 ${r.cls}`}><r.Icon className="h-2.5 w-2.5" />{r.label}</span>
            </div>
            <p className="text-[11px] font-semibold uppercase text-orange-600">{posMeta(c.position).label}</p>
            <p className="text-xs text-gray-500 flex items-center gap-1 mt-0.5"><MapPin className="h-3 w-3" /> {c.constituency?.selected_constituency || 'No constituency'}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-gray-50">
          <button onClick={() => open(c.id)}
            className="flex-1 h-9 rounded-lg text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 flex items-center justify-center gap-1">
            <CheckCircle2 className="h-4 w-4" /> {selectedId === c.id ? 'Selected' : 'View data'}
          </button>
          {canEditCandidate && <button title="Edit" onClick={() => { setEditing(c); setShowForm(true); }} className="h-9 w-9 rounded-lg border border-gray-200 text-gray-400 hover:text-orange-600 flex items-center justify-center"><Pencil className="h-4 w-4" /></button>}
          {canDeleteCandidate && <button title="Delete" onClick={() => remove(c.id)} className="h-9 w-9 rounded-lg border border-gray-200 text-gray-400 hover:text-red-500 flex items-center justify-center"><Trash2 className="h-4 w-4" /></button>}
        </div>
      </div>
    );
  };

  if (hideCandidatesPage) return null;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-lg bg-orange-50 flex items-center justify-center"><Users className="h-5 w-5 text-orange-600" /></div>
          <div>
            <h1 className="text-xl font-bold text-gray-800">Candidates</h1>
            <p className="text-sm text-gray-500">{tenant?.state_config?.party_name || 'Party'} · {stateName} · {candidates.length} tracked</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs font-bold">
            {['party', 'position'].map((g) => (
              <button key={g} onClick={() => setGroupBy(g)}
                className={`px-3 py-2 capitalize ${groupBy === g ? 'bg-orange-600 text-white' : 'bg-white text-gray-500'}`}>
                By {g}
              </button>
            ))}
          </div>
          {canAddCandidate && (
          <button onClick={() => { setEditing(null); setShowForm(true); }}
            className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 flex items-center gap-2">
            <Plus className="h-4 w-4" /> Add candidate
          </button>
          )}
        </div>
      </div>

      {!candidates.length ? (
        <div className="text-center py-16 text-gray-300">
          <Users className="h-10 w-10 mx-auto mb-2" />
          <p className="text-sm">No candidates yet. Add your party's CM/MPs/MLAs — or winners from other parties to compare.</p>
        </div>
      ) : (
        <div className="space-y-8">
          {groups.map(([groupName, list]) => (
            <div key={groupName}>
              <div className="flex items-center gap-2 mb-3">
                <h2 className="text-sm font-black uppercase tracking-wide text-gray-700">{groupName}</h2>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">{list.length}</span>
                {groupBy === 'party' && (
                  <span className="text-[10px] text-gray-400">
                    {list.filter((c) => c.result === 'won').length} won · {list.filter((c) => c.result === 'lost').length} lost
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {list.slice().sort((a, b) => GROUP_ORDER.indexOf(posMeta(a.position).group) - GROUP_ORDER.indexOf(posMeta(b.position).group)).map(CandidateCard)}
              </div>
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <CandidateForm stateSlug={stateSlug} stateName={stateName} defaultParty={tenant?.state_config?.party_name || ''} candidate={editing}
          onClose={() => { setShowForm(false); setEditing(null); }} onDone={() => { setShowForm(false); setEditing(null); refreshCandidates(); }} />
      )}
    </div>
  );
};

const CandidateForm = ({ stateSlug, stateName, defaultParty, candidate, onClose, onDone }) => {
  const isEdit = !!candidate;
  const [form, setForm] = useState({
    name: candidate?.name || '',
    position: candidate?.position || 'mla',
    party_name: candidate?.party_name || defaultParty,
    result: candidate?.result || 'won',
    photo_url: candidate?.photo_url || '',
    keywords: (candidate?.monitoring?.default_keywords || []).join(', '),
    is_featured: candidate?.is_featured || false,
    // Verified voter/booth reference JSON (same shape as AP.Blura.Saga). Pre-fill
    // from the stored data on edit so it round-trips cleanly.
    voterProfileJson: candidate?.voter_profile ? JSON.stringify(candidate.voter_profile, null, 2) : '',
    boothJson: candidate?.booth_data?.booths?.length ? JSON.stringify(candidate.booth_data.booths, null, 2) : '',
    totalBooths: candidate?.booth_data?.total_booths ? String(candidate.booth_data.total_booths) : '',
  });
  const originalConst = candidate?.constituency?.selected_constituency || '';
  const [constValue, setConstValue] = useState(originalConst);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const level = posMeta(form.position).level;

  // Photo upload → disk storage on the saga backend (same as super-admin / branding).
  const photoInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState('');
  const handlePhoto = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setErr('Please select an image file.'); return; }
    if (file.size > 5 * 1024 * 1024) { setErr('Image too large (max 5MB).'); return; }
    setUploading(true); setErr('');
    try {
      const dataUrl = await readAsDataURL(file);
      setPreview(dataUrl);
      const r = await api.post('/candidates/photo-upload', { image: dataUrl });
      setForm((f) => ({ ...f, photo_url: r.data.url || f.photo_url }));
    } catch (e) {
      setErr(e.response?.data?.message || 'Photo upload failed.');
      setPreview('');
    } finally { setUploading(false); }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!stateSlug) { setErr('This tenant has no state configured. Set it in Super Admin first.'); return; }
    if (level !== 'state' && !constValue) { setErr('Please select a constituency on the map.'); return; }
    setSaving(true); setErr('');
    const monitoring = { default_keywords: form.keywords.split(',').map((s) => s.trim()).filter(Boolean) };

    // Optional verified voter/booth JSON (AP.Blura.Saga shape). Parse + validate
    // here so a typo shows a friendly message instead of failing server-side.
    let voter_profile = null;
    if (form.voterProfileJson.trim()) {
      try { voter_profile = JSON.parse(form.voterProfileJson); }
      catch { setErr('Voter Profile JSON is not valid JSON — please check and try again.'); setSaving(false); return; }
    }
    let booth_data = { booths: [], total_booths: 0 };
    if (form.boothJson.trim()) {
      let parsed;
      try { parsed = JSON.parse(form.boothJson); }
      catch { setErr('Booth Data JSON is not valid JSON — please check and try again.'); setSaving(false); return; }
      // Accept either the raw booth array (AP file format) or { booths, total_booths }.
      const booths = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.booths) ? parsed.booths : []);
      const total = Number(form.totalBooths) || Number(parsed?.total_booths) || booths.length;
      booth_data = { booths, total_booths: total };
    }

    try {
      if (isEdit) {
        await api.put(`/candidates/${candidate.id}`, {
          name: form.name, position: form.position, party_name: form.party_name,
          result: form.result, photo_url: form.photo_url, monitoring,
          is_featured: form.is_featured, voter_profile, booth_data,
        });
        const levelChanged = (candidate?.constituency?.constituency_level || 'ac') !== level;
        if (level !== 'state' && (constValue !== originalConst || levelChanged)) {
          await api.put(`/candidates/${candidate.id}/constituency`, { level, value: constValue, state_slug: stateSlug });
        } else if (level === 'state' && candidate?.constituency?.constituency_level !== 'state') {
          await api.put(`/candidates/${candidate.id}/constituency`, { level: 'state', value: '', state_slug: stateSlug });
        }
      } else {
        await api.post('/candidates', {
          name: form.name, position: form.position, party_name: form.party_name, result: form.result,
          photo_url: form.photo_url, monitoring, is_featured: form.is_featured,
          voter_profile, booth_data,
          constituency: { level, value: constValue, state_slug: stateSlug },
        });
      }
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || `Failed to ${isEdit ? 'update' : 'add'} candidate.`);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl p-6 space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">{isEdit ? 'Edit' : 'Add'} candidate <span className="text-gray-400 font-normal">· {stateName || 'state'}</span></h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
         <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-gray-200 bg-gray-50/50 cursor-pointer">
          <input type="checkbox" className="h-4 w-4 rounded border-gray-300 text-orange-600 focus:ring-orange-500"
            checked={form.is_featured} onChange={(e) => setForm({ ...form, is_featured: e.target.checked })} />
          <span className="text-xs font-bold text-gray-700">Show in dashboard widget</span>
          <span className="text-[11px] text-gray-400">— features this leader's photo in the dashboard header</span>
        </label>
        
        <Field label="Name"><input className={inp} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>

        {/* Candidate photo — direct upload to disk storage. */}
        <div className="flex items-center gap-3">
          <div className="h-16 w-16 rounded-xl bg-gray-50 border border-gray-200 overflow-hidden flex items-center justify-center shrink-0">
            {(preview || form.photo_url)
              ? <img src={preview || resolveMediaUrl(form.photo_url)} alt="" className="h-full w-full object-cover" />
              : <User2 className="h-6 w-6 text-gray-300" />}
          </div>
          <div className="flex-1">
            <input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => handlePhoto(e.target.files?.[0])} />
            <button type="button" onClick={() => photoInput.current?.click()} disabled={uploading}
              className="h-9 px-3 rounded-lg text-xs font-bold text-orange-700 border border-orange-300 bg-orange-50 hover:bg-orange-100 disabled:opacity-60 flex items-center gap-2">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {uploading ? 'Uploading…' : (form.photo_url ? 'Change photo' : 'Upload photo')}
            </button>
            <p className="text-[11px] text-gray-400 mt-1.5">JPG / PNG / WebP · max 5MB.</p>
          </div>
        </div>

       

        <div className="grid grid-cols-3 gap-3">
          <Field label="Position">
            <select className={inp} value={form.position} onChange={(e) => { setForm({ ...form, position: e.target.value }); setConstValue(''); }}>
              {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </Field>
          <Field label="Party"><input className={inp} placeholder="any party" value={form.party_name} onChange={(e) => setForm({ ...form, party_name: e.target.value })} /></Field>
          <Field label="Result">
            <select className={inp} value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })}>
              <option value="won">Won</option><option value="lost">Lost</option><option value="contesting">Contesting</option>
            </select>
          </Field>
        </div>

        {/* Constituency — real map picker (state fixed to tenant; seat type driven by position). */}
        <Field label={`Constituency (${stateName || 'state'})`}>
          {level === 'state'
            ? <input className={inp} value={`Statewide — ${stateName || ''}`} disabled />
            : (
              <div className="rounded-2xl border border-gray-200 overflow-hidden">
                <MapPicker
                  value={{ state_slug: stateSlug, level, constituency: constValue }}
                  lockState lockLevel height="340px"
                  onSelect={(sel) => setConstValue(sel.constituency)}
                />
              </div>
            )}
        </Field>
        {level !== 'state' && (
          <p className="text-[11px] text-gray-400">
            Selected {level === 'pc' ? 'parliamentary' : 'assembly'} constituency: <span className="font-semibold text-gray-700">{constValue || '— pick on the map —'}</span>
          </p>
        )}

        <Field label="Monitoring keywords (comma separated)">
          <input className={inp} placeholder="candidate name, aliases…" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
        </Field>

        {level !== 'state' && (
          <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50/40 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-500 uppercase tracking-widest">Voter &amp; Booth Data (optional)</span>
              <span className="text-[10px] text-gray-400">same JSON format as AP.Blura.Saga</span>
            </div>
            <p className="text-[11px] text-gray-400 leading-relaxed">
              Paste verified voter/booth JSON for this candidate's constituency. It powers the Demographic Overview
              and the booth-level drill-down on their profile, and is stored privately for your organisation only.
            </p>
            <Field label="Voter Profile JSON">
              <textarea
                className={ta}
                rows={5}
                placeholder={'{ "electors_total": 225977, "electors_male": 112707, "electors_female": 113252, "electors_other": 18, "socio_economic": { … }, "election_2024": { … } }'}
                value={form.voterProfileJson}
                onChange={(e) => setForm({ ...form, voterProfileJson: e.target.value })}
              />
            </Field>
            <Field label="Booth Data JSON (array of booths)">
              <textarea
                className={ta}
                rows={5}
                placeholder={'[ { "part": 1, "locality": "…", "polling_station": "…", "electors_male": 330, "electors_female": 301, "electors_total": 680, "electors_third_gender": null, "electors_unclassified": 49 } ]'}
                value={form.boothJson}
                onChange={(e) => setForm({ ...form, boothJson: e.target.value })}
              />
            </Field>
            <Field label="Total official booths (for coverage %)">
              <input className={inp} type="number" min="0" placeholder="e.g. 240" value={form.totalBooths} onChange={(e) => setForm({ ...form, totalBooths: e.target.value })} />
            </Field>
          </div>
        )}

        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
          {saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Add candidate')}
        </button>
      </form>
    </div>
  );
};

const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
const ta = 'w-full px-3 py-2 text-[11px] font-mono leading-relaxed border border-gray-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/20 resize-y';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default Candidates;
