import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import {
  Users, UserPlus, ShieldCheck, Check, Save, X, Pencil, Trash2,
  Loader2, AlertTriangle, CheckCircle2, Crown
} from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const ROLES = [
  { value: 'admin', label: 'Admin' },
  { value: 'level-1', label: 'Officer' }
];
const roleLabel = (r) => ROLES.find((x) => x.value === r)?.label || (r === 'superadmin' ? 'Admin' : r);
const roleBadge = (r) => {
  if (r === 'admin' || r === 'superadmin') return 'bg-purple-100 text-purple-700 border-purple-200';
  return 'bg-gray-100 text-gray-600 border-gray-200';
};
const initials = (name, email) => {
  const s = (name || email || '?').trim();
  const parts = s.split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || s[0]?.toUpperCase() || '?';
};

const emptyUserForm = { full_name: '', email: '', password: '', role: 'level-1', districts: [] };

// Clusters a page's features by their optional `group` (e.g. Settings' features
// carry group: 'Configuration' | 'Profiles' | ... to mirror the tenant app's own
// Settings tabs). Ungrouped features come first as a single unlabeled bucket.
const groupFeatures = (features = []) => {
  const order = [];
  const byGroup = {};
  features.forEach((feat) => {
    const key = feat.group || '';
    if (!byGroup[key]) { byGroup[key] = []; order.push(key); }
    byGroup[key].push(feat);
  });
  return order.map((group) => ({ group: group || null, features: byGroup[group] }));
};

const AccessManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  // Police tenants are scoped to one state + a set of assigned districts (from
  // onboarding) — officers pick from those districts; state is fixed, not chosen.
  const tenantState = type === 'police' ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = type === 'police' ? (tenant?.police_config?.districts || []) : [];

  const [users, setUsers] = useState([]);
  const [pages, setPages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [permissions, setPermissions] = useState({});
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState(emptyUserForm);
  const [creating, setCreating] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState(emptyUserForm);
  const [savingUser, setSavingUser] = useState(false);

  const showToast = (msg, kind = 'success') => { setToast({ msg, kind }); setTimeout(() => setToast(null), 3000); };

  const selectedUser = useMemo(() => users.find((u) => u.id === selectedUserId) || null, [users, selectedUserId]);
  const isAdmin = ['admin', 'superadmin'].includes(selectedUser?.role);

  const fetchInitial = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [uRes, pRes] = await Promise.all([
        axios.get(`${apiBase}/users`, { headers: authHeaders }),
        axios.get(`${apiBase}/access-pages`, { headers: authHeaders })
      ]);
      setUsers(uRes.data?.users ?? uRes.data ?? []);
      setPages(pRes.data?.pages ?? pRes.data ?? []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load access management data');
    } finally {
      setLoading(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchInitial(); }, [fetchInitial]);

  const loadPermissions = useCallback(async (userId) => {
    setLoadingPerms(true);
    try {
      const res = await axios.get(`${apiBase}/users/${userId}/permissions`, { headers: authHeaders });
      setPermissions(res.data?.permissions || {});
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to load permissions', 'error');
      setPermissions({});
    } finally {
      setLoadingPerms(false);
    }
  }, [apiBase, authHeaders]);

  const selectUser = (userId) => {
    setSelectedUserId(userId);
    setPermissions({});
    if (userId) loadPermissions(userId);
  };

  const featuresFor = (page) => (page.features || []).map((f) => f.id);

  const togglePage = (page) => {
    if (isAdmin) return;
    setPermissions((prev) => {
      const cur = prev[page.path];
      if (cur?.enabled) {
        const next = { ...prev };
        next[page.path] = { enabled: false, features: [] };
        return next;
      }
      // Enabling: turn on all features (validator requires ≥1 for feature pages).
      return { ...prev, [page.path]: { enabled: true, features: featuresFor(page) } };
    });
  };

  const toggleFeature = (page, featureId) => {
    if (isAdmin) return;
    setPermissions((prev) => {
      const cur = prev[page.path] || { enabled: true, features: [] };
      const has = cur.features.includes(featureId);
      const features = has ? cur.features.filter((f) => f !== featureId) : [...cur.features, featureId];
      // Removing the last feature disables the page (matches the backend validator).
      if (features.length === 0) return { ...prev, [page.path]: { enabled: false, features: [] } };
      return { ...prev, [page.path]: { enabled: true, features } };
    });
  };

  const savePermissions = async () => {
    if (!selectedUserId || isAdmin) return;
    setSaving(true);
    try {
      await axios.put(`${apiBase}/users/${selectedUserId}/permissions`, { permissions }, { headers: authHeaders });
      showToast('Permissions saved');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to save permissions', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!createForm.full_name.trim() || !createForm.email.trim() || !createForm.password) {
      showToast('Name, email and password are required', 'error'); return;
    }
    if (type === 'police' && createForm.role !== 'admin' && createForm.districts.length === 0) {
      showToast('Select at least one district for this role', 'error'); return;
    }
    setCreating(true);
    try {
      const payload = { ...createForm };
      if (type === 'police') payload.state = tenantState;
      await axios.post(`${apiBase}/users`, payload, { headers: authHeaders });
      showToast('Officer created');
      setCreateOpen(false);
      setCreateForm(emptyUserForm);
      await fetchInitial();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to create officer', 'error');
    } finally {
      setCreating(false);
    }
  };

  const openEdit = () => {
    if (!selectedUser) return;
    setEditForm({
      full_name: selectedUser.full_name || '',
      email: selectedUser.email || '',
      password: '',
      role: selectedUser.role || 'level-1',
      districts: selectedUser.districts || []
    });
    setEditOpen(true);
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    if (type === 'police' && editForm.role !== 'admin' && editForm.districts.length === 0) {
      showToast('Select at least one district for this role', 'error'); return;
    }
    setSavingUser(true);
    try {
      const payload = { full_name: editForm.full_name, email: editForm.email, role: editForm.role };
      if (editForm.password && editForm.password.trim()) payload.password = editForm.password;
      if (type === 'police') {
        payload.state = tenantState;
        payload.districts = editForm.districts;
      }
      await axios.put(`${apiBase}/users/${selectedUserId}`, payload, { headers: authHeaders });
      showToast('Officer updated');
      setEditOpen(false);
      await fetchInitial();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update officer', 'error');
    } finally {
      setSavingUser(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedUser) return;
    if (!window.confirm(`Delete officer "${selectedUser.full_name || selectedUser.email}"? This removes their access permanently.`)) return;
    try {
      await axios.delete(`${apiBase}/users/${selectedUserId}`, { headers: authHeaders });
      showToast('Officer deleted');
      setSelectedUserId('');
      setPermissions({});
      await fetchInitial();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete officer', 'error');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 gap-3 text-gray-500">
        <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading access management…</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
        <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {toast && (
        <div className={`fixed top-6 right-6 z-[70] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          {toast.msg}
        </div>
      )}

      <div className="flex items-center gap-2.5">
        <div className="h-10 w-10 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
          <ShieldCheck className="h-5 w-5 text-[#033A66]" />
        </div>
        <div>
          <h3 className="text-lg font-bold text-gray-800">Access Management</h3>
          <p className="text-xs text-gray-500">Create officers for this tenant and assign page &amp; feature-level permissions.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
        {/* Officers */}
        <div className="rounded-xl border border-gray-200 bg-white">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <div className="flex items-center gap-2"><Users className="h-4 w-4 text-gray-500" /><h4 className="text-sm font-bold text-gray-800">Officers</h4></div>
            <button onClick={() => { setCreateForm(emptyUserForm); setCreateOpen(true); }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
              <UserPlus className="h-3.5 w-3.5" /> New
            </button>
          </div>
          <div className="p-2 max-h-[520px] overflow-y-auto">
            {users.length === 0 ? (
              <p className="text-xs text-gray-400 text-center py-8">No officers yet.</p>
            ) : users.map((u) => (
              <button key={u.id} onClick={() => selectUser(u.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition
                  ${selectedUserId === u.id ? 'bg-gray-100' : 'hover:bg-gray-50'}`}>
                <span className="h-9 w-9 flex-shrink-0 rounded-full bg-gray-200 text-gray-600 text-xs font-bold flex items-center justify-center">{initials(u.full_name, u.email)}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-gray-800 truncate">{u.full_name || u.email}</span>
                    {u.role === 'admin' && <Crown className="h-3 w-3 text-purple-500 flex-shrink-0" />}
                  </span>
                  <span className="block text-[11px] text-gray-400 truncate">{u.email}</span>
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Module Permissions */}
        <div className="rounded-xl border border-gray-200 bg-white">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h4 className="text-sm font-bold text-gray-800">Module Permissions</h4>
            {selectedUser && (
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${roleBadge(selectedUser.role)}`}>{roleLabel(selectedUser.role)}</span>
                <button onClick={openEdit} title="Edit officer" className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-[#033A66] hover:bg-gray-100 transition"><Pencil className="h-4 w-4" /></button>
                <button onClick={handleDelete} title="Delete officer" className="h-8 w-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-red-600 hover:bg-gray-100 transition"><Trash2 className="h-4 w-4" /></button>
              </div>
            )}
          </div>

          {!selectedUser ? (
            <div className="flex flex-col items-center justify-center text-center py-20 px-6">
              <div className="h-14 w-14 rounded-full bg-gray-100 flex items-center justify-center mb-3"><Users className="h-6 w-6 text-gray-400" /></div>
              <p className="text-sm font-bold text-gray-700">No Officer Selected</p>
              <p className="text-xs text-gray-400 mt-1">Choose an officer from the left to manage their permissions.</p>
            </div>
          ) : loadingPerms ? (
            <div className="flex items-center justify-center py-16 gap-3 text-gray-500"><Loader2 className="h-5 w-5 animate-spin" /><span className="text-sm">Loading permissions…</span></div>
          ) : isAdmin ? (
            <div className="p-6">
              <div className="flex items-start gap-2.5 p-4 rounded-xl bg-purple-50/60 border border-purple-100 text-xs text-purple-800">
                <Crown className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <p>This is the <span className="font-bold">tenant admin</span> — they have full access to every page and feature. Their permissions can't be restricted.</p>
              </div>
            </div>
          ) : (
            <>
              <div className="p-3 space-y-2 max-h-[480px] overflow-y-auto">
                {pages.map((page) => {
                  const perm = permissions[page.path] || { enabled: false, features: [] };
                  const feats = page.features || [];
                  return (
                    <div key={page.path} className={`rounded-xl border px-3 py-2.5 transition ${perm.enabled ? 'border-[#033A66]/30 bg-[#033A66]/5' : 'border-gray-200'}`}>
                      <div className="flex items-center justify-between">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-gray-800">{page.name}</p>
                          <p className="text-[11px] text-gray-400">{page.path}</p>
                        </div>
                        <button type="button" onClick={() => togglePage(page)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${perm.enabled ? 'bg-[#033A66]' : 'bg-gray-300'}`}>
                          <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${perm.enabled ? 'translate-x-4' : 'translate-x-0.5'}`} />
                        </button>
                      </div>
                      {perm.enabled && feats.length > 0 && (
                        <div className="mt-2.5 pt-2.5 border-t border-gray-100 space-y-2">
                          {groupFeatures(feats).map(({ group, features }) => (
                            <div key={group || '_ungrouped'}>
                              {group && <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">{group}</p>}
                              <div className="flex flex-wrap gap-1.5">
                                {features.map((f) => {
                                  const on = perm.features.includes(f.id);
                                  return (
                                    <button key={f.id} type="button" onClick={() => toggleFeature(page, f.id)}
                                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition
                                        ${on ? 'bg-[#033A66] text-white border-[#033A66]' : 'bg-white text-gray-500 border-gray-200 hover:border-gray-300'}`}>
                                      {on && <Check className="h-3 w-3" />} {f.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-end px-4 py-3 border-t border-gray-100">
                <button onClick={savePermissions} disabled={saving}
                  className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save Permissions'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Create officer modal */}
      {createOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2"><UserPlus className="h-5 w-5 text-[#033A66]" /> New Officer</h2>
              <button onClick={() => setCreateOpen(false)} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleCreate} className="px-6 py-5 space-y-4">
              <Field label="Full Name"><input value={createForm.full_name} onChange={(e) => setCreateForm({ ...createForm, full_name: e.target.value })} autoFocus className={inputCls} /></Field>
              <Field label="Email"><input type="email" value={createForm.email} onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} className={inputCls} /></Field>
              <Field label="Password"><input type="text" value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} className={inputCls} /></Field>
              <Field label="Role">
                <select value={createForm.role} onChange={(e) => setCreateForm({ ...createForm, role: e.target.value, districts: e.target.value === 'admin' ? [] : createForm.districts })} className={inputCls}>
                  {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </Field>
              {type === 'police' && (
                <>
                  <Field label="State">
                    <input disabled value={tenantState || 'No state assigned'} className={`${inputCls} bg-gray-50 text-gray-500`} />
                  </Field>
                  {createForm.role !== 'admin' && (
                    <Field label="Districts">
                      <DistrictMultiSelect options={tenantDistricts} value={createForm.districts} onChange={(v) => setCreateForm({ ...createForm, districts: v })} />
                    </Field>
                  )}
                </>
              )}
              <button type="submit" disabled={creating} className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
                {creating ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating…</> : <><CheckCircle2 className="w-4 h-4" /> Create Officer</>}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Edit officer modal */}
      {editOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2"><Pencil className="h-5 w-5 text-[#033A66]" /> Edit Officer</h2>
              <button onClick={() => setEditOpen(false)} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleEdit} className="px-6 py-5 space-y-4">
              <Field label="Full Name"><input value={editForm.full_name} onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })} className={inputCls} /></Field>
              <Field label="Email"><input type="email" value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} className={inputCls} /></Field>
              <Field label="New Password (leave blank to keep)"><input type="text" value={editForm.password} onChange={(e) => setEditForm({ ...editForm, password: e.target.value })} className={inputCls} /></Field>
              <Field label="Role">
                <select value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value, districts: e.target.value === 'admin' ? [] : editForm.districts })} className={inputCls}>
                  {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </Field>
              {type === 'police' && (
                <>
                  <Field label="State">
                    <input disabled value={tenantState || 'No state assigned'} className={`${inputCls} bg-gray-50 text-gray-500`} />
                  </Field>
                  {editForm.role !== 'admin' && (
                    <Field label="Districts">
                      <DistrictMultiSelect options={tenantDistricts} value={editForm.districts} onChange={(v) => setEditForm({ ...editForm, districts: v })} />
                    </Field>
                  )}
                </>
              )}
              <button type="submit" disabled={savingUser} className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
                {savingUser ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><Save className="w-4 h-4" /> Save Changes</>}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const inputCls = 'w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">{label}</label>
    {children}
  </div>
);

export default AccessManager;
