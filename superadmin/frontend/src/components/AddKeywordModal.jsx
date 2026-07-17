import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { X, AlertTriangle, CheckCircle2, Loader2, Wand2 } from 'lucide-react';
import { DistrictMultiSelect } from './StatePickers';

// Faithful port of the tenant app's "Add Keyword" dialog for the super admin —
// including Google Input Tools transliteration + suggestions for Telugu/Hindi.
// Posts { category, language, keyword } to the tenant's keyword endpoint, which
// delegates to keywordController.createKeyword (tenant-scoped).
//
// Props:
//   open, onClose, onSuccess
//   apiBase     — `${API_URL}/api/tenants/${tenantId}/${type}` (no trailing slash)
//   authHeaders — axios headers with the super admin bearer token

const CATEGORIES = [
  { value: 'violence', label: 'Violence' },
  { value: 'threat', label: 'Threat' },
  { value: 'hate', label: 'Hate' },
  { value: 'other', label: 'Others' }
];

const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'te', label: 'Telugu' },
  { value: 'all', label: 'All' }
];

// Google Input Tools transliteration codes per language.
const ITC = { te: 'te-t-i0-und', hi: 'hi-t-i0-und' };

const AddKeywordModal = ({ open, onClose, onSuccess, apiBase, authHeaders, tenantState = '', tenantDistricts = [], isPolice = false }) => {
  const [form, setForm] = useState({ category: 'violence', language: 'en', keyword: '', districts: [] });
  const [transliterationEnabled, setTransliterationEnabled] = useState(true);
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const seqRef = useRef(0); // guards against out-of-order transliteration responses

  useEffect(() => {
    if (open) {
      setForm({ category: 'violence', language: 'en', keyword: '', districts: [] });
      setTransliterationEnabled(true);
      setSuggestions([]);
      setError('');
    }
  }, [open]);

  const transliterationActive = transliterationEnabled && form.language !== 'en' && form.language !== 'all';

  // Query Google Input Tools. Returns array of candidate strings (or []).
  const fetchTransliteration = async (word, num) => {
    const itc = ITC[form.language];
    if (!itc || !word) return [];
    const url = `https://inputtools.google.com/request?text=${encodeURIComponent(word)}&itc=${itc}&num=${num}&cp=0&cs=1&ie=utf-8&oe=utf-8`;
    const res = await fetch(url);
    const data = await res.json();
    if (data[0] === 'SUCCESS' && data[1] && data[1][0] && data[1][0][1]) return data[1][0][1];
    return [];
  };

  const handleKeywordChange = async (e) => {
    const val = e.target.value;
    setForm((prev) => ({ ...prev, keyword: val }));

    if (!transliterationActive) { setSuggestions([]); return; }

    const words = val.split(' ');
    const lastWord = words[words.length - 1];
    const endsWithSpace = val.endsWith(' ');

    // On space: auto-convert the just-completed (second-to-last) word inline.
    if (endsWithSpace && words.length > 1) {
      const wordToConvert = words[words.length - 2];
      if (wordToConvert) {
        const seq = ++seqRef.current;
        try {
          const cands = await fetchTransliteration(wordToConvert, 1);
          if (seq !== seqRef.current) return; // a newer keystroke superseded this
          if (cands.length) {
            const newVal = val.substring(0, val.lastIndexOf(wordToConvert)) + cands[0] + ' ';
            setForm((prev) => ({ ...prev, keyword: newVal }));
          }
        } catch { /* ignore network errors — keep raw text */ }
      }
      setSuggestions([]);
      return;
    }

    // While typing a word: show up to 5 candidate suggestions.
    if (lastWord && lastWord.length > 0) {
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

  const handleSuggestionClick = (suggestion) => {
    const words = form.keyword.split(' ');
    words.pop();
    words.push(suggestion);
    const newVal = words.join(' ') + ' ';
    setForm((prev) => ({ ...prev, keyword: newVal }));
    setSuggestions([]);
    setTimeout(() => inputRef.current?.focus(), 10);
  };

  const handleLanguageChange = (language) => {
    // Switching language invalidates any in-flight/visible suggestions.
    seqRef.current++;
    setSuggestions([]);
    setForm((prev) => ({ ...prev, language }));
  };

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    const keyword = form.keyword.trim();
    if (!keyword) { setError('Keyword text is required.'); return; }
    if (isPolice && (form.districts || []).length === 0) { setError('Select at least one district.'); return; }

    setLoading(true);
    try {
      const payload = { ...form, keyword, ...(isPolice ? { state: tenantState, districts: form.districts } : {}) };
      const res = await axios.post(`${apiBase}/keywords`, payload, { headers: authHeaders });
      onSuccess && onSuccess(res.data);
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to add keyword');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl w-full max-w-md flex flex-col overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-800">Add Keyword</h2>
            <p className="text-xs text-gray-500 mt-0.5">Enter a specific keyword or phrase to monitor for potential violations.</p>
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
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Category</label>
              <select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white">
                {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Language</label>
              <select value={form.language} onChange={(e) => handleLanguageChange(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white">
                {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Keyword</label>
              {form.language !== 'en' && form.language !== 'all' && (
                <label className="flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer select-none">
                  <input type="checkbox" checked={transliterationEnabled}
                    onChange={(e) => { setTransliterationEnabled(e.target.checked); if (!e.target.checked) setSuggestions([]); }}
                    className="accent-[#033A66]" />
                  <Wand2 className="h-3 w-3" /> Auto-transliterate
                </label>
              )}
            </div>
            <div className="relative">
              <input
                ref={inputRef}
                name="keywordInput"
                value={form.keyword}
                onChange={handleKeywordChange}
                placeholder={transliterationActive ? 'Type in English — converts as you type…' : 'Enter keyword'}
                autoFocus
                autoComplete="off"
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]"
              />
              {suggestions.length > 0 && (
                <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                  {suggestions.map((s, i) => (
                    <button key={i} type="button" onClick={() => handleSuggestionClick(s)}
                      className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 transition">
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {transliterationActive && (
              <p className="text-[10px] text-gray-400">Press space to convert a word, or pick a suggestion.</p>
            )}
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
                <DistrictMultiSelect options={tenantDistricts} value={form.districts} onChange={(v) => setForm((f) => ({ ...f, districts: v }))} />
              </div>
            </div>
          )}

          <button type="submit" disabled={loading}
            className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex items-center justify-center gap-2">
            {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> Adding…</> : <><CheckCircle2 className="w-4 h-4" /> Add Keyword</>}
          </button>
        </form>
      </div>
    </div>
  );
};

export default AddKeywordModal;
