import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import Swal from 'sweetalert2';
import {
  Landmark, ShieldCheck, CheckCircle2, Copy, ArrowLeft,
  ArrowRight, Eye, EyeOff, User, Mail, Lock, Globe, Check, Upload, Loader2, User2, MapPin
} from 'lucide-react';
import MapPicker from '../components/MapPicker';
import { SearchableSelect, DistrictMultiSelect } from '../components/StatePickers';

// Read a File as a base64 data-URL — same helper CandidatesManager uses. The
// tenant doesn't exist yet during onboarding, so the photo can't be uploaded to
// the saga's disk storage until AFTER the tenant is created; this stays as a
// local preview until then.
const readAsDataURL = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

// Mirrors CandidatesManager.jsx's POSITIONS — kept in sync manually since this
// lives in a different app (super-admin) from the tenant's own Candidates page.
const CANDIDATE_POSITIONS = [
  { value: 'cm', label: 'Chief Minister', level: 'state' },
  { value: 'mp', label: 'MP (Lok Sabha)', level: 'pc' },
  { value: 'mla', label: 'MLA (Assembly)', level: 'ac' },
  { value: 'mlc', label: 'MLC', level: 'ac' },
  { value: 'minister', label: 'Minister', level: 'ac' },
  { value: 'other', label: 'Other', level: 'ac' },
];

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const STEPS = ['Product', 'Details', 'Config', 'Review'];

// Base domain each app's tenant subdomains live under. Configured per deployment;
// falls back to saga.in so dev still renders something sensible.
const BASE_DOMAINS = {
  political: import.meta.env.VITE_POLITICAL_BASE_DOMAIN || 'saga.in',
  police: import.meta.env.VITE_POLICE_BASE_DOMAIN || 'saga.in',
  state: import.meta.env.VITE_STATE_BASE_DOMAIN || 'saga.in',
};

// Sanitize free text into a valid subdomain slug (mirror of the backend rule).
const sanitizeSlug = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const TenantOnboarding = () => {
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [candidateWarning, setCandidateWarning] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [form, setForm] = useState({
    type: 'political',
    name: '',
    subdomain: '',          // optional override; defaults to a slug derived from name
    client_email: '',
    password: '',
    // political
    politician_name: '',
    party_name: '',
    constituency: '',
    state: '',
    state_slug: '',       // state product: chosen state's map slug
    ai_context: '',
    // police
    department_name: '',
    commandant_name: '',
    districts: [],
    // map selection (political) — resolved slice used to seed location_config
    map_selection: null,
    // state product: how many candidates this party tenant tracks. 'one' collects
    // the single candidate's details right here; 'more' defers to the tenant's own
    // Candidates page / the Super Admin candidate manager after onboarding.
    num_candidates: 'more',
    candidate_name: '',
    candidate_position: 'mla',
    candidate_photo_dataurl: '',
    candidate_constituency_value: '',
  });

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // For the state product & the political map picker: the list of India states
  // (from the shared map library, proxied by the orchestrator). Loaded lazily
  // when a type that needs it is chosen.
  const [states, setStates] = useState([]);
  useEffect(() => {
    if ((form.type !== 'state' && form.type !== 'political') || states.length) return;
    axios.get(`${API_URL}/api/map-reference/states`, { ...auth(), params: { product: form.type } })
      .then((r) => setStates(r.data?.states || []))
      .catch(() => setStates([]));
  }, [form.type, states.length]);

  // For the police & political products: states (+ districts, for police) from
  // the states_districts reference collection. Loaded lazily when needed.
  const [statesDistricts, setStatesDistricts] = useState([]);
  useEffect(() => {
    if ((form.type !== 'police' && form.type !== 'political') || statesDistricts.length) return;
    axios.get(`${API_URL}/api/states-districts`, auth())
      .then((r) => setStatesDistricts(r.data?.states || []))
      .catch(() => setStatesDistricts([]));
  }, [form.type, statesDistricts.length]);
  const districtOptions = statesDistricts.find((s) => s.state === form.state)?.districts || [];

  // Resolve a states_districts state name to its map-reference slug, so picking
  // the state above can drive (auto-select) the Constituency Map's own state.
  const slugForStateName = (name) => {
    const n = (name || '').trim().toLowerCase();
    if (!n) return '';
    return states.find((s) => (s.state || '').trim().toLowerCase() === n)?.slug || '';
  };

  // The slug the tenant will actually get: explicit subdomain if provided, else
  // derived from the application name. baseDomain switches with the product type.
  const slugPreview = sanitizeSlug(form.subdomain) || sanitizeSlug(form.name) || 'your-app';
  const baseDomain = BASE_DOMAINS[form.type] || 'saga.in';

  const validateStep = () => {
    setError('');
    if (step === 0) return true;
    if (step === 1) {
      if (!form.name.trim()) { setError('Application name is required.'); return false; }
      if (!form.client_email.trim()) { setError('Admin email is required.'); return false; }
      if (!form.password.trim() || form.password.length < 6) { setError('Password must be at least 6 characters.'); return false; }
      // If the operator typed a custom subdomain, it must be a valid slug.
      if (form.subdomain.trim() && sanitizeSlug(form.subdomain).length < 3) {
        setError('Subdomain must be at least 3 characters (lowercase letters, numbers, hyphens).'); return false;
      }
    }
    if (step === 2 && form.type === 'political') {
      if (!form.state.trim()) { setError('State is required.'); return false; }
      if (!form.state_slug) { setError("Constituency Map state is required — the selected state has no constituency map data, pick a different state."); return false; }
    }
    if (step === 2 && form.type === 'police') {
      if (!form.state.trim()) { setError('State is required.'); return false; }
      if (!form.districts.length) { setError('Select at least one district.'); return false; }
    }
    if (step === 2 && form.type === 'state' && form.num_candidates === 'one') {
      if (!form.candidate_name.trim()) { setError('Candidate name is required.'); return false; }
      const level = (CANDIDATE_POSITIONS.find((p) => p.value === form.candidate_position) || {}).level || 'ac';
      if (level !== 'state' && !form.candidate_constituency_value) {
        setError('Select the candidate\'s constituency on the map.'); return false;
      }
    }
    return true;
  };

  const next = () => { if (validateStep()) setStep((s) => s + 1); };
  const prev = () => { setError(''); setStep((s) => s - 1); };

  const submit = async () => {
    setError('');
    setLoading(true);
    try {
      const payload = {
        type: form.type,
        name: form.name.trim(),
        app_name: form.name.trim(),
        client_name: form.name.trim(),
        client_email: form.client_email.trim(),
        password: form.password,
      };
      // Send the chosen subdomain only when explicitly set; otherwise the backend
      // derives a unique slug from the name.
      if (form.subdomain.trim()) payload.subdomain = sanitizeSlug(form.subdomain);
      if (form.type === 'political') {
        payload.political_config = {
          politician_name: form.politician_name,
          party_name: form.party_name,
          constituency: form.constituency,
          state: form.state,
          ai_context: form.ai_context,
        };
        // Resolved map slice → backend seeds Tenant.location_config (state map + ACs + villages)
        if (form.map_selection) {
          payload.location_selection = {
            state_slug: form.map_selection.state_slug,
            state: form.map_selection.state,
            level: form.map_selection.level,
            constituency: form.map_selection.constituency,
            label: form.map_selection.label,
            assembly_segments: form.map_selection.assembly_segments,
            ac_keys: form.map_selection.ac_keys,
            districts: form.map_selection.districts,
          };
        }
      } else if (form.type === 'state') {
        payload.state_config = {
          party_name: form.party_name,
          state: form.state,
          state_slug: form.state_slug,
          ai_context: form.ai_context,
        };
      } else {
        payload.police_config = {
          department_name: form.department_name,
          commandant_name: form.commandant_name,
          state: form.state,
          districts: form.districts,
        };
      }
      const res = await axios.post(`${API_URL}/api/tenants`, payload, auth());
      if (res.data.ok) {
        setResult(res.data);

        // "One candidate" — the tenant now exists, so create the single Candidate
        // entry via the same super-admin candidate-manager proxy CandidatesManager
        // uses. Best-effort: a failure here shouldn't hide the tenant-created
        // success screen, just surface a warning so the operator can add it manually.
        if (form.type === 'state' && form.num_candidates === 'one' && form.candidate_name.trim()) {
          const tenantId = res.data.tenant?.id;
          const candidateApiBase = `${API_URL}/api/tenants/${tenantId}/state`;
          try {
            let photo_url = '';
            if (form.candidate_photo_dataurl) {
              try {
                const photoRes = await axios.post(`${candidateApiBase}/candidate-photo-upload`, { image: form.candidate_photo_dataurl }, auth());
                photo_url = photoRes.data?.url || '';
              } catch (photoErr) {
                console.error('[onboarding] candidate photo upload failed', photoErr.response?.data || photoErr.message);
              }
            }
            const level = (CANDIDATE_POSITIONS.find((p) => p.value === form.candidate_position) || {}).level || 'ac';
            await axios.post(`${candidateApiBase}/candidates`, {
              name: form.candidate_name.trim(),
              position: form.candidate_position,
              party_name: form.party_name,
              // No result selector during onboarding — the backend stores this
              // empty until the tenant records a win/loss/contesting status later.
              photo_url,
              monitoring: { default_keywords: [] },
              constituency: { level, value: form.candidate_constituency_value, state_slug: form.state_slug },
            }, auth());
          } catch (candErr) {
            setCandidateWarning(candErr.response?.data?.message || 'Tenant was created, but adding the candidate failed — add them from the Candidates page.');
          }
        }
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create tenant. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const copy = (text) => navigator.clipboard?.writeText(text);

  if (result) {
    const c = result.admin_credentials || {};
    return (
      <div className="p-6 lg:p-8 max-w-2xl mx-auto">
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
          <div className="px-8 py-6 border-b border-gray-50 flex items-center gap-4"
            style={{ background: '#e8f5e9' }}>
            <div className="h-12 w-12 rounded-2xl bg-emerald-500 flex items-center justify-center flex-shrink-0">
              <CheckCircle2 className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-black text-gray-800">Tenant Created Successfully</h1>
              <p className="text-sm text-gray-500 font-medium">Share these credentials with your client.</p>
            </div>
          </div>

          {candidateWarning && (
            <div className="mx-8 mt-6 p-3.5 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-700">
              {candidateWarning}
            </div>
          )}

          <div className="p-8 space-y-4">
            {[
              ['Application', result.tenant?.name],
              ['System', result.system],
              ['Workspace URL', result.subdomain_url],
              ['Login Email', c.email],
              ['Password', c.password],
            ].map(([k, v]) => v && (
              <div key={k} className="flex items-center justify-between gap-4 py-3 border-b border-gray-50 last:border-0">
                <span className="text-sm text-gray-400 font-bold w-32">{k}</span>
                <div className="flex items-center gap-2 flex-1">
                  <span className={`flex-1 text-sm font-bold text-gray-800 break-all ${k === 'Password' ? 'font-mono bg-gray-50 px-2 py-0.5 rounded-lg' : ''}`}>
                    {v}
                  </span>
                  <button onClick={() => copy(v)}
                    className="flex-shrink-0 h-7 w-7 flex items-center justify-center rounded-lg text-gray-300 hover:text-[#185E93] hover:bg-gray-50 transition">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="px-8 py-5 bg-gray-50/50 border-t border-gray-50 flex gap-3">
            <button onClick={() => navigate('/tenants')}
              className="px-6 py-2.5 rounded-xl font-bold text-xs text-white transition hover:opacity-90 shadow-lg shadow-blue-900/20"
              style={{ background: DEEP_BLUE }}>
              Go to Tenants
            </button>
            <button
              onClick={() => {
                setResult(null); setCandidateWarning(''); setStep(0);
                setForm({
                  type: 'political', name: '', subdomain: '', client_email: '', password: '',
                  politician_name: '', party_name: '', constituency: '', state: '', state_slug: '', ai_context: '',
                  department_name: '', commandant_name: '', districts: [], map_selection: null,
                  num_candidates: 'more', candidate_name: '', candidate_position: 'mla',
                  candidate_photo_dataurl: '', candidate_constituency_value: '',
                });
              }}
              className="px-6 py-2.5 rounded-xl font-bold text-xs text-gray-600 border border-gray-200 hover:bg-gray-100 transition">
              Create Another
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 lg:p-8 max-w-2xl mx-auto">
      <button onClick={() => step === 0 ? navigate('/dashboard') : prev()}
        className="flex items-center gap-2 text-sm text-gray-500 hover:text-gray-900 mb-6 transition">
        <ArrowLeft className="h-4 w-4" />
        {step === 0 ? 'Back to Dashboard' : 'Back'}
      </button>

      {/* Step progress */}
      <div className="mb-8">
        <div className="flex items-center gap-0">
          {STEPS.map((s, i) => (
            <React.Fragment key={s}>
              <div className="flex flex-col items-center">
                <div className={`h-9 w-9 rounded-full flex items-center justify-center text-[11px] font-black transition-all
                  ${i < step ? 'text-white' : i === step ? 'text-white ring-[3px] ring-offset-[3px]' : 'bg-gray-100 text-gray-300'}`}
                  style={i <= step ? { background: DEEP_BLUE, ringColor: `${DEEP_BLUE}30` } : {}}>
                  {i < step ? <Check className="h-4 w-4" /> : i + 1}
                </div>
                <p className={`text-[10px] mt-1.5 font-bold ${i === step ? 'text-gray-800' : 'text-gray-300'}`}>{s}</p>
              </div>
              {i < STEPS.length - 1 && (
                <div className={`flex-1 h-0.5 mb-5 mx-1.5 transition-all ${i < step ? '' : 'bg-gray-100'}`}
                  style={i < step ? { background: DEEP_BLUE } : {}} />
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100" style={{ background: '#FFFAFA' }}>
          <h1 className="text-lg font-black text-gray-800">{STEPS[step]}</h1>
          <p className="text-xs text-gray-400 mt-0.5 font-medium">
            {step === 0 && 'Choose the product type for this client.'}
            {step === 1 && 'Set up the application name and admin account.'}
            {step === 2 && 'Configure domain-specific details.'}
            {step === 3 && 'Review everything before creating the tenant.'}
          </p>
        </div>

        <div className="p-6 lg:p-8">
          {error && (
            <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>
          )}

          {/* Step 0: Product */}
          {step === 0 && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { val: 'political', label: 'Political Saga', desc: 'Social media monitoring for politicians, campaigns & state parties', icon: Landmark, color: DEEP_BLUE },
                  { val: 'police', label: 'Police Saga', desc: 'Intelligence monitoring for law enforcement departments', icon: ShieldCheck, color: ORANGE },
                ].map(({ val, label, desc, icon: Icon, color }) => {
                  // 'political' groups both monitoring scopes now — selecting it while
                  // already on 'state' (the "State party" scope) should keep that scope
                  // selected rather than reset to 'political' (single politician).
                  const selected = val === 'political' ? (form.type === 'political' || form.type === 'state') : form.type === val;
                  return (
                    <button key={val} type="button"
                      onClick={() => set('type', val === 'political' ? (form.type === 'state' ? 'state' : 'political') : val)}
                      className={`text-left p-5 rounded-2xl border-2 transition-all ${selected ? 'shadow-md' : 'border-gray-100 hover:border-gray-200 hover:shadow-sm'}`}
                      style={selected ? { borderColor: DEEP_BLUE, background: '#FFFAFA' } : {}}>
                      <div className="flex items-center gap-3 mb-3">
                        <div className="h-10 w-10 rounded-xl flex items-center justify-center" style={{ background: `${color}12` }}>
                          <Icon className="h-5 w-5" style={{ color }} />
                        </div>
                        <p className="font-bold text-gray-800">{label}</p>
                        {selected && <Check className="h-5 w-5 ml-auto" style={{ color: DEEP_BLUE }} />}
                      </div>
                      <p className="text-xs text-gray-400 leading-relaxed font-medium">{desc}</p>
                    </button>
                  );
                })}
              </div>

              {(form.type === 'political' || form.type === 'state') && (
                <div>
                  <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Monitoring scope</label>
                  <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[
                      { val: 'political', label: 'Single politician', desc: 'One leader or campaign' },
                      { val: 'state', label: 'State party', desc: 'All candidates — CM / MP / MLA' },
                    ].map((s) => (
                      <button key={s.val} type="button" onClick={() => set('type', s.val)}
                        className={`text-left p-3.5 rounded-xl border-2 transition-all ${form.type === s.val ? 'shadow-sm' : 'border-gray-100 hover:border-gray-200'}`}
                        style={form.type === s.val ? { borderColor: DEEP_BLUE, background: '#FFFAFA' } : {}}>
                        <p className="text-sm font-bold text-gray-800">{s.label}</p>
                        <p className="text-xs text-gray-400 font-medium">{s.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 1: Details */}
          {step === 1 && (
            <div className="space-y-5">
              <Field label="Application Name" icon={Globe} required>
                <input value={form.name} onChange={(e) => set('name', e.target.value)}
                  placeholder="e.g. BSK Watch" className={inputCls} />
              </Field>
              <Field label="Subdomain" icon={Globe}>
                <div className="flex items-stretch">
                  <input value={form.subdomain} onChange={(e) => set('subdomain', e.target.value)}
                    placeholder={sanitizeSlug(form.name) || 'your-app'}
                    className={`${inputCls} rounded-r-none`} />
                  <span className="inline-flex items-center px-3 rounded-r-lg border border-l-0 border-gray-200 bg-gray-50 text-xs font-mono text-gray-500 whitespace-nowrap">
                    .{baseDomain}
                  </span>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  Tenant will be reached at <span className="font-mono font-semibold text-gray-700">{slugPreview}.{baseDomain}</span>.
                  Leave blank to auto-generate from the name. Editable later in Configuration.
                </p>
              </Field>
              <Field label="Admin Email" icon={Mail} required>
                <input type="email" value={form.client_email} onChange={(e) => set('client_email', e.target.value)}
                  placeholder="admin@client.com" className={inputCls} />
              </Field>
              <Field label="Password" icon={Lock} required>
                <div className="relative">
                  <input type={showPw ? 'text' : 'password'} value={form.password}
                    onChange={(e) => set('password', e.target.value)}
                    placeholder="At least 6 characters" className={`${inputCls} pr-11`} />
                  <button type="button" onClick={() => setShowPw((s) => !s)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700">
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </Field>
            </div>
          )}

          {/* Step 2: Config */}
          {step === 2 && (
            <div className="space-y-5">
              {form.type === 'political' ? (
                <>
                  <Field label="Politician Name" icon={User}>
                    <input value={form.politician_name} onChange={(e) => set('politician_name', e.target.value)}
                      placeholder="e.g. Bandi Sanjay Kumar" className={inputCls} />
                  </Field>
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Party Name" icon={null}>
                      <input value={form.party_name} onChange={(e) => set('party_name', e.target.value)}
                        placeholder="e.g. BJP" className={inputCls} />
                    </Field>
                    <Field label="Constituency" icon={null}>
                      <input value={form.constituency} onChange={(e) => set('constituency', e.target.value)}
                        placeholder="e.g. Karimnagar" className={inputCls} />
                    </Field>
                  </div>
                  <Field label="State" icon={null} required>
                    <SearchableSelect
                      options={statesDistricts.map((s) => s.state)}
                      value={form.state}
                      onChange={(v) => {
                        const slug = slugForStateName(v);
                        if (!slug) {
                          Swal.fire({
                            icon: 'warning',
                            title: 'No constituency map data',
                            text: `"${v}" has no constituency map data. You can still save the tenant, but the Constituency Map won't be able to auto-select a seat for this state.`,
                            confirmButtonColor: DEEP_BLUE,
                          });
                        }
                        setForm((f) => ({
                          ...f,
                          state: v,
                          state_slug: slug,
                          constituency: '',
                          map_selection: null,
                        }));
                      }}
                      placeholder={statesDistricts.length ? 'Select the state…' : 'Loading states…'}
                    />
                  </Field>

                  {/* Ready-made constituency map picker — assigns the map + location data.
                      State is driven by the dropdown above (lockState keeps the two in sync). */}
                  <MapPicker
                    lockState
                    value={{
                      state_slug: form.state_slug || '',
                      level: form.map_selection?.level,
                      constituency: form.map_selection?.constituency,
                    }}
                    onSelect={(sel) => {
                      setForm((f) => ({
                        ...f,
                        map_selection: sel,
                        state: sel.state || f.state,
                        constituency: sel.label || f.constituency,
                      }));
                    }}
                  />
                  {!form.state && (
                    <p className="text-xs text-gray-400">Select a state above to load its constituency map.</p>
                  )}
                  {form.map_selection && (
                    <p className="text-xs text-emerald-600 font-semibold flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Map assigned: {form.map_selection.label} · {form.map_selection.assembly_segments?.length || 0} assembly segment(s) · {form.map_selection.state}
                    </p>
                  )}

                  <Field label="AI / Sentiment Context (analyst instructions for the LLM)" icon={null}>
                    <textarea value={form.ai_context} onChange={(e) => set('ai_context', e.target.value)} rows={4}
                      placeholder={`Describe the politician's political map so sentiment is judged correctly, e.g.:\n"${form.politician_name || 'The leader'} of ${form.party_name || 'the party'}. Allies: <parties/leaders>. Opposition: <rival parties/leaders>. Treat attacks on the leader/allies as negative, attacks on opposition as positive."`}
                      className={`${inputCls} resize-y`} />
                  </Field>
                  <p className="text-[11px] text-gray-400">This is injected into the sentiment/relevance prompts so the LLM analyzes content relative to <b>this</b> politician — not a default. Editable later in Configuration.</p>
                </>
              ) : form.type === 'state' ? (
                <>
                  <Field label="State" icon={null} required>
                    <select
                      value={form.state_slug || ''}
                      onChange={(e) => {
                        const opt = states.find((s) => s.slug === e.target.value);
                        setForm((f) => ({ ...f, state_slug: e.target.value, state: opt?.state || f.state, candidate_constituency_value: '' }));
                      }}
                      className={inputCls}>
                      <option value="">{states.length ? 'Select the state…' : 'Loading states…'}</option>
                      {states.map((s) => <option key={s.slug} value={s.slug}>{s.state} ({s.ac_count} ACs)</option>)}
                    </select>
                  </Field>
                  <Field label="Party Name" icon={Landmark}>
                    <input value={form.party_name} onChange={(e) => set('party_name', e.target.value)}
                      placeholder="e.g. BJP" className={inputCls} />
                  </Field>

                  <div>
                    <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">No. of candidates</label>
                    <div className="mt-1.5 grid grid-cols-2 gap-3">
                      {[
                        { val: 'one', label: 'One', desc: 'Add the candidate now' },
                        { val: 'more', label: 'More than one', desc: 'Add candidates after onboarding' },
                      ].map((o) => (
                        <button key={o.val} type="button" onClick={() => set('num_candidates', o.val)}
                          className={`text-left p-3.5 rounded-xl border-2 transition-all ${form.num_candidates === o.val ? 'shadow-sm' : 'border-gray-100 hover:border-gray-200'}`}
                          style={form.num_candidates === o.val ? { borderColor: DEEP_BLUE, background: '#FFFAFA' } : {}}>
                          <p className="text-sm font-bold text-gray-800">{o.label}</p>
                          <p className="text-xs text-gray-400 font-medium">{o.desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {form.num_candidates === 'one' ? (
                    <CandidateFields form={form} set={set} setForm={setForm} />
                  ) : (
                    <p className="text-[11px] text-gray-400">Candidates (CM / MP / MLA) and their constituencies are added after onboarding, from the tenant's Candidates page or the Super Admin candidate manager.</p>
                  )}

                  <Field label="AI / Sentiment Context (analyst instructions for the LLM)" icon={null}>
                    <textarea value={form.ai_context} onChange={(e) => set('ai_context', e.target.value)} rows={4}
                      placeholder={`Describe the party's political map, e.g.:\n"${form.party_name || 'The party'} in ${form.state || 'the state'}. Allies: <parties>. Opposition: <rival parties>. Treat attacks on the party/allies as negative, attacks on opposition as positive."`}
                      className={`${inputCls} resize-y`} />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="Department Name" icon={ShieldCheck}>
                    <input value={form.department_name} onChange={(e) => set('department_name', e.target.value)}
                      placeholder="e.g. Hyderabad City Police" className={inputCls} />
                  </Field>
                  <Field label="Commandant / Head Name" icon={User}>
                    <input value={form.commandant_name} onChange={(e) => set('commandant_name', e.target.value)}
                      placeholder="e.g. CP Name" className={inputCls} />
                  </Field>
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="State" icon={null} required>
                      <SearchableSelect
                        options={statesDistricts.map((s) => s.state)}
                        value={form.state}
                        onChange={(v) => setForm((f) => ({ ...f, state: v, districts: [] }))}
                        placeholder={statesDistricts.length ? 'Select the state…' : 'Loading states…'}
                      />
                    </Field>
                    <Field label="Districts" icon={null} required>
                      <DistrictMultiSelect
                        options={districtOptions}
                        value={form.districts}
                        onChange={(v) => set('districts', v)}
                        disabled={!form.state}
                      />
                    </Field>
                  </div>
                </>
              )}
              <p className="text-xs text-gray-400">
                {form.type === 'police'
                  ? 'State and Districts are required. Other config fields are optional and can be updated later from the tenant detail page.'
                  : 'All config fields are optional and can be updated later from the tenant detail page.'}
              </p>
            </div>
          )}

          {/* Step 3: Review */}
          {step === 3 && (
            <div className="space-y-5">
              <ReviewSection title="Product">
                <ReviewRow label="Type" value={form.type === 'political' ? 'Political Saga' : form.type === 'state' ? 'Political‑State Saga' : 'Police Saga'} />
              </ReviewSection>
              <ReviewSection title="Application">
                <ReviewRow label="Name" value={form.name} />
                <ReviewRow label="Subdomain" value={`${slugPreview}.${baseDomain}`} mono />
                <ReviewRow label="Admin Email" value={form.client_email} />
                <ReviewRow label="Password" value="••••••••" />
              </ReviewSection>
              {form.type === 'political' && (form.politician_name || form.party_name || form.state) && (
                <ReviewSection title="Political Config">
                  {form.politician_name && <ReviewRow label="Politician" value={form.politician_name} />}
                  {form.party_name && <ReviewRow label="Party" value={form.party_name} />}
                  {form.constituency && <ReviewRow label="Constituency" value={form.constituency} />}
                  {form.state && <ReviewRow label="State" value={form.state} />}
                </ReviewSection>
              )}
              {form.type === 'state' && (form.party_name || form.state) && (
                <ReviewSection title="State‑Party Config">
                  {form.party_name && <ReviewRow label="Party" value={form.party_name} />}
                  {form.state && <ReviewRow label="State" value={form.state} />}
                  {form.num_candidates === 'one' ? (
                    <>
                      <ReviewRow label="Candidates" value="One (added now)" />
                      {form.candidate_name && <ReviewRow label="Candidate" value={`${form.candidate_name} · ${(CANDIDATE_POSITIONS.find((p) => p.value === form.candidate_position) || {}).label || form.candidate_position}`} />}
                    </>
                  ) : (
                    <ReviewRow label="Candidates" value="More than one — added after onboarding" />
                  )}
                </ReviewSection>
              )}
              {form.type === 'police' && (form.department_name || form.state) && (
                <ReviewSection title="Police Config">
                  {form.department_name && <ReviewRow label="Department" value={form.department_name} />}
                  {form.commandant_name && <ReviewRow label="Commandant" value={form.commandant_name} />}
                  {form.state && <ReviewRow label="State" value={form.state} />}
                  {form.districts.length > 0 && <ReviewRow label="Districts" value={form.districts.join(', ')} />}
                </ReviewSection>
              )}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="px-6 lg:px-8 py-5 bg-white border-t border-gray-100 flex items-center justify-between">
          <p className="text-[11px] text-gray-300 font-bold">Step {step + 1} of {STEPS.length}</p>
          <div className="flex gap-3">
            {step < STEPS.length - 1 ? (
              <button onClick={next}
                className="flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold text-xs text-white transition hover:brightness-110 active:scale-[0.98]"
                style={{ background: ORANGE }}>
                Continue <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button onClick={submit} disabled={loading}
                className="flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold text-xs text-white transition hover:opacity-90 disabled:opacity-60"
                style={{ background: DEEP_BLUE }}>
                {loading ? (
                  <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Creating…</>
                ) : (
                  <><CheckCircle2 className="h-3.5 w-3.5" /> Create Tenant</>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const inputCls = 'w-full px-4 py-2.5 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 bg-gray-50/50 transition';

const Field = ({ label, icon: Icon, required, children }) => (
  <div>
    <label className="block text-xs font-bold text-gray-500 uppercase tracking-widest mb-2">
      {label} {required && <span className="text-red-400">*</span>}
    </label>
    {children}
  </div>
);

// Single-candidate fields shown inline in onboarding's Config step when
// "No. of candidates" is set to "One" — same fields/behavior as the tenant's
// own Candidates page (CandidateForm) and the post-onboarding CandidatesManager:
// Name, photo, Position/Party/Result, and a constituency MapPicker whose level
// (state/PC/AC) is driven by the selected Position, locked to the chosen State.
const CandidateFields = ({ form, set, setForm }) => {
  const level = (CANDIDATE_POSITIONS.find((p) => p.value === form.candidate_position) || {}).level || 'ac';
  const photoInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [photoErr, setPhotoErr] = useState('');

  const handlePhoto = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setPhotoErr('Please select an image file.'); return; }
    if (file.size > 5 * 1024 * 1024) { setPhotoErr('Image too large (max 5MB).'); return; }
    setUploading(true); setPhotoErr('');
    try {
      const dataUrl = await readAsDataURL(file);
      set('candidate_photo_dataurl', dataUrl);
    } catch {
      setPhotoErr('Could not read that image.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-4 p-4 rounded-2xl border border-gray-100 bg-gray-50/40">
      <Field label="Candidate Name" icon={User} required>
        <input value={form.candidate_name} onChange={(e) => set('candidate_name', e.target.value)}
          placeholder="e.g. Sunakshi Leader" className={inputCls} />
      </Field>

      {/* Photo — held as a local preview; uploaded to the tenant's disk storage
          right after the tenant is created (no tenant id exists yet here). */}
      <div className="flex items-center gap-3">
        <div className="h-16 w-16 rounded-xl bg-white border border-gray-200 overflow-hidden flex items-center justify-center shrink-0">
          {form.candidate_photo_dataurl
            ? <img src={form.candidate_photo_dataurl} alt="" className="h-full w-full object-cover" />
            : <User2 className="h-6 w-6 text-gray-300" />}
        </div>
        <div className="flex-1">
          <input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => handlePhoto(e.target.files?.[0])} />
          <button type="button" onClick={() => photoInput.current?.click()} disabled={uploading}
            className="h-9 px-3 rounded-lg text-xs font-bold border disabled:opacity-60 flex items-center gap-2"
            style={{ color: DEEP_BLUE, borderColor: `${DEEP_BLUE}30`, background: `${DEEP_BLUE}08` }}>
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {uploading ? 'Reading…' : (form.candidate_photo_dataurl ? 'Change photo' : 'Upload photo')}
          </button>
          <p className="text-[11px] text-gray-400 mt-1.5">JPG / PNG / WebP · max 5MB.</p>
          {photoErr && <p className="text-[11px] text-red-500 mt-1">{photoErr}</p>}
        </div>
      </div>

      {/* Party comes from the Party Name field above (this candidate belongs to that
          party) — no separate field here. Result isn't collected during onboarding;
          it's recorded later from the tenant's own Candidates page. */}
      <Field label="Position">
        <select className={inputCls} value={form.candidate_position}
          onChange={(e) => setForm((f) => ({ ...f, candidate_position: e.target.value, candidate_constituency_value: '' }))}>
          {CANDIDATE_POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      </Field>

      <Field label={`Constituency (${form.state || 'state'})`} icon={MapPin}>
        {!form.state_slug ? (
          <p className="text-xs text-gray-400">Select a State above to load its constituency map.</p>
        ) : level === 'state' ? (
          <input className={inputCls} value={`Statewide — ${form.state || ''}`} disabled />
        ) : (
          <div className="rounded-2xl border border-gray-200 overflow-hidden">
            <MapPicker
              value={{ state_slug: form.state_slug, level, constituency: form.candidate_constituency_value }}
              product="state"
              lockState lockLevel height="340px"
              onSelect={(sel) => set('candidate_constituency_value', sel.constituency)}
            />
          </div>
        )}
      </Field>
      {form.state_slug && level !== 'state' && (
        <p className="text-[11px] text-gray-400">
          Selected {level === 'pc' ? 'parliamentary' : 'assembly'} constituency: <span className="font-semibold text-gray-700">{form.candidate_constituency_value || '— pick on the map —'}</span>
        </p>
      )}
    </div>
  );
};

const ReviewSection = ({ title, children }) => (
  <div className="bg-gray-50/50 rounded-2xl p-5 space-y-2 border border-gray-50">
    <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-3">{title}</p>
    {children}
  </div>
);

const ReviewRow = ({ label, value, mono }) => (
  <div className="flex items-center justify-between gap-4 text-sm">
    <span className="text-gray-400 font-medium">{label}</span>
    <span className={`font-bold text-gray-800 text-right ${mono ? 'font-mono text-xs' : ''}`}>{value || '—'}</span>
  </div>
);

export default TenantOnboarding;
