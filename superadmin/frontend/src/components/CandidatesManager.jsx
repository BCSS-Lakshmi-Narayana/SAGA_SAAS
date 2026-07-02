import React, { useState, useEffect, useMemo } from 'react';
import axios from 'axios';
import { Plus, Trash2, X, Users, MapPin } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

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

  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-[#033A66]" />
          <h3 className="font-bold text-gray-800">Candidates <span className="text-gray-400 font-normal">· {stateName || 'state'}</span></h3>
        </div>
        <button onClick={() => setShowForm(true)} disabled={!stateSlug}
          className="h-9 px-4 rounded-lg text-xs font-bold text-white bg-[#033A66] disabled:opacity-50 flex items-center gap-2">
          <Plus className="h-4 w-4" /> Add candidate
        </button>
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
                <button onClick={() => remove(c.id)} className="text-gray-300 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        )}

      {showForm && (
        <AddCandidate apiBase={apiBase} auth={auth} stateSlug={stateSlug} stateName={stateName}
          onClose={() => setShowForm(false)} onDone={() => { setShowForm(false); load(); }} />
      )}
    </div>
  );
};

const AddCandidate = ({ apiBase, auth, stateSlug, stateName, onClose, onDone }) => {
  const [form, setForm] = useState({ name: '', position: 'mla', party_name: '', result: 'won', keywords: '' });
  const [stateIndex, setStateIndex] = useState(null);
  const [constValue, setConstValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const level = (POSITIONS.find((p) => p.value === form.position) || {}).level || 'ac';

  useEffect(() => {
    if (!stateSlug) return;
    axios.get(`${API_URL}/api/map-reference/states/${stateSlug}`, auth)
      .then((r) => setStateIndex(r.data)).catch(() => setStateIndex(null));
  }, [stateSlug, auth]);

  const options = useMemo(() => {
    if (!stateIndex || level === 'state') return [];
    if (level === 'pc') return (stateIndex.pcs || []).map((p) => p.pc_name);
    const acs = [];
    (stateIndex.pcs || []).forEach((p) => (p.acs || []).forEach((a) => acs.push(a.ac_name)));
    return [...new Set(acs)].sort();
  }, [stateIndex, level]);

  const submit = async (e) => {
    e.preventDefault();
    if (level !== 'state' && !constValue) { setErr('Select a constituency.'); return; }
    setSaving(true); setErr('');
    try {
      await axios.post(`${apiBase}/candidates`, {
        name: form.name, position: form.position, party_name: form.party_name, result: form.result,
        monitoring: { default_keywords: form.keywords.split(',').map((s) => s.trim()).filter(Boolean) },
        constituency: { level, value: constValue, state_slug: stateSlug },
      }, auth);
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to add candidate.');
      setSaving(false);
    }
  };

  const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit} className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Add candidate</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <input className={inp} placeholder="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div className="grid grid-cols-3 gap-2">
          <select className={inp} value={form.position} onChange={(e) => { setForm({ ...form, position: e.target.value }); setConstValue(''); }}>
            {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <input className={inp} placeholder="Party" value={form.party_name} onChange={(e) => setForm({ ...form, party_name: e.target.value })} />
          <select className={inp} value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })}>
            <option value="won">Won</option><option value="lost">Lost</option><option value="contesting">Contesting</option>
          </select>
        </div>
        {level === 'state'
          ? <input className={inp} value={`Statewide — ${stateName || ''}`} disabled />
          : <select className={inp} value={constValue} onChange={(e) => setConstValue(e.target.value)} required>
              <option value="">{options.length ? `Select ${level === 'pc' ? 'PC' : 'AC'}…` : 'Loading…'}</option>
              {options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>}
        <input className={inp} placeholder="Monitoring keywords (comma separated)" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white bg-[#033A66] disabled:opacity-60">
          {saving ? 'Saving…' : 'Add candidate'}
        </button>
      </form>
    </div>
  );
};

export default CandidatesManager;
