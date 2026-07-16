import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { X, AlertTriangle, CheckCircle2, Loader2, AtSign } from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

// Add / edit a grievance "mention handle" (GrievanceSource) for a tenant.
// These are the monitored government X / Facebook accounts that grievance content
// is fetched from. Delegates to the tenant's grievanceController.addSource /
// updateSource (tenant-scoped, with a live profile lookup on add).
//
// Props:
//   open, onClose, onSuccess
//   apiBase     — `${API_URL}/api/tenants/${tenantId}/${type}` (no trailing slash)
//   authHeaders — axios headers with the super admin bearer token
//   source      — when set, EDIT mode (handle + platform locked; updates metadata)

const PLATFORMS = [
  { value: 'x', label: 'X / Twitter' },
  { value: 'facebook', label: 'Facebook' }
];

const emptyForm = {
  handle: '',
  platform: 'x',
  display_name: '',
  department: '',
  designation: '',
  contact_number: '',
  is_active: true,
  districts: []
};

const GrievanceSourceModal = ({ open, onClose, onSuccess, apiBase, authHeaders, source, tenantState = '', tenantDistricts = [], isPolice = false }) => {
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isEdit = !!source;

  useEffect(() => {
    if (!open) return;
    setError('');
    if (source) {
      setForm({
        handle: source.handle || '',
        platform: source.platform || 'x',
        display_name: source.display_name || '',
        department: source.department || '',
        designation: source.designation || '',
        contact_number: source.contact_number || '',
        is_active: source.is_active !== false,
        districts: source.districts || []
      });
    } else {
      setForm(emptyForm);
    }
  }, [open, source]);

  const set = (key, val) => setForm((f) => ({ ...f, [key]: val }));

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');

    if (!isEdit && !form.handle.trim()) { setError('Handle / Page ID is required.'); return; }
    if (isPolice && (form.districts || []).length === 0) { setError('Select at least one district.'); return; }

    setLoading(true);
    try {
      if (isEdit) {
        const payload = {
          display_name: form.display_name,
          department: form.department,
          designation: form.designation,
          contact_number: form.contact_number,
          is_active: form.is_active,
          ...(isPolice ? { state: tenantState, districts: form.districts } : {})
        };
        const res = await axios.put(`${apiBase}/grievance-sources/${source.id}`, payload, { headers: authHeaders });
        onSuccess && onSuccess(res.data);
      } else {
        const payload = {
          handle: form.handle.trim(),
          platform: form.platform,
          display_name: form.display_name.trim(),
          department: form.department.trim(),
          designation: form.designation.trim(),
          contact_number: form.contact_number.trim(),
          ...(isPolice ? { state: tenantState, districts: form.districts } : {})
        };
        const res = await axios.post(`${apiBase}/grievance-sources`, payload, { headers: authHeaders });
        onSuccess && onSuccess(res.data);
      }
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to save handle');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl w-full max-w-md flex flex-col overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
              <AtSign className="h-5 w-5 text-[#033A66]" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-800">{isEdit ? 'Edit Handle' : 'Add Mention Handle'}</h2>
              <p className="text-xs text-gray-500 mt-0.5">Government account monitored for grievance content fetching.</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4">
          {error && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Platform</label>
              <select value={form.platform} onChange={(e) => set('platform', e.target.value)} disabled={isEdit}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white disabled:bg-gray-100 disabled:text-gray-500">
                {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">
                {form.platform === 'x' ? 'Handle' : 'Page / ID'}
              </label>
              <input value={form.handle} onChange={(e) => set('handle', e.target.value)} disabled={isEdit}
                placeholder={form.platform === 'x' ? '@TGPolice' : 'PageName or URL'}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] disabled:bg-gray-100 disabled:text-gray-500" />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Display Name</label>
            <input value={form.display_name} onChange={(e) => set('display_name', e.target.value)}
              placeholder="Auto-filled from profile if left blank"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Department</label>
              <input value={form.department} onChange={(e) => set('department', e.target.value)}
                placeholder="e.g. Police, Revenue"
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Designation</label>
              <input value={form.designation} onChange={(e) => set('designation', e.target.value)}
                placeholder="e.g. Commissioner"
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
            </div>
          </div>

          {isPolice && (
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">State</label>
                <input disabled value={tenantState || 'No state assigned'}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg bg-gray-50 text-gray-500" />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Districts</label>
                <DistrictMultiSelect options={tenantDistricts} value={form.districts} onChange={(v) => set('districts', v)} />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Contact Number (WhatsApp)</label>
            <input value={form.contact_number} onChange={(e) => set('contact_number', e.target.value)}
              placeholder="For sharing reports"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
          </div>

          {isEdit && (
            <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
              <input type="checkbox" checked={form.is_active} onChange={(e) => set('is_active', e.target.checked)} className="accent-[#033A66]" />
              Actively monitored
            </label>
          )}

          {!isEdit && (
            <p className="text-[11px] text-gray-400">On add, the live profile (name, avatar, verified) is fetched from the platform automatically.</p>
          )}

          <button type="submit" disabled={loading}
            className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> {isEdit ? 'Saving…' : 'Adding…'}</> : <><CheckCircle2 className="w-4 h-4" /> {isEdit ? 'Save Changes' : 'Add Handle'}</>}
          </button>
        </form>
      </div>
    </div>
  );
};

export default GrievanceSourceModal;
