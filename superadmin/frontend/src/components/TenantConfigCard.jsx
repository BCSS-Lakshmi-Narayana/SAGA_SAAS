import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Pencil, Save, X, Loader2 } from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Editable Political / Political-State / Police configuration card for a tenant.
//
// Saving PUTs the FULL config object to the orchestrator's updateTenant proxy,
// which updates BOTH the tenant's Saga DB (the source of truth the tenant app
// reads) AND the Super Admin mirror DB. We spread the existing config so fields
// the form doesn't expose (aliases, default_keywords, etc.) are preserved rather
// than wiped by the backend's $set on the whole sub-document.
//
// Props: tenant, type ('political'|'state'|'police'), apiBase, onSaved(), showToast(msg,kind)

// Codes and names as in the saga's tenantLanguageService DISPLAY_NAMES.
const LANGUAGE_OPTIONS = [
  ['en', 'English'], ['hi', 'Hindi'], ['te', 'Telugu'], ['ta', 'Tamil'], ['kn', 'Kannada'],
  ['ml', 'Malayalam'], ['mr', 'Marathi'], ['bn', 'Bengali'], ['gu', 'Gujarati'], ['pa', 'Punjabi'],
  ['or', 'Odia'], ['as', 'Assamese'], ['ur', 'Urdu'], ['ne', 'Nepali'], ['sd', 'Sindhi'],
  ['ks', 'Kashmiri'], ['kok', 'Konkani'], ['mni', 'Manipuri'], ['sat', 'Santali'], ['doi', 'Dogri'],
  ['mai', 'Maithili'], ['brx', 'Bodo'], ['hne', 'Chhattisgarhi'], ['bho', 'Bhojpuri'], ['sa', 'Sanskrit']
];
const languageLabel = (code) => (LANGUAGE_OPTIONS.find(([c]) => c === code)?.[1] || String(code).toUpperCase());

const configKeyFor = (type) => (
  type === 'political' ? 'political_config' : type === 'state' ? 'state_config' : 'police_config'
);

const TenantConfigCard = ({ tenant, type, apiBase, onSaved, showToast }) => {
  const configKey = configKeyFor(type);
  const cfg = tenant?.[configKey] || {};
  const authHeaders = { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` };

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({});

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // States + districts reference list, for the Police Configuration state/district pickers.
  const [statesDistricts, setStatesDistricts] = useState([]);
  useEffect(() => {
    if (type !== 'police' || statesDistricts.length) return;
    axios.get(`${API_URL}/api/states-districts`, { headers: authHeaders })
      .then((r) => setStatesDistricts(r.data?.states || []))
      .catch(() => setStatesDistricts([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);
  const districtOptions = statesDistricts.find((s) => s.state === form.state)?.districts || [];

  const startEdit = () => {
    if (type === 'political') {
      setForm({
        politician_name: cfg.politician_name || '',
        party_name: cfg.party_name || '',
        constituency: cfg.constituency || '',
        state: cfg.state || '',
        monitoring_languages: cfg.monitoring_languages?.length ? [...cfg.monitoring_languages] : ['en'],
        ai_context: cfg.ai_context || ''
      });
    } else if (type === 'state') {
      setForm({
        party_name: cfg.party_name || '',
        state: cfg.state || '',
        state_slug: cfg.state_slug || '',
        monitoring_languages: cfg.monitoring_languages?.length ? [...cfg.monitoring_languages] : ['en'],
        ai_context: cfg.ai_context || ''
      });
    } else {
      setForm({
        department_name: cfg.department_name || '',
        commandant_name: cfg.commandant_name || '',
        state: cfg.state || '',
        districts: cfg.districts || [],
        ai_context: cfg.ai_context || ''
      });
    }
    setEditing(true);
  };

  const save = async () => {
    if (type !== 'police' && !form.monitoring_languages?.length) {
      showToast && showToast('Pick at least one monitoring language', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = type === 'political'
        ? { [configKey]: {
          ...cfg,
          politician_name: form.politician_name.trim(),
          party_name: form.party_name.trim(),
          constituency: form.constituency.trim(),
          state: form.state.trim(),
          monitoring_languages: form.monitoring_languages,
          ai_context: form.ai_context.trim()
        } }
        : type === 'state'
          ? { [configKey]: {
            ...cfg,
            party_name: form.party_name.trim(),
            state: form.state.trim(),
            state_slug: form.state_slug.trim(),
            monitoring_languages: form.monitoring_languages,
            ai_context: form.ai_context.trim()
          } }
          : { [configKey]: {
            ...cfg,
            department_name: form.department_name.trim(),
            commandant_name: form.commandant_name.trim(),
            state: form.state.trim(),
            districts: form.districts,
            ai_context: form.ai_context.trim()
          } };
      await axios.put(apiBase, payload, { headers: authHeaders });
      showToast && showToast('Configuration updated');
      setEditing(false);
      onSaved && onSaved();
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to update configuration', 'error');
    } finally {
      setSaving(false);
    }
  };

  const fields = type === 'political'
    ? [
        { key: 'politician_name', label: 'Politician Name' },
        { key: 'party_name', label: 'Party' },
        { key: 'constituency', label: 'Constituency' },
        { key: 'state', label: 'State' },
        { key: 'monitoring_languages', label: 'Monitoring Languages', picker: 'languages' }
        // AI Context removed — the per-tenant analysis prompts (classification +
        // political sentiment) are configured in the dedicated "AI Prompts" tab.
      ]
    : type === 'state'
      ? [
        { key: 'party_name', label: 'Party' },
        { key: 'state', label: 'State' },
        { key: 'state_slug', label: 'State Slug', hint: 'Lowercase map key, e.g. telangana or andhra-pradesh. Changing it rebuilds the whole-state seat list.' },
        { key: 'monitoring_languages', label: 'Monitoring Languages', picker: 'languages' }
      ]
      : [
        { key: 'department_name', label: 'Department' },
        { key: 'commandant_name', label: 'Commandant' },
        { key: 'state', label: 'State', picker: 'state', hint: 'Set at onboarding — not editable here' },
        { key: 'districts', label: 'Districts', picker: 'districts' }
        // AI Context removed — the per-tenant analysis prompt is configured in the
        // dedicated "AI Prompts" tab (Tenant.ai_config.classification_prompt).
      ];

  const displayValue = (key) => {
    if (key === 'districts') return (cfg.districts || []).join(', ');
    if (key === 'monitoring_languages') {
      return cfg.monitoring_languages?.length ? cfg.monitoring_languages.map(languageLabel).join(', ') : 'Not set (English only)';
    }
    return cfg[key];
  };

  return (
    <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
      <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
        <h2 className="font-bold text-gray-800 text-sm">
          {type === 'political' ? 'Political Configuration (Single politician)' : type === 'state' ? 'Political Configuration (State party)' : 'Police Configuration'}
        </h2>
        {!editing ? (
          <button onClick={startEdit} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-[#033A66] border border-gray-200 hover:bg-gray-50 transition">
            <Pencil className="h-3.5 w-3.5" /> Edit
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button onClick={() => setEditing(false)} disabled={saving} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-100 transition disabled:opacity-50">
              <X className="h-3.5 w-3.5" /> Cancel
            </button>
            <button onClick={save} disabled={saving} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </div>

      {!editing ? (
        <dl className="space-y-3">
          {fields.map((f) => (
            <div key={f.key} className="flex items-start justify-between gap-4 text-sm">
              <dt className="text-gray-800 font-bold flex-shrink-0 text-xs uppercase tracking-wider">{f.label}</dt>
              <dd className={`font-bold text-gray-800 text-right ${f.textarea ? 'text-xs leading-relaxed font-medium' : ''}`}>{displayValue(f.key) || '—'}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="space-y-3">
          {fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <label className="text-[11px] font-bold text-gray-600 uppercase tracking-wider">{f.label}</label>
              {f.picker === 'state' ? (
                <input disabled value={form.state || 'No state assigned'}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg bg-gray-50 text-gray-500" />
              ) : f.picker === 'districts' ? (
                <DistrictMultiSelect
                  options={districtOptions}
                  value={form.districts}
                  onChange={(v) => set('districts', v)}
                  disabled={!form.state}
                />
              ) : f.picker === 'languages' ? (
                <div className="flex flex-wrap gap-1.5">
                  {LANGUAGE_OPTIONS.map(([code, label]) => {
                    const on = form.monitoring_languages.includes(code);
                    return (
                      <button key={code} type="button"
                        onClick={() => set('monitoring_languages', on
                          ? form.monitoring_languages.filter((c) => c !== code)
                          : [...form.monitoring_languages, code])}
                        className={`px-2 py-1 rounded-md text-xs font-bold border transition ${on ? 'bg-[#033A66] text-white border-[#033A66]' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : f.textarea ? (
                <textarea value={form[f.key]} onChange={(e) => set(f.key, e.target.value)} rows={2}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] resize-none" />
              ) : (
                <input value={form[f.key]} onChange={(e) => set(f.key, e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
              )}
              {f.hint && <p className="text-[10px] text-gray-400">{f.hint}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TenantConfigCard;
