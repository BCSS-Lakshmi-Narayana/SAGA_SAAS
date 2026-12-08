import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { X, AlertTriangle, CheckCircle2, Loader2, Wand2, CalendarDays } from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

// Faithful port of the tenant app's "New Event" form for the super admin —
// including Google Input Tools transliteration + suggestions for the Telugu and
// Hindi keyword fields. Posts the same payload shape the tenant Events page uses
// (name, location, start/end dates, keywords[{keyword,language}], platforms,
// polling_interval_minutes) to the tenant's event endpoint, which delegates to
// eventController.createEvent / updateEvent (tenant-scoped, status starts paused).
//
// Props:
//   open, onClose, onSuccess
//   apiBase     — `${API_URL}/api/tenants/${tenantId}/${type}` (no trailing slash)
//   authHeaders — axios headers with the super admin bearer token
//   event       — when set, the modal is in EDIT mode (prefills + PUTs)

const POLL_INTERVALS = [
  { value: 'default', label: 'Use global default' },
  { value: '3', label: 'Every 3 minutes' },
  { value: '5', label: 'Every 5 minutes' },
  { value: '10', label: 'Every 10 minutes' },
  { value: '15', label: 'Every 15 minutes' },
  { value: '30', label: 'Every 30 minutes' },
  { value: '60', label: 'Every 1 hour' },
  { value: '120', label: 'Every 2 hours' },
  { value: '300', label: 'Every 5 hours' }
];

// Google Input Tools transliteration codes per language.
const ITC = { te: 'te-t-i0-und', hi: 'hi-t-i0-und' };

const splitKeywords = (value) =>
  (value || '').split(/\n|,|;/g).map((s) => s.trim()).filter(Boolean);

const emptyForm = {
  name: '',
  location: '',
  start_date: '',
  end_date: '',
  keywords_te: '',
  keywords_hi: '',
  keywords_en: '',
  polling_interval_minutes: 'default',
  districts: []
};

/* ── Transliterating textarea (Telugu / Hindi) ──────────────────────────────
   Mirrors the tenant Add-Keyword behaviour: on space, the just-completed word
   is converted inline; while typing, up to 5 candidate suggestions are shown. */
const TranslitTextarea = ({ lang, value, onChange, placeholder, enabled, onToggle }) => {
  const [suggestions, setSuggestions] = useState([]);
  const seqRef = useRef(0);
  const ref = useRef(null);

  const active = enabled;

  const fetchTransliteration = async (word, num) => {
    const itc = ITC[lang];
    if (!itc || !word) return [];
    const url = `https://inputtools.google.com/request?text=${encodeURIComponent(word)}&itc=${itc}&num=${num}&cp=0&cs=1&ie=utf-8&oe=utf-8`;
    const res = await fetch(url);
    const data = await res.json();
    if (data[0] === 'SUCCESS' && data[1] && data[1][0] && data[1][0][1]) return data[1][0][1];
    return [];
  };

  const handleChange = async (e) => {
    const val = e.target.value;
    onChange(val);

    if (!active) { setSuggestions([]); return; }

    // Work on the current "token" — text after the last separator (space, comma, newline).
    const sepMatch = val.match(/[\s,;\n]([^\s,;\n]*)$/);
    const endsWithSep = /[\s,;\n]$/.test(val);

    if (endsWithSep) {
      // The token before the trailing separator just completed → convert it inline.
      const before = val.replace(/[\s,;\n]+$/, '');
      const tokMatch = before.match(/([^\s,;\n]+)$/);
      const wordToConvert = tokMatch ? tokMatch[1] : '';
      if (wordToConvert && !/[ऀ-෿]/.test(wordToConvert)) {
        const seq = ++seqRef.current;
        try {
          const cands = await fetchTransliteration(wordToConvert, 1);
          if (seq !== seqRef.current) return;
          if (cands.length) {
            const idx = before.lastIndexOf(wordToConvert);
            const newVal = before.substring(0, idx) + cands[0] + val.substring(before.length);
            onChange(newVal);
          }
        } catch { /* keep raw text on network error */ }
      }
      setSuggestions([]);
      return;
    }

    const lastWord = sepMatch ? sepMatch[1] : val;
    if (lastWord && lastWord.length > 0 && !/[ऀ-෿]/.test(lastWord)) {
      const seq = ++seqRef.current;
      try {
        const cands = await fetchTransliteration(lastWord, 5);
        if (seq !== seqRef.current) return;
        setSuggestions(cands);
      } catch { setSuggestions([]); }
    } else {
      setSuggestions([]);
    }
  };

  const applySuggestion = (s) => {
    const idx = value.search(/([^\s,;\n]*)$/);
    const newVal = value.substring(0, idx) + s + ' ';
    onChange(newVal);
    setSuggestions([]);
    setTimeout(() => ref.current?.focus(), 10);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">
          {lang === 'te' ? 'Telugu Keywords' : 'Hindi Keywords'}
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer select-none">
          <input type="checkbox" checked={enabled} onChange={(e) => { onToggle(e.target.checked); if (!e.target.checked) setSuggestions([]); }} className="accent-[#033A66]" />
          <Wand2 className="h-3 w-3" /> Auto-transliterate
        </label>
      </div>
      <div className="relative">
        <textarea
          ref={ref}
          value={value}
          onChange={handleChange}
          rows={2}
          placeholder={active ? 'Type in English — converts as you type. Separate with commas.' : placeholder}
          className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] resize-none"
        />
        {suggestions.length > 0 && (
          <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
            {suggestions.map((s, i) => (
              <button key={i} type="button" onClick={() => applySuggestion(s)}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 transition">{s}</button>
            ))}
          </div>
        )}
      </div>
      {active && <p className="text-[10px] text-gray-400">Press space to convert a word, or pick a suggestion.</p>}
    </div>
  );
};

const AddEventModal = ({ open, onClose, onSuccess, apiBase, authHeaders, event, tenantState = '', tenantDistricts = [], isPolice = false }) => {
  const [form, setForm] = useState(emptyForm);
  const [teTranslit, setTeTranslit] = useState(true);
  const [hiTranslit, setHiTranslit] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isEdit = !!event;

  useEffect(() => {
    if (!open) return;
    setError('');
    setTeTranslit(true);
    setHiTranslit(true);
    if (event) {
      const byLang = (lang) => (event.keywords || []).filter((k) => (k.language || 'all') === lang).map((k) => k.keyword).join(', ');
      // 'all'-language keywords are surfaced in the English field (matches tenant edit).
      const allLang = (event.keywords || []).filter((k) => (k.language || 'all') === 'all').map((k) => k.keyword);
      const en = (event.keywords || []).filter((k) => k.language === 'en').map((k) => k.keyword);
      setForm({
        name: event.name || '',
        location: event.location || '',
        start_date: event.start_date ? new Date(event.start_date).toISOString().split('T')[0] : '',
        end_date: event.end_date ? new Date(event.end_date).toISOString().split('T')[0] : '',
        keywords_te: byLang('te'),
        keywords_hi: byLang('hi'),
        keywords_en: [...en, ...allLang].join(', '),
        polling_interval_minutes: event.polling_interval_minutes ? String(event.polling_interval_minutes) : 'default',
        districts: event.districts || []
      });
    } else {
      setForm(emptyForm);
    }
  }, [open, event]);

  const set = (key, val) => setForm((f) => ({ ...f, [key]: val }));

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    if (!form.name.trim()) { setError('Event name is required.'); return; }
    if (form.start_date && form.end_date && new Date(form.end_date) < new Date(form.start_date)) {
      setError('End date must be after start date.');
      return;
    }
    if (isPolice && (form.districts || []).length === 0) {
      setError('Select at least one district.');
      return;
    }

    const keywords = [];
    splitKeywords(form.keywords_te).forEach((k) => keywords.push({ keyword: k, language: 'te' }));
    splitKeywords(form.keywords_hi).forEach((k) => keywords.push({ keyword: k, language: 'hi' }));
    splitKeywords(form.keywords_en).forEach((k) => keywords.push({ keyword: k, language: 'en' }));

    const payload = {
      name: form.name.trim(),
      location: form.location.trim(),
      keywords,
      platforms: ['youtube', 'x', 'facebook'],
      ...(form.start_date ? { start_date: form.start_date } : {}),
      ...(form.end_date ? { end_date: form.end_date } : {}),
      ...(form.polling_interval_minutes && form.polling_interval_minutes !== 'default'
        ? { polling_interval_minutes: Number(form.polling_interval_minutes) }
        : {}),
      ...(isPolice ? { state: tenantState, districts: form.districts } : {})
    };

    setLoading(true);
    try {
      const res = isEdit
        ? await axios.put(`${apiBase}/events/${event.id}`, payload, { headers: authHeaders })
        : await axios.post(`${apiBase}/events`, payload, { headers: authHeaders });
      onSuccess && onSuccess(res.data);
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to save event');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl w-full max-w-lg flex flex-col overflow-hidden shadow-2xl max-h-[92vh]">
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
              <CalendarDays className="h-5 w-5 text-[#033A66]" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-800">{isEdit ? 'Edit Event' : 'New Event'}</h2>
              <p className="text-xs text-gray-500 mt-0.5">Configure event-based monitoring with a date range and multilingual keywords.</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X className="w-5 h-5" /></button>
        </div>

        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4 overflow-y-auto">
          {error && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-600 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Event Name *</label>
            <input value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus
              placeholder="e.g. Public Rally — district name"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Location</label>
            <input value={form.location} onChange={(e) => set('location', e.target.value)}
              placeholder="e.g. Hyderabad"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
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

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Start Date</label>
              <input type="date" value={form.start_date} onChange={(e) => set('start_date', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">End Date</label>
              <input type="date" value={form.end_date} onChange={(e) => set('end_date', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]" />
            </div>
          </div>

          <TranslitTextarea lang="te" value={form.keywords_te} onChange={(v) => set('keywords_te', v)}
            placeholder="Telugu keywords, comma separated" enabled={teTranslit} onToggle={setTeTranslit} />

          <TranslitTextarea lang="hi" value={form.keywords_hi} onChange={(v) => set('keywords_hi', v)}
            placeholder="Hindi keywords, comma separated" enabled={hiTranslit} onToggle={setHiTranslit} />

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">English Keywords</label>
            <textarea value={form.keywords_en} onChange={(e) => set('keywords_en', e.target.value)} rows={2}
              placeholder="English keywords, comma separated"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] resize-none" />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Polling Interval</label>
            <select value={form.polling_interval_minutes} onChange={(e) => set('polling_interval_minutes', e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white">
              {POLL_INTERVALS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </div>

          {!isEdit && (
            <p className="text-[11px] text-gray-400">New events start <span className="font-semibold">paused</span> — resume monitoring from the events list.</p>
          )}

          <button type="submit" disabled={loading}
            className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><CheckCircle2 className="w-4 h-4" /> {isEdit ? 'Save Changes' : 'Create Event'}</>}
          </button>
        </form>
      </div>
    </div>
  );
};

export default AddEventModal;
