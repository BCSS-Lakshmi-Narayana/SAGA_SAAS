import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, Trash2, AlertTriangle, CheckCircle2, Loader2,
  Scale, Shield, Edit3, X, Save, ChevronDown, ChevronRight
} from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const PLATFORMS = ['x', 'youtube', 'facebook', 'instagram'];
const SEVERITIES = ['Low', 'Medium', 'High'];

const emptyForm = () => ({
  category_id: '',
  definition: '',
  severity_level: 'Medium',
  is_active: true,
  legal_sections: [],
  platform_policies: { x: [], youtube: [], facebook: [], instagram: [] },
  districts: [],
});

const severityChip = (s) =>
  s === 'High' ? 'bg-red-100 text-red-700'
    : s === 'Medium' ? 'bg-amber-100 text-amber-700'
      : 'bg-emerald-100 text-emerald-700';

const PoliciesManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );
  const isPolice = type === 'police';
  const tenantState = isPolice ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = isPolice ? (tenant?.police_config?.districts || []) : [];

  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [expanded, setExpanded] = useState(null);

  // Editor state: null = closed, {} = create, {...policy} = edit
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm());
  const [saving, setSaving] = useState(false);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const normalizePlatformPolicies = (pp) => {
    const out = { x: [], youtube: [], facebook: [], instagram: [] };
    if (!pp) return out;
    for (const p of PLATFORMS) out[p] = Array.isArray(pp[p]) ? pp[p] : [];
    return out;
  };

  const fetchPolicies = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await axios.get(`${apiBase}/policies`, { headers: authHeaders });
      // orchestrator → { ok, policies: { success, count, data:[...] } }; be tolerant of shapes
      const p = res.data?.policies ?? res.data;
      const list = Array.isArray(p) ? p : (p?.data ?? []);
      setPolicies(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load policy mappings');
      setPolicies([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchPolicies(); }, [fetchPolicies]);

  const openCreate = () => { setForm(emptyForm()); setEditing({}); };
  const openEdit = (p) => {
    setForm({
      category_id: p.category_id || '',
      definition: p.definition || '',
      severity_level: p.severity_level || 'Medium',
      is_active: p.is_active !== false,
      legal_sections: (p.legal_sections || []).map((s) => ({ id: s.id || '', code: s.code || '', title: s.title || '' })),
      platform_policies: normalizePlatformPolicies(p.platform_policies),
      districts: p.districts || [],
    });
    setEditing(p);
  };
  const closeEditor = () => { setEditing(null); setForm(emptyForm()); };

  // ── legal sections row helpers ──
  const addSection = () => setForm((f) => ({ ...f, legal_sections: [...f.legal_sections, { id: '', code: '', title: '' }] }));
  const updateSection = (i, key, val) => setForm((f) => {
    const ls = [...f.legal_sections]; ls[i] = { ...ls[i], [key]: val }; return { ...f, legal_sections: ls };
  });
  const removeSection = (i) => setForm((f) => ({ ...f, legal_sections: f.legal_sections.filter((_, idx) => idx !== i) }));

  // ── platform policy row helpers ──
  const addPolicyRow = (plat) => setForm((f) => ({ ...f, platform_policies: { ...f.platform_policies, [plat]: [...f.platform_policies[plat], { id: '', name: '' }] } }));
  const updatePolicyRow = (plat, i, key, val) => setForm((f) => {
    const arr = [...f.platform_policies[plat]]; arr[i] = { ...arr[i], [key]: val };
    return { ...f, platform_policies: { ...f.platform_policies, [plat]: arr } };
  });
  const removePolicyRow = (plat, i) => setForm((f) => ({ ...f, platform_policies: { ...f.platform_policies, [plat]: f.platform_policies[plat].filter((_, idx) => idx !== i) } }));

  const handleSave = async () => {
    if (!form.category_id.trim()) return showToast('Category ID is required', 'error');
    if (!form.definition.trim()) return showToast('Definition is required', 'error');
    if (isPolice && (form.districts || []).length === 0) return showToast('Select at least one district', 'error');
    setSaving(true);
    // Clean payload: auto-derive section id, drop empty rows
    const legal_sections = form.legal_sections
      .filter((s) => s.code && s.code.trim())
      .map((s) => ({ id: s.id?.trim() || `BNS_${String(s.code).trim().replace(/[^0-9A-Za-z]/g, '_')}`, code: String(s.code).trim(), title: (s.title || '').trim() }));
    const platform_policies = {};
    for (const plat of PLATFORMS) {
      platform_policies[plat] = (form.platform_policies[plat] || [])
        .filter((p) => p.id && p.id.trim())
        .map((p) => ({ id: p.id.trim(), name: (p.name || '').trim() }));
    }
    const payload = {
      category_id: form.category_id.trim(),
      definition: form.definition.trim(),
      severity_level: form.severity_level,
      is_active: form.is_active,
      legal_sections,
      platform_policies,
      ...(isPolice ? { state: tenantState, districts: form.districts } : {}),
    };
    try {
      if (editing && editing._id) {
        await axios.put(`${apiBase}/policies/${editing._id}`, payload, { headers: authHeaders });
        showToast('Policy mapping updated');
      } else {
        await axios.post(`${apiBase}/policies`, payload, { headers: authHeaders });
        showToast('Policy mapping created');
      }
      closeEditor();
      fetchPolicies(true);
    } catch (err) {
      showToast(err.response?.data?.message || err.response?.data?.error || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p) => {
    if (!window.confirm(`Delete policy category "${p.category_id}"? This affects analysis legal-section/policy resolution for this tenant.`)) return;
    setBusyId(p._id);
    setPolicies((prev) => prev.filter((x) => x._id !== p._id));
    try {
      await axios.delete(`${apiBase}/policies/${p._id}`, { headers: authHeaders });
      showToast('Policy mapping deleted');
    } catch (err) {
      showToast(err.response?.data?.message || 'Delete failed', 'error');
      fetchPolicies(true);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {toast && (
        <div className={`fixed top-6 right-6 z-[60] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-lg font-bold text-gray-800">Policy Manager</h3>
          <p className="text-xs text-gray-500">Category → BNS legal sections + platform-policy mappings. Drives this tenant's analysis (legal sections & violated policies in reports). Tenant-isolated.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchPolicies(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={openCreate} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Add Category
          </button>
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="flex items-center justify-center py-16 gap-3 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading policy mappings…</span>
        </div>
      ) : error ? (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      ) : policies.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-gray-200 rounded-xl">
          <Scale className="h-7 w-7 text-gray-300 mx-auto mb-2" />
          <p className="text-sm text-gray-500 font-medium">No policy mappings for this tenant yet.</p>
          <button onClick={openCreate} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
            <Plus className="h-3.5 w-3.5" /> Add a category
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {policies.map((p) => {
            const open = expanded === p._id;
            const sectionCodes = (p.legal_sections || []).map((s) => s.code).join(', ');
            return (
              <div key={p._id} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between gap-3 p-4">
                  <button onClick={() => setExpanded(open ? null : p._id)} className="flex items-center gap-3 min-w-0 text-left flex-1">
                    {open ? <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" /> : <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-gray-800">{p.category_id}</span>
                        <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${severityChip(p.severity_level)}`}>{p.severity_level}</span>
                        {p.is_active === false && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-gray-200 text-gray-500">Inactive</span>}
                      </div>
                      <p className="text-[11px] text-gray-500 truncate">{sectionCodes ? `BNS ${sectionCodes}` : 'No legal sections'} · {p.definition?.slice(0, 90)}</p>
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button onClick={() => openEdit(p)} title="Edit" className="h-8 w-8 flex items-center justify-center rounded-lg text-blue-600 hover:bg-blue-50">
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button onClick={() => handleDelete(p)} disabled={busyId === p._id} title="Delete" className="h-8 w-8 flex items-center justify-center rounded-lg text-red-500 hover:bg-red-50 disabled:opacity-40">
                      {busyId === p._id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                {open && (
                  <div className="px-4 pb-4 pt-1 border-t border-gray-100 space-y-3 text-xs">
                    <p className="text-gray-600">{p.definition}</p>
                    <div>
                      <p className="font-bold text-gray-700 flex items-center gap-1 mb-1"><Scale className="h-3 w-3" /> Legal Sections</p>
                      <div className="flex flex-wrap gap-1.5">
                        {(p.legal_sections || []).length === 0 ? <span className="text-gray-400">none</span> :
                          p.legal_sections.map((s, i) => <span key={i} className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100">{s.code} — {s.title}</span>)}
                      </div>
                    </div>
                    <div>
                      <p className="font-bold text-gray-700 flex items-center gap-1 mb-1"><Shield className="h-3 w-3" /> Platform Policies</p>
                      <div className="grid grid-cols-2 gap-2">
                        {PLATFORMS.map((plat) => {
                          const arr = (p.platform_policies && p.platform_policies[plat]) || [];
                          return (
                            <div key={plat} className="bg-gray-50 rounded-lg p-2">
                              <p className="font-semibold text-gray-500 uppercase text-[10px] mb-1">{plat}</p>
                              {arr.length === 0 ? <span className="text-gray-400">—</span> :
                                arr.map((pol, i) => <div key={i} className="text-gray-700">{pol.name || pol.id}</div>)}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Editor drawer */}
      {editing && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={closeEditor}>
          <div className="w-full max-w-2xl h-full bg-white shadow-2xl overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 bg-white border-b px-6 py-4 flex items-center justify-between z-10">
              <h3 className="text-base font-bold text-gray-800">{editing._id ? `Edit "${editing.category_id}"` : 'New Policy Category'}</h3>
              <button onClick={closeEditor} className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 mb-1">Category ID</label>
                  <input value={form.category_id} disabled={!!editing._id}
                    onChange={(e) => setForm((f) => ({ ...f, category_id: e.target.value }))}
                    placeholder="e.g. Hate_Speech"
                    className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg disabled:bg-gray-50 disabled:text-gray-500 focus:outline-none focus:ring-2 focus:ring-[#033A66]/30" />
                  {editing._id && <p className="text-[10px] text-gray-400 mt-1">Category ID can't be changed after creation.</p>}
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 mb-1">Severity</label>
                  <select value={form.severity_level} onChange={(e) => setForm((f) => ({ ...f, severity_level: e.target.value }))}
                    className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#033A66]/30">
                    {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-gray-600 mb-1">Definition (used as LLM prompt context)</label>
                <textarea value={form.definition} onChange={(e) => setForm((f) => ({ ...f, definition: e.target.value }))}
                  rows={3} placeholder="What this category covers…"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#033A66]/30" />
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={form.is_active} onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))} className="h-4 w-4 rounded" />
                Active (included in analysis & LLM category list)
              </label>

              {isPolice && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">State</label>
                    <input disabled value={tenantState || 'No state assigned'}
                      className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg bg-gray-50 text-gray-500" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">Districts</label>
                    <DistrictMultiSelect options={tenantDistricts} value={form.districts} onChange={(v) => setForm((f) => ({ ...f, districts: v }))} />
                  </div>
                </div>
              )}

              {/* Legal sections */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[11px] font-bold text-gray-600 flex items-center gap-1"><Scale className="h-3.5 w-3.5" /> Legal Sections (BNS)</p>
                  <button onClick={addSection} className="text-[11px] font-bold text-[#033A66] hover:underline flex items-center gap-1"><Plus className="h-3 w-3" /> Add section</button>
                </div>
                <div className="space-y-2">
                  {form.legal_sections.length === 0 && <p className="text-[11px] text-gray-400">No sections.</p>}
                  {form.legal_sections.map((s, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input value={s.code} onChange={(e) => updateSection(i, 'code', e.target.value)} placeholder="Code (196)" className="w-24 h-8 px-2 text-xs border border-gray-200 rounded-lg" />
                      <input value={s.title} onChange={(e) => updateSection(i, 'title', e.target.value)} placeholder="Title" className="flex-1 h-8 px-2 text-xs border border-gray-200 rounded-lg" />
                      <button onClick={() => removeSection(i)} className="h-7 w-7 flex items-center justify-center rounded text-red-500 hover:bg-red-50"><X className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Platform policies */}
              <div>
                <p className="text-[11px] font-bold text-gray-600 flex items-center gap-1 mb-2"><Shield className="h-3.5 w-3.5" /> Platform Policies</p>
                <div className="space-y-3">
                  {PLATFORMS.map((plat) => (
                    <div key={plat} className="border border-gray-100 rounded-lg p-3 bg-gray-50/50">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[11px] font-bold text-gray-500 uppercase">{plat}</span>
                        <button onClick={() => addPolicyRow(plat)} className="text-[11px] font-bold text-[#033A66] hover:underline flex items-center gap-1"><Plus className="h-3 w-3" /> Add</button>
                      </div>
                      <div className="space-y-1.5">
                        {(form.platform_policies[plat] || []).length === 0 && <p className="text-[11px] text-gray-400">none</p>}
                        {(form.platform_policies[plat] || []).map((pol, i) => (
                          <div key={i} className="flex items-center gap-2">
                            <input value={pol.id} onChange={(e) => updatePolicyRow(plat, i, 'id', e.target.value)} placeholder="POLICY_ID" className="w-40 h-8 px-2 text-xs border border-gray-200 rounded-lg" />
                            <input value={pol.name} onChange={(e) => updatePolicyRow(plat, i, 'name', e.target.value)} placeholder="Display name" className="flex-1 h-8 px-2 text-xs border border-gray-200 rounded-lg" />
                            <button onClick={() => removePolicyRow(plat, i)} className="h-7 w-7 flex items-center justify-center rounded text-red-500 hover:bg-red-50"><X className="h-3.5 w-3.5" /></button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="sticky bottom-0 bg-white border-t px-6 py-4 flex justify-end gap-2">
              <button onClick={closeEditor} className="px-4 py-2 rounded-xl text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-100">Cancel</button>
              <button onClick={handleSave} disabled={saving} className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] disabled:opacity-50">
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PoliciesManager;
