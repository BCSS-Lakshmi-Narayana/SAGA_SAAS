import React, { useState, useEffect } from 'react';
import axios from 'axios';
import {
  X, XCircle, PlusCircle, MinusCircle, Twitter, Facebook, Instagram, Youtube,
  MessageCircle, AlertTriangle, CheckCircle2, Loader2
} from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

// Faithful port of the tenant app's AddSourceModal, rebuilt in plain React/Tailwind
// for the super admin. Submits the EXACT same payload shape to the super admin
// profile endpoints, which delegate to the tenant's sourceController.createSource /
// updateSource — so Source creation, POI auto-link/create and background scanning
// behave identically.
//
// Props:
//   open         — boolean
//   onClose      — () => void
//   onSuccess    — (createdOrUpdated?) => void
//   initialData  — null for add, or { ...source, poiData } for edit
//   apiBase      — `${API_URL}/api/tenants/${tenantId}/${type}`  (no trailing slash)
//   authHeaders  — axios headers object with the super admin bearer token

const CATEGORIES = [
  { value: 'political', label: 'Political' },
  { value: 'communal', label: 'Communal' },
  { value: 'trouble_makers', label: 'Trouble Makers' },
  { value: 'defamation', label: 'Defamation' },
  { value: 'narcotics', label: 'Narcotics' },
  { value: 'history_sheeters', label: 'History Sheeters' },
  { value: 'others', label: 'Others' }
];

const DELETED_PROFILE_GROUPS = [
  { key: 'x', label: 'X Profiles' },
  { key: 'facebook', label: 'Face Book' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'youtube', label: 'Youtube' },
  { key: 'whatsapp', label: 'Whatsapp' }
];

const emptyPoiData = () => ({
  realName: '',
  aliasNames: [],
  mobileNumbers: [],
  emailIds: [],
  currentAddress: '',
  psLimits: '',
  districtCommisionerate: '',
  lastUsedIp: '',
  softwareHardwareIdentifiers: '',
  firNo: '',
  firDetails: [],
  linkedIncidents: '',
  briefSummary: '',
  whatsappNumbers: [],
  socialMedia: [],
  previouslyDeletedProfiles: { x: [], facebook: [], instagram: [], youtube: [], whatsapp: [] },
  escalatedToIntermediariesCount: ''
});

const inputCls =
  'w-full bg-transparent border-b border-gray-200 text-[14px] text-gray-700 focus:border-[#2E6893] outline-none pb-0.5';
const rowLabelCls = 'text-[13px] font-semibold text-gray-500';
const smallLabelCls = 'text-[11px] text-gray-500';
const smallInputCls = 'h-8 text-xs w-full border border-gray-200 rounded px-2 outline-none focus:border-[#2E6893]';

const AddProfileModal = ({ open, onClose, onSuccess, initialData = null, apiBase, authHeaders, tenantState = '', tenantDistricts = [], isPolice = false }) => {
  const [formData, setFormData] = useState({
    platform: 'youtube',
    identifier: '',
    display_name: '',
    category: 'others',
    is_active: true,
    priority: 'medium',
    districts: [],
    poiData: emptyPoiData()
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (initialData) {
      const rawSM = initialData.poiData?.socialMedia || [];
      const normalizedSM = rawSM.map((sm) => ({
        ...sm,
        isActive: sm.isActive !== undefined ? sm.isActive : (sm.is_active !== undefined ? sm.is_active : true)
      }));
      const autoSocialMedia =
        initialData.platform && initialData.identifier && !normalizedSM.length
          ? [{
              platform: initialData.platform,
              handle: initialData.identifier,
              displayName: initialData.display_name || initialData.identifier,
              category: initialData.category || 'others',
              priority: initialData.priority || 'medium',
              isActive: initialData.is_active !== undefined ? initialData.is_active : true,
              _isPrimary: true
            }]
          : normalizedSM;
      setFormData({
        platform: initialData.platform || 'youtube',
        identifier: initialData.identifier || '',
        display_name: initialData.display_name || '',
        category: initialData.category || 'others',
        is_active: initialData.is_active !== undefined ? initialData.is_active : true,
        priority: initialData.priority || 'medium',
        districts: initialData.districts || [],
        poiData: { ...emptyPoiData(), ...(initialData.poiData || {}), socialMedia: autoSocialMedia }
      });
    } else {
      setFormData({
        platform: 'youtube',
        identifier: '',
        display_name: '',
        category: 'others',
        is_active: true,
        priority: 'medium',
        districts: [],
        poiData: emptyPoiData()
      });
    }
  }, [initialData, open]);

  // ─── POI field helpers ──────────────────────────────────────
  const handlePoiChange = (field, value) => {
    setFormData((prev) => {
      const nextPoi = { ...prev.poiData, [field]: value };
      if (field === 'realName') {
        const oldRealName = prev.poiData.realName || '';
        nextPoi.socialMedia = (prev.poiData.socialMedia || []).map((sm) => {
          const currentDN = sm.displayName || '';
          if (currentDN === '' || currentDN === oldRealName) return { ...sm, displayName: value };
          return sm;
        });
      }
      return { ...prev, poiData: nextPoi };
    });
  };
  const handlePoiArrayChange = (field, idx, value) => {
    setFormData((prev) => {
      const arr = [...(prev.poiData[field] || [])];
      arr[idx] = value;
      return { ...prev, poiData: { ...prev.poiData, [field]: arr } };
    });
  };
  const addPoiArrayItem = (field) =>
    setFormData((prev) => ({ ...prev, poiData: { ...prev.poiData, [field]: [...(prev.poiData[field] || []), ''] } }));
  const removePoiArrayItem = (field, idx) =>
    setFormData((prev) => ({
      ...prev,
      poiData: { ...prev.poiData, [field]: (prev.poiData[field] || []).filter((_, i) => i !== idx) }
    }));

  // ─── FIR helpers ────────────────────────────────────────────
  const handleFirCountChange = (val) => {
    const count = parseInt(val) || 0;
    setFormData((prev) => {
      const current = prev.poiData.firDetails || [];
      let next = [...current];
      if (count > current.length) {
        next = [...current, ...Array.from({ length: count - current.length }, () => ({ firNo: '', psLimits: '', districtCommisionerate: '' }))];
      } else {
        next = current.slice(0, count);
      }
      return { ...prev, poiData: { ...prev.poiData, firDetails: next } };
    });
  };
  const handleFirDetailChange = (idx, field, value) => {
    setFormData((prev) => {
      const arr = [...(prev.poiData.firDetails || [])];
      arr[idx] = { ...arr[idx], [field]: value };
      return { ...prev, poiData: { ...prev.poiData, firDetails: arr } };
    });
  };
  const addFirRow = () =>
    setFormData((prev) => ({
      ...prev,
      poiData: { ...prev.poiData, firDetails: [...(prev.poiData.firDetails || []), { firNo: '', psLimits: '', districtCommisionerate: '' }] }
    }));
  const removeFirRow = (idx) =>
    setFormData((prev) => ({
      ...prev,
      poiData: { ...prev.poiData, firDetails: (prev.poiData.firDetails || []).filter((_, i) => i !== idx) }
    }));

  // ─── Previously deleted profiles ────────────────────────────
  const handleDeletedProfileChange = (key, idx, value) => {
    setFormData((prev) => {
      const current = prev.poiData.previouslyDeletedProfiles?.[key] || [];
      const next = [...current];
      next[idx] = value;
      return { ...prev, poiData: { ...prev.poiData, previouslyDeletedProfiles: { ...prev.poiData.previouslyDeletedProfiles, [key]: next } } };
    });
  };
  const addDeletedProfile = (key) =>
    setFormData((prev) => ({
      ...prev,
      poiData: {
        ...prev.poiData,
        previouslyDeletedProfiles: { ...prev.poiData.previouslyDeletedProfiles, [key]: [...(prev.poiData.previouslyDeletedProfiles?.[key] || []), ''] }
      }
    }));
  const removeDeletedProfile = (key, idx) =>
    setFormData((prev) => ({
      ...prev,
      poiData: {
        ...prev.poiData,
        previouslyDeletedProfiles: {
          ...prev.poiData.previouslyDeletedProfiles,
          [key]: (prev.poiData.previouslyDeletedProfiles?.[key] || []).filter((_, i) => i !== idx)
        }
      }
    }));

  // ─── Primary category cascade ───────────────────────────────
  const handlePrimaryCategoryChange = (value) => {
    setFormData((prev) => ({
      ...prev,
      category: value,
      poiData: { ...prev.poiData, socialMedia: (prev.poiData.socialMedia || []).map((sm) => ({ ...sm, category: value })) }
    }));
  };

  // ─── Social media tables ────────────────────────────────────
  const updateSM = (gi, field, value) => {
    setFormData((prev) => {
      const arr = [...(prev.poiData.socialMedia || [])];
      if (!arr[gi]) return prev;
      arr[gi] = { ...arr[gi], [field]: value };
      return { ...prev, poiData: { ...prev.poiData, socialMedia: arr } };
    });
  };
  const removeSMRow = (gi) =>
    setFormData((prev) => ({ ...prev, poiData: { ...prev.poiData, socialMedia: (prev.poiData.socialMedia || []).filter((_, i) => i !== gi) } }));
  const addSMRow = (platform) =>
    setFormData((prev) => ({
      ...prev,
      poiData: {
        ...prev.poiData,
        socialMedia: [
          ...(prev.poiData.socialMedia || []),
          {
            platform,
            handle: '',
            displayName: prev.poiData.realName || '',
            category: prev.category || 'others',
            priority: 'medium',
            isActive: true,
            followerCount: '',
            createdDate: ''
          }
        ]
      }
    }));

  const renderSocialTable = (platform, icon, label, accent) => {
    const allSM = formData.poiData.socialMedia || [];
    const entries = allSM.map((s, i) => ({ ...s, _i: i })).filter((s) => s.platform === platform);
    return (
      <div className="space-y-2 pb-2">
        <div className="flex items-center gap-2 mb-1">
          {icon}
          <span className="text-[13px] font-semibold text-gray-600">{label}</span>
          <span className="text-[11px] text-gray-400">({entries.length})</span>
        </div>
        {entries.length > 0 ? (
          <div className="space-y-3">
            {entries.map((h, index) => (
              <div key={h._i} className="border border-gray-200 bg-white rounded-lg p-3 relative shadow-sm">
                <button type="button" onClick={() => removeSMRow(h._i)} className="absolute top-2 right-2 text-gray-400 hover:text-red-500">
                  <XCircle className="w-4 h-4" />
                </button>
                <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wide">Monitoring Profile #{index + 1}</span>
                <div className="grid grid-cols-2 gap-3 mt-2">
                  <div className="space-y-1">
                    <label className={smallLabelCls}>Identifier / Handle <span className="text-red-500">*</span></label>
                    <input value={h.handle || ''} onChange={(e) => updateSM(h._i, 'handle', e.target.value)} className={smallInputCls} placeholder="@handle" />
                  </div>
                  <div className="space-y-1">
                    <label className={smallLabelCls}>Display Name <span className="text-red-500">*</span></label>
                    <input value={h.displayName || ''} onChange={(e) => updateSM(h._i, 'displayName', e.target.value)} className={smallInputCls} placeholder="Recognizable Name" />
                  </div>
                  <div className="space-y-1">
                    <label className={smallLabelCls}>Category</label>
                    <select value={h.category || 'others'} onChange={(e) => updateSM(h._i, 'category', e.target.value)} className={smallInputCls}>
                      {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className={smallLabelCls}>Priority</label>
                    <select value={h.priority || 'medium'} onChange={(e) => updateSM(h._i, 'priority', e.target.value)} className={smallInputCls}>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className={smallLabelCls}>Followers (Optional)</label>
                    <input value={h.followerCount || ''} onChange={(e) => updateSM(h._i, 'followerCount', e.target.value)} className={smallInputCls} placeholder="10K" />
                  </div>
                  <div className="space-y-1 flex flex-col justify-end">
                    <label className="flex items-center justify-between border border-gray-200 px-2 rounded h-8 cursor-pointer">
                      <span className={`text-[11px] font-medium ${h.isActive !== false ? 'text-[#2E6893]' : 'text-gray-400'}`}>
                        {h.isActive !== false ? 'Active' : 'Paused'}
                      </span>
                      <input type="checkbox" checked={h.isActive !== false} onChange={(e) => updateSM(h._i, 'isActive', e.target.checked)} />
                    </label>
                  </div>
                </div>
              </div>
            ))}
            <button type="button" onClick={() => addSMRow(platform)} className={`flex items-center gap-1 text-[11px] font-semibold ${accent} mt-2`}>
              <PlusCircle className="w-3.5 h-3.5" /> Add another {label}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between border-b border-gray-100 pb-2">
            <span className="text-[12px] text-gray-400 italic">No {label.toLowerCase()} linked</span>
            <button type="button" onClick={() => addSMRow(platform)} className={`flex items-center gap-1 text-[11px] font-semibold ${accent}`}>
              <PlusCircle className="w-3.5 h-3.5" /> Add Profile
            </button>
          </div>
        )}
      </div>
    );
  };

  // ─── Submit ─────────────────────────────────────────────────
  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');

    const allSM = formData.poiData.socialMedia || [];
    if (allSM.length === 0) {
      setError('Please add at least one social media profile to monitor.');
      return;
    }
    const invalidRowIndex = allSM.findIndex((sm) => {
      const p = String(sm?.platform || '').trim();
      const handle = String(sm?.handle || '').trim();
      const dn = String(sm?.displayName || sm?.display_name || '').trim();
      return !p || !handle || !dn;
    });
    if (invalidRowIndex !== -1) {
      setError(`Profile #${invalidRowIndex + 1} is missing mandatory fields (platform, handle, display name).`);
      return;
    }

    if (isPolice && (formData.districts || []).length === 0) {
      setError('Select at least one district for this profile.');
      return;
    }

    const isEdit = initialData && (initialData.id || initialData._id);
    setLoading(true);
    try {
      const firstSM = allSM[0];
      const submissionData = {
        ...formData,
        platform: firstSM.platform,
        identifier: String(firstSM.handle || '').trim(),
        display_name: String(firstSM.displayName || firstSM.handle || '').trim(),
        category: (firstSM.category || 'others').toLowerCase(),
        priority: firstSM.priority || 'medium',
        is_active: (firstSM.isActive !== undefined ? firstSM.isActive : firstSM.is_active) !== false,
        ...(isPolice ? { state: tenantState, districts: formData.districts } : {}),
        poiData: {
          ...formData.poiData,
          socialMedia: allSM.map((sm, idx) => ({
            ...sm,
            is_active: (sm.isActive !== undefined ? sm.isActive : sm.is_active) !== false,
            ...(idx === 0 ? { _isPrimary: true } : {})
          }))
        }
      };

      if (isEdit) {
        const sourceId = initialData.id || initialData._id;
        const res = await axios.put(`${apiBase}/profiles/${sourceId}`, submissionData, { headers: authHeaders });
        onSuccess && onSuccess(res.data);
      } else {
        const res = await axios.post(`${apiBase}/profiles`, submissionData, { headers: authHeaders });
        onSuccess && onSuccess(res.data);
      }
      onClose();
    } catch (err) {
      const msg = err.response?.data?.message || err.message;
      if (String(msg).includes('profile already exist in sources')) {
        // Already monitored — treat as success so the list refreshes.
        onSuccess && onSuccess();
        onClose();
        return;
      }
      setError(msg || 'Failed to save profile');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;
  const f = formData.poiData;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-start justify-between">
          <div>
            <h2 className="text-xl font-bold text-gray-800">{initialData ? 'Edit Profile' : 'Add Profile'}</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              {initialData ? 'Update POI profile and linked social media handles.' : 'Create a Profile and link social media handles to monitor.'}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {error && (
            <div className="mb-4 flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
          <form id="add-profile-form" onSubmit={handleSubmit} className="space-y-1 bg-white p-4 rounded-lg border border-gray-200">
            {/* Real Name */}
            <Field label="Real Name">
              <input type="text" value={f.realName || ''} onChange={(e) => handlePoiChange('realName', e.target.value)} className={inputCls} placeholder="Enter full name" />
            </Field>

            {/* Alias Names */}
            <ArrayField
              label="Alias Names" hint="(in real world / social media)"
              items={f.aliasNames || []} addLabel="Add Alias" icon={PlusCircle}
              onAdd={() => addPoiArrayItem('aliasNames')} onChange={(idx, v) => handlePoiArrayChange('aliasNames', idx, v)} onRemove={(idx) => removePoiArrayItem('aliasNames', idx)}
            />

            {/* Category */}
            <Field label="Category">
              <select value={formData.category || 'others'} onChange={(e) => handlePrimaryCategoryChange(e.target.value)} className={inputCls}>
                {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>

            {isPolice && (
              <>
                <Field label="State">
                  <input disabled value={tenantState || 'No state assigned'} className={`${inputCls} text-gray-500`} />
                </Field>
                <Field label="Districts">
                  <DistrictMultiSelect options={tenantDistricts} value={formData.districts || []} onChange={(v) => setFormData((prev) => ({ ...prev, districts: v }))} />
                </Field>
              </>
            )}

            {/* Mobile Numbers */}
            <ArrayField label="Mobile Number" items={f.mobileNumbers || []} addLabel="Add Number" icon={PlusCircle}
              onAdd={() => addPoiArrayItem('mobileNumbers')} onChange={(idx, v) => handlePoiArrayChange('mobileNumbers', idx, v)} onRemove={(idx) => removePoiArrayItem('mobileNumbers', idx)} removeIcon={MinusCircle}
            />

            {/* Email IDs */}
            <ArrayField label="Email IDs" items={f.emailIds || []} addLabel="Add Email" icon={PlusCircle}
              onAdd={() => addPoiArrayItem('emailIds')} onChange={(idx, v) => handlePoiArrayChange('emailIds', idx, v)} onRemove={(idx) => removePoiArrayItem('emailIds', idx)} removeIcon={MinusCircle}
            />

            {/* Current Address */}
            <Field label="Current Address" align="start">
              <textarea value={f.currentAddress || ''} onChange={(e) => handlePoiChange('currentAddress', e.target.value)} rows={3} className={`${inputCls} resize-none`} />
            </Field>

            {/* PS Limits */}
            <Field label="PS Limits">
              <input type="text" value={f.psLimits || ''} onChange={(e) => handlePoiChange('psLimits', e.target.value)} className={inputCls} />
            </Field>

            {/* District / Commissionerate */}
            <Field label="District / Commissionerate">
              <input type="text" value={f.districtCommisionerate || ''} onChange={(e) => handlePoiChange('districtCommisionerate', e.target.value)} className={inputCls} />
            </Field>

            {/* Last Used IP */}
            <Field label="Last Used IP">
              <input type="text" value={f.lastUsedIp || ''} onChange={(e) => handlePoiChange('lastUsedIp', e.target.value)} className={`${inputCls} font-mono`} />
            </Field>

            {/* Software / Hardware Identifiers */}
            <Field label="Software / Hardware Identifiers" align="start">
              <textarea value={f.softwareHardwareIdentifiers || ''} onChange={(e) => handlePoiChange('softwareHardwareIdentifiers', e.target.value)} rows={3} className={`${inputCls} resize-none`} />
            </Field>

            {/* FIRs count */}
            <Field label="FIRs (if any)">
              <input type="number" min="0" value={(f.firDetails || []).length || ''} onChange={(e) => handleFirCountChange(e.target.value)} className="w-20 bg-transparent border-b border-gray-200 text-[14px] font-semibold text-gray-700 focus:border-[#2E6893] outline-none pb-0.5" />
            </Field>

            {/* FIR detail table */}
            {f.firDetails && f.firDetails.length > 0 && (
              <div className="mt-2 border border-gray-200 rounded-lg overflow-hidden">
                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200 text-[11px] font-bold text-gray-500 uppercase">
                      <th className="w-10 py-2 px-2 text-center">#</th>
                      <th className="w-[20%] py-2 px-2 text-left border-l border-gray-200">FIR No</th>
                      <th className="w-[30%] py-2 px-2 text-left border-l border-gray-200">PS Limits</th>
                      <th className="w-[30%] py-2 px-2 text-left border-l border-gray-200">District / Comm.</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {f.firDetails.map((fir, idx) => (
                      <tr key={idx} className={`border-b border-gray-100 last:border-0 ${idx % 2 ? 'bg-gray-50/50' : ''}`}>
                        <td className="py-1.5 px-2 text-center text-[12px] text-gray-400">{idx + 1}</td>
                        <td className="py-1.5 px-2 border-l border-gray-200"><input value={fir.firNo} onChange={(e) => handleFirDetailChange(idx, 'firNo', e.target.value)} className="w-full bg-transparent text-[12px] outline-none" /></td>
                        <td className="py-1.5 px-2 border-l border-gray-200"><input value={fir.psLimits} onChange={(e) => handleFirDetailChange(idx, 'psLimits', e.target.value)} className="w-full bg-transparent text-[12px] outline-none" /></td>
                        <td className="py-1.5 px-2 border-l border-gray-200"><input value={fir.districtCommisionerate} onChange={(e) => handleFirDetailChange(idx, 'districtCommisionerate', e.target.value)} className="w-full bg-transparent text-[12px] outline-none" /></td>
                        <td className="text-center border-l border-gray-200"><button type="button" onClick={() => removeFirRow(idx)} className="text-red-400 hover:text-red-600"><MinusCircle className="w-3.5 h-3.5" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="py-1.5 px-3 border-t border-gray-200 bg-gray-50/30">
                  <button type="button" onClick={addFirRow} className="flex items-center gap-1 text-[11px] font-semibold text-[#2E6893]"><PlusCircle className="w-3.5 h-3.5" /> Add Row</button>
                </div>
              </div>
            )}

            <div className="h-px bg-gray-100 my-3" />

            {/* Linked Incidents */}
            <Field label="Linked Incidents" align="start">
              <textarea value={f.linkedIncidents || ''} onChange={(e) => handlePoiChange('linkedIncidents', e.target.value)} rows={3} className={`${inputCls} resize-none`} />
            </Field>

            {/* Social Media Profiles */}
            <div className="pt-3 space-y-4">
              <div className="text-[13px] font-bold text-gray-500 tracking-wider">Social Media Profiles</div>
              {renderSocialTable('x', <Twitter className="w-4 h-4 text-slate-900" />, 'X Profile', 'text-sky-600')}
              {renderSocialTable('facebook', <Facebook className="w-4 h-4 text-blue-600" />, 'Facebook Profile', 'text-blue-600')}
              {renderSocialTable('instagram', <Instagram className="w-4 h-4 text-pink-500" />, 'Instagram Profile', 'text-pink-600')}
              {renderSocialTable('youtube', <Youtube className="w-4 h-4 text-red-500" />, 'YouTube Profile', 'text-red-600')}
            </div>

            <div className="h-px bg-gray-100 my-3" />

            {/* WhatsApp */}
            <ArrayField
              label="WhatsApp" icon={PlusCircle} addLabel="Add Number" removeIcon={MinusCircle}
              labelIcon={<MessageCircle className="w-3.5 h-3.5 text-green-500" />}
              items={f.whatsappNumbers || []} placeholder="98745632145"
              onAdd={() => addPoiArrayItem('whatsappNumbers')} onChange={(idx, v) => handlePoiArrayChange('whatsappNumbers', idx, v)} onRemove={(idx) => removePoiArrayItem('whatsappNumbers', idx)}
            />

            <div className="h-px bg-gray-100 my-3" />

            {/* Previously Deleted Profiles */}
            <div className="pt-1">
              <div className="text-[13px] font-bold text-gray-500 tracking-wider mb-2">Previously Deleted Profiles</div>
              {DELETED_PROFILE_GROUPS.map(({ key, label }) => {
                const profiles = f.previouslyDeletedProfiles?.[key] || [];
                return (
                  <div key={key} className="flex items-start min-h-[36px] mb-1">
                    <div className="w-1/3 shrink-0 pt-1"><span className={rowLabelCls}>{label}</span></div>
                    <div className="w-2/3 flex items-start">
                      <span className="text-[13px] text-gray-400 mr-2 pt-1">:</span>
                      <div className="flex-1 space-y-1 pt-1">
                        {(profiles.length > 0 ? profiles : ['']).map((val, idx) => (
                          <div key={idx} className="flex items-center gap-1">
                            <input type="text" value={val} onChange={(e) => handleDeletedProfileChange(key, idx, e.target.value)} className={inputCls} placeholder="Unknown" />
                            {profiles.length > 1 && (
                              <button type="button" onClick={() => removeDeletedProfile(key, idx)} className="text-red-400 hover:text-red-600"><MinusCircle className="w-3.5 h-3.5" /></button>
                            )}
                          </div>
                        ))}
                        <button type="button" onClick={() => addDeletedProfile(key)} className="flex items-center gap-1 text-[11px] font-semibold text-[#2E6893] mt-1"><PlusCircle className="w-3.5 h-3.5" /> Add Field</button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </form>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-100 bg-gray-50 flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 px-4 py-2.5 rounded-xl text-sm font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            Cancel
          </button>
          <button type="submit" form="add-profile-form" disabled={loading}
            className="flex-1 px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#E05F27] hover:bg-[#c9521f] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> {initialData ? 'Updating…' : 'Adding…'}</> : <><CheckCircle2 className="w-4 h-4" /> {initialData ? 'Update Profile' : 'Add Profile'}</>}
          </button>
        </div>
      </div>
    </div>
  );
};

// ─── Small layout helpers ─────────────────────────────────────
const Field = ({ label, children, align = 'center' }) => (
  <>
    <div className={`flex ${align === 'start' ? 'items-start' : 'items-center'} min-h-[36px]`}>
      <div className={`w-1/3 shrink-0 ${align === 'start' ? 'pt-1' : ''}`}><span className="text-[13px] font-semibold text-gray-500">{label}</span></div>
      <div className={`w-2/3 flex ${align === 'start' ? 'items-start' : 'items-center'}`}>
        <span className={`text-[13px] text-gray-400 mr-2 ${align === 'start' ? 'pt-1' : ''}`}>:</span>
        <div className="flex-1">{children}</div>
      </div>
    </div>
    <div className="h-px bg-gray-100" />
  </>
);

const ArrayField = ({ label, hint, labelIcon, items, addLabel, onAdd, onChange, onRemove, icon: Icon, removeIcon: RemoveIcon = XCircle, placeholder }) => (
  <>
    <div className="flex items-start min-h-[36px]">
      <div className="w-1/3 shrink-0 pt-1 flex items-center gap-1.5">
        {labelIcon}
        <span className="text-[13px] font-semibold text-gray-500 flex flex-col">
          {label}
          {hint && <span className="text-[10px] font-normal italic text-gray-400 leading-tight">{hint}</span>}
        </span>
      </div>
      <div className="w-2/3 flex items-start">
        <span className="text-[13px] text-gray-400 mr-2 pt-1">:</span>
        <div className="flex-1 space-y-1.5 pt-1">
          {(items || []).map((val, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <input type="text" value={val} onChange={(e) => onChange(idx, e.target.value)} className={inputCls} placeholder={placeholder} />
              <button type="button" onClick={() => onRemove(idx)} className="text-red-400 hover:text-red-600"><RemoveIcon className="w-4 h-4" /></button>
            </div>
          ))}
          <button type="button" onClick={onAdd} className="flex items-center gap-1 text-[11px] font-semibold text-[#2E6893] mt-1">
            <Icon className="w-3.5 h-3.5" /> {addLabel}
          </button>
        </div>
      </div>
    </div>
    <div className="h-px bg-gray-100" />
  </>
);

export default AddProfileModal;
