import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Users, Plus, Trash2, MapPin, X, CheckCircle2, Trophy, TrendingDown, Clock } from 'lucide-react';
import api from '../lib/api';
import { useTenant } from '../context/TenantContext';
import { useCandidate } from '../context/CandidateContext';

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
  const [showForm, setShowForm] = useState(false);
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
            {c.photo_url ? <img src={c.photo_url} alt={c.name} className="h-full w-full object-cover" /> : <Users className="h-5 w-5 text-gray-400" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-gray-800 truncate">{c.name}</h3>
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
          <button onClick={() => remove(c.id)} className="h-9 w-9 rounded-lg border border-gray-200 text-gray-400 hover:text-red-500 flex items-center justify-center"><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>
    );
  };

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
          <button onClick={() => setShowForm(true)}
            className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 flex items-center gap-2">
            <Plus className="h-4 w-4" /> Add candidate
          </button>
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
        <CandidateForm stateSlug={stateSlug} stateName={stateName} defaultParty={tenant?.state_config?.party_name || ''}
          onClose={() => setShowForm(false)} onDone={() => { setShowForm(false); refreshCandidates(); }} />
      )}
    </div>
  );
};

const CandidateForm = ({ stateSlug, stateName, defaultParty, onClose, onDone }) => {
  const [form, setForm] = useState({ name: '', position: 'mla', party_name: defaultParty, result: 'won', photo_url: '', keywords: '' });
  const [stateIndex, setStateIndex] = useState(null);
  const [constValue, setConstValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const level = posMeta(form.position).level;

  useEffect(() => {
    if (!stateSlug) return;
    api.get(`/map-reference/states/${stateSlug}`, { skipCandidateScope: true })
      .then((r) => setStateIndex(r.data)).catch(() => setStateIndex(null));
  }, [stateSlug]);

  const options = useMemo(() => {
    if (!stateIndex || level === 'state') return [];
    if (level === 'pc') return (stateIndex.pcs || []).map((p) => p.pc_name);
    const acs = [];
    (stateIndex.pcs || []).forEach((p) => (p.acs || []).forEach((a) => acs.push(a.ac_name)));
    return [...new Set(acs)].sort();
  }, [stateIndex, level]);

  const submit = async (e) => {
    e.preventDefault();
    if (!stateSlug) { setErr('This tenant has no state configured. Set it in Super Admin first.'); return; }
    if (level !== 'state' && !constValue) { setErr('Please select a constituency.'); return; }
    setSaving(true); setErr('');
    try {
      await api.post('/candidates', {
        name: form.name, position: form.position, party_name: form.party_name, result: form.result, photo_url: form.photo_url,
        monitoring: { default_keywords: form.keywords.split(',').map((s) => s.trim()).filter(Boolean) },
        constituency: { level, value: constValue, state_slug: stateSlug },
      });
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to add candidate.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Add candidate</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        <Field label="Name"><input className={inp} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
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

        <Field label={`Constituency (${stateName || 'state'})`}>
          {level === 'state'
            ? <input className={inp} value="Statewide (CM)" disabled />
            : <select className={inp} value={constValue} onChange={(e) => setConstValue(e.target.value)} required>
                <option value="">{options.length ? `Select ${level === 'pc' ? 'Lok Sabha PC' : 'Assembly (AC)'}…` : 'Loading constituencies…'}</option>
                {options.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>}
        </Field>

        <Field label="Photo URL (optional)"><input className={inp} value={form.photo_url} onChange={(e) => setForm({ ...form, photo_url: e.target.value })} /></Field>
        <Field label="Monitoring keywords (comma separated)">
          <input className={inp} placeholder="candidate name, aliases…" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
        </Field>

        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving} className="w-full h-10 rounded-xl font-bold text-xs text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60">
          {saving ? 'Saving…' : 'Add candidate'}
        </button>
      </form>
    </div>
  );
};

const inp = 'w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default Candidates;
