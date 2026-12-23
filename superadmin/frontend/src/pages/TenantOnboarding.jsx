import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import Swal from 'sweetalert2';
import {
  Landmark, ShieldCheck, CheckCircle2, Copy, ArrowLeft,
  ArrowRight, Eye, EyeOff, User, Mail, Lock, Globe, Check, Users, Clock3
} from 'lucide-react';
import MapPicker from '../components/MapPicker';
import RosterManager from '../components/RosterManager';
import { SearchableSelect, DistrictMultiSelect } from '../components/StatePickers';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const MED_BLUE = '#2E6893';
const ORANGE = '#E05F27';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

const STEPS = ['Product', 'Details', 'Config', 'Review'];

// The roster IS a step as far as the user is concerned, but it can only happen after the
// tenant exists — it needs the tenant's id and its ally/opposition lists to validate
// anything. So it is shown in the progress bar while staying out of the wizard's own
// step/validation flow (STEPS drives that, and must keep its 4 entries). Police has no
// stance pipeline, so no roster step.
const ROSTER_TYPES = ['political', 'state'];
const displaySteps = (type) => (ROSTER_TYPES.includes(type) ? [...STEPS, 'Roster'] : STEPS);

const Stepper = ({ steps, current }) => (
  <div className="mb-8">
    <div className="flex items-center gap-0">
      {steps.map((s, i) => (
        <React.Fragment key={s}>
          <div className="flex flex-col items-center">
            <div className={`h-9 w-9 rounded-full flex items-center justify-center text-[11px] font-black transition-all
              ${i < current ? 'text-white' : i === current ? 'text-white ring-[3px] ring-offset-[3px]' : 'bg-gray-100 text-gray-300'}`}
              style={i <= current ? { background: DEEP_BLUE, ringColor: `${DEEP_BLUE}30` } : {}}>
              {i < current ? <Check className="h-4 w-4" /> : i + 1}
            </div>
            <p className={`text-[10px] mt-1.5 font-bold ${i === current ? 'text-gray-800' : 'text-gray-300'}`}>{s}</p>
            {s === 'Roster' && <p className="text-[9px] font-bold text-gray-300 leading-none">optional</p>}
          </div>
          {i < steps.length - 1 && (
            <div className={`flex-1 h-0.5 mb-5 mx-1.5 transition-all ${i < current ? '' : 'bg-gray-100'}`}
              style={i < current ? { background: DEEP_BLUE } : {}} />
          )}
        </React.Fragment>
      ))}
    </div>
  </div>
);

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
  // The optional post-creation roster step: 'ask' | 'now' | 'later'. The roster needs the
  // tenant's id and its camp lists, so it cannot be done before the tenant exists.
  const [rosterStep, setRosterStep] = useState('ask');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [showPw, setShowPw] = useState(false);

  const [form, setForm] = useState({
    type: 'political',
    name: '',
    subdomain: '',          // optional override; defaults to a slug derived from name
    client_email: '',
    password: '',
    send_email: true,       // send welcome email check
    // political
    politician_name: '',
    politician_aliases: '', // comma-separated spellings / short names
    party_name: '',
    party_aliases: '',      // comma-separated short codes, e.g. "BJP"
    opposition_parties: '', // comma-separated opposition party codes
    client_in_power: '',    // 'yes' | 'no' — required: decides who unnamed complaints blame
    monitoring_languages: '', // optional codes; blank = English + the state's language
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
      if (!form.politician_name.trim()) { setError('Politician name is required.'); return false; }
      if (!form.party_name.trim()) { setError('Party name is required.'); return false; }
      if (!form.client_in_power) { setError('Say whether the politician’s party holds office — it decides who is blamed for unnamed civic complaints.'); return false; }
      if (!form.state.trim()) { setError('State is required.'); return false; }
      if (!form.state_slug) { setError("Constituency Map state is required — the selected state has no constituency map data, pick a different state."); return false; }
    }
    if (step === 2 && form.type === 'police') {
      if (!form.state.trim()) { setError('State is required.'); return false; }
      if (!form.districts.length) { setError('Select at least one district.'); return false; }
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
        send_email: form.send_email,
      };
      // Send the chosen subdomain only when explicitly set; otherwise the backend
      // derives a unique slug from the name.
      if (form.subdomain.trim()) payload.subdomain = sanitizeSlug(form.subdomain);
      if (form.type === 'political') {
        const csv = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
        payload.political_config = {
          politician_name: form.politician_name.trim(),
          politician_aliases: csv(form.politician_aliases),
          party_name: form.party_name.trim(),
          party_aliases: csv(form.party_aliases),
          opposition_parties: csv(form.opposition_parties),
          client_in_power: form.client_in_power === 'yes',
          ...(csv(form.monitoring_languages).length ? { monitoring_languages: csv(form.monitoring_languages).map((l) => l.toLowerCase()) } : {}),
          constituency: form.constituency,
          state: form.state,
          state_slug: form.state_slug,
          // AI / Sentiment Context feature disabled per request — not sent for any product type.
          // ai_context: form.ai_context,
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
        } else if (form.state_slug) {
          // No seat picked: the backend seeds the whole state's map.
          payload.location_selection = { state_slug: form.state_slug, state: form.state };
          payload.state_slug = form.state_slug;
        }
      } else if (form.type === 'state') {
        payload.state_config = {
          party_name: form.party_name,
          state: form.state,
          state_slug: form.state_slug,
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
      if (res.data.ok) setResult(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create tenant. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const copy = (text) => navigator.clipboard?.writeText(text);

  if (result) {
    const c = result.admin_credentials || {};
    const rosterTenantId = result.tenant?.id;
    // Police has no stance pipeline, so there is no roster to offer there.
    const canRoster = ['political', 'state'].includes(form.type) && !!rosterTenantId;
    return (
      <div className={`p-6 lg:p-8 mx-auto space-y-6 ${rosterStep === 'now' ? 'max-w-6xl' : 'max-w-2xl'}`}>
        <Stepper steps={displaySteps(form.type)} current={4} />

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
            {result.dns && (
              <p className={`text-sm font-medium ${result.dns.ok ? 'text-gray-500' : 'text-red-600'}`}>
                {result.dns.message}
              </p>
            )}
          </div>

          <div className="px-8 py-5 bg-gray-50/50 border-t border-gray-50 flex gap-3">
            <button onClick={() => navigate('/tenants')}
              className="px-6 py-2.5 rounded-xl font-bold text-xs text-white transition hover:opacity-90 shadow-lg shadow-blue-900/20"
              style={{ background: DEEP_BLUE }}>
              Go to Tenants
            </button>
            <button
              onClick={() => { setResult(null); setStep(0); setRosterStep('ask'); setForm({ type: 'political', name: '', subdomain: '', client_email: '', password: '', politician_aliases: '', party_aliases: '', opposition_parties: '', client_in_power: '', monitoring_languages: '', politician_name: '', party_name: '', constituency: '', state: '', department_name: '', commandant_name: '', districts: [] }); }}
              className="px-6 py-2.5 rounded-xl font-bold text-xs text-gray-600 border border-gray-200 hover:bg-gray-100 transition">
              Create Another
            </button>
          </div>
        </div>

        {/* Optional next step: the stance roster. Deliberately NOT a gate on finishing
            onboarding — the tenant is already usable, and a roster is usually assembled
            from an MLA list that nobody has to hand at this moment. */}
        {canRoster && rosterStep === 'ask' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="px-8 py-6 border-b border-gray-50 flex items-start gap-4">
              <div className="h-12 w-12 rounded-2xl bg-gray-100 flex items-center justify-center flex-shrink-0">
                <Users className="h-6 w-6 text-gray-500" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-black text-gray-800">Stance Roster</h2>
                  <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Optional
                  </span>
                </div>
                <p className="text-sm text-gray-500 font-medium mt-0.5">
                  The people, parties and institutions that sentiment analysis should recognise.
                </p>
              </div>
            </div>

            <div className="px-8 py-5 text-xs text-gray-600 leading-relaxed space-y-2">
              <p>
                Until a roster is in place, this tenant still collects and stores posts, and
                keyword and profile monitoring work as normal — but posts get <b>no stance
                verdict</b>, so the &quot;good for us / bad for us&quot; analytics stay empty.
              </p>
              <p>
                Most rosters are built from a constituency-wise MLA list, so it is normal to do
                this later. You can set it up any time from
                <b> Tenants &rarr; this tenant &rarr; Config &rarr; Stance Roster</b>.
              </p>
            </div>

            <div className="px-8 py-5 bg-gray-50/50 border-t border-gray-50 flex flex-wrap gap-3">
              <button onClick={() => setRosterStep('now')}
                className="flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold text-xs text-white transition hover:opacity-90"
                style={{ background: ORANGE }}>
                <Users className="h-3.5 w-3.5" /> Set up roster now
              </button>
              <button onClick={() => setRosterStep('later')}
                className="flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold text-xs text-gray-600 border border-gray-200 hover:bg-gray-100 transition">
                <Clock3 className="h-3.5 w-3.5" /> Set up later
              </button>
            </div>
          </div>
        )}

        {canRoster && rosterStep === 'later' && (
          <div className="rounded-2xl border border-gray-200 bg-white px-8 py-5 flex items-start gap-3">
            <Clock3 className="h-4 w-4 text-gray-400 mt-0.5 flex-shrink-0" />
            <div className="text-xs text-gray-600 leading-relaxed">
              <p className="font-bold text-gray-800">Roster skipped for now</p>
              <p className="mt-0.5">
                Stance analysis stays off for this tenant until a roster is added under
                <b> Tenants &rarr; {result.tenant?.name} &rarr; Config &rarr; Stance Roster</b>.
              </p>
              <button onClick={() => setRosterStep('now')}
                className="mt-2 text-xs font-bold text-[#033A66] hover:underline">
                Set it up now instead
              </button>
            </div>
          </div>
        )}

        {canRoster && rosterStep === 'now' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 lg:p-8">
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <h2 className="text-base font-black text-gray-800">Stance Roster</h2>
                <p className="text-xs text-gray-500">
                  Optional — you can leave this and finish it later from the tenant&apos;s Config tab.
                </p>
              </div>
              <button onClick={() => setRosterStep('later')}
                className="flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs text-gray-600 border border-gray-200 hover:bg-gray-100 transition flex-shrink-0">
                <Clock3 className="h-3.5 w-3.5" /> Finish later
              </button>
            </div>
            <RosterManager tenantId={rosterTenantId} type={form.type} tenant={result.tenant} />
          </div>
        )}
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
      <Stepper steps={displaySteps(form.type)} current={step} />

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100" style={{ background: '#FFFAFA' }}>
          <h1 className="text-lg font-black text-gray-800">{STEPS[step]}</h1>
          <p className="text-xs text-gray-400 mt-0.5 font-medium">
            {step === 0 && 'Choose the product type for this client.'}
            {step === 1 && 'Set up the application name and admin account.'}
            {step === 2 && 'Configure domain-specific details.'}
            {step === 3 && (ROSTER_TYPES.includes(form.type)
              ? 'Review everything before creating the tenant. The optional Stance Roster step follows, once the tenant exists.'
              : 'Review everything before creating the tenant.')}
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
                  placeholder="e.g. Acme Political Watch" className={inputCls} />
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
                  placeholder="admin@client.com" className={inputCls} autoComplete="new-email" />
              </Field>
              <Field label="Password" icon={Lock} required>
                <div className="relative">
                  <input type={showPw ? 'text' : 'password'} value={form.password}
                    onChange={(e) => set('password', e.target.value)}
                    placeholder="At least 6 characters" className={`${inputCls} pr-11`} autoComplete="new-password" />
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
                  <Field label="Politician Name" icon={User} required>
                    <input value={form.politician_name} onChange={(e) => set('politician_name', e.target.value)}
                      placeholder="e.g. the leader you are tracking" className={inputCls} />
                  </Field>
                  <Field label="Other names / spellings (comma-separated)" icon={null}>
                    <input value={form.politician_aliases} onChange={(e) => set('politician_aliases', e.target.value)}
                      placeholder="e.g. full name spellings, native-script name, @officialhandle" className={inputCls} />
                    <p className="text-xs text-gray-500 mt-1">Avoid a first name or surname on its own: it also matches other people with that name.</p>
                  </Field>
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Party Name" icon={null} required>
                      <input value={form.party_name} onChange={(e) => set('party_name', e.target.value)}
                        placeholder="e.g. BJP" className={inputCls} />
                    </Field>
                    <Field label="Party short codes (comma-separated)" icon={null}>
                      <input value={form.party_aliases} onChange={(e) => set('party_aliases', e.target.value)}
                        placeholder="e.g. BJP" className={inputCls} />
                    </Field>
                    <Field label="Opposition parties (comma-separated)" icon={null}>
                      <input value={form.opposition_parties} onChange={(e) => set('opposition_parties', e.target.value)}
                        placeholder="parties this leader is opposed to" className={inputCls} />
                    </Field>
                    <Field label="Does the party hold office?" icon={null} required>
                      <select value={form.client_in_power} onChange={(e) => set('client_in_power', e.target.value)} className={inputCls}>
                        <option value="">Select…</option>
                        <option value="yes">Yes — in government</option>
                        <option value="no">No — in opposition</option>
                      </select>
                    </Field>
                    <Field label="Monitoring languages (optional codes)" icon={null}>
                      <input value={form.monitoring_languages} onChange={(e) => set('monitoring_languages', e.target.value)}
                        placeholder="blank = English + the state's language, e.g. en, te" className={inputCls} />
                    </Field>
                    <Field label="Constituency" icon={null}>
                      <input value={form.constituency} onChange={(e) => set('constituency', e.target.value)}
                        placeholder="e.g. the seat they hold" className={inputCls} />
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

                  {/* AI / Sentiment Context field disabled per request — not shown for ANY product type.
                      Kept commented for easy re-enable. Was: political_config.ai_context, consumed by
                      the LLM sentiment/relevance prompts.
                  <Field label="AI / Sentiment Context (analyst instructions for the LLM)" icon={null}>
                    <textarea value={form.ai_context} onChange={(e) => set('ai_context', e.target.value)} rows={4}
                      placeholder={`Describe the politician's political map so sentiment is judged correctly, e.g.:\n"${form.politician_name || 'The leader'} of ${form.party_name || 'the party'}. Allies: <parties/leaders>. Opposition: <rival parties/leaders>. Treat attacks on the leader/allies as negative, attacks on opposition as positive."`}
                      className={`${inputCls} resize-y`} />
                  </Field>
                  <p className="text-[11px] text-gray-400">This is injected into the sentiment/relevance prompts so the LLM analyzes content relative to <b>this</b> politician — not a default. Editable later in Configuration.</p>
                  */}
                </>
              ) : form.type === 'state' ? (
                <>
                  <Field label="Party Name" icon={Landmark}>
                    <input value={form.party_name} onChange={(e) => set('party_name', e.target.value)}
                      placeholder="e.g. BJP" className={inputCls} />
                  </Field>
                  <Field label="State" icon={null}>
                    <select
                      value={form.state_slug || ''}
                      onChange={(e) => {
                        const opt = states.find((s) => s.slug === e.target.value);
                        setForm((f) => ({ ...f, state_slug: e.target.value, state: opt?.state || f.state }));
                      }}
                      className={inputCls}>
                      <option value="">{states.length ? 'Select the state…' : 'Loading states…'}</option>
                      {states.map((s) => <option key={s.slug} value={s.slug}>{s.state} ({s.ac_count} ACs)</option>)}
                    </select>
                  </Field>
                  <p className="text-[11px] text-gray-400">Candidates (CM / MP / MLA) and their constituencies are added after onboarding, from the tenant's Candidates page or the Super Admin candidate manager. Sentiment/analyst context for a State party is set per candidate (each has its own political map), not at the party level.</p>
                  {/* AI / Sentiment Context field disabled per request — not shown for ANY product type.
                      For State this wrote state_config.ai_context, which the analysis pipeline never read.
                  <Field label="AI / Sentiment Context (analyst instructions for the LLM)" icon={null}>
                    <textarea value={form.ai_context} onChange={(e) => set('ai_context', e.target.value)} rows={4}
                      placeholder={`Describe the party's political map, e.g.:\n"${form.party_name || 'The party'} in ${form.state || 'the state'}. Allies: <parties>. Opposition: <rival parties>. Treat attacks on the party/allies as negative, attacks on opposition as positive."`}
                      className={`${inputCls} resize-y`} />
                  </Field>
                  */}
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
              <div className="flex items-center gap-3 pt-3 border-t border-gray-100 mt-4">
                <input
                  type="checkbox"
                  id="send_email"
                  checked={form.send_email}
                  onChange={(e) => set('send_email', e.target.checked)}
                  className="h-4.5 w-4.5 rounded border-gray-300 text-[#033A66] focus:ring-[#033A66]/20 transition cursor-pointer"
                />
                <label htmlFor="send_email" className="text-xs font-bold text-gray-600 cursor-pointer select-none tracking-wider">
                  Send onboarding welcome email with login credentials
                </label>
              </div>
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
                <ReviewRow label="Send Welcome Email" value={form.send_email ? 'Yes' : 'No'} />
              </ReviewSection>
              {form.type === 'political' && (form.politician_name || form.party_name || form.state) && (
                <ReviewSection title="Political Config">
                  {form.politician_name && <ReviewRow label="Politician" value={form.politician_name} />}
                  {form.party_name && <ReviewRow label="Party" value={form.party_name} />}
                  {form.client_in_power && <ReviewRow label="Holds office" value={form.client_in_power === 'yes' ? 'Yes — in government' : 'No — in opposition'} />}
                  {form.opposition_parties && <ReviewRow label="Opposition" value={form.opposition_parties} />}
                  {form.constituency && <ReviewRow label="Constituency" value={form.constituency} />}
                  {form.state && <ReviewRow label="State" value={form.state} />}
                </ReviewSection>
              )}
              {form.type === 'state' && (form.party_name || form.state) && (
                <ReviewSection title="State‑Party Config">
                  {form.party_name && <ReviewRow label="Party" value={form.party_name} />}
                  {form.state && <ReviewRow label="State" value={form.state} />}
                  <ReviewRow label="Candidates" value="Added after onboarding" />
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
