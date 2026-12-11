import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { BookMarked, Loader2, Save, Search, Landmark, Tag } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` });

/**
 * SegmentVocabularyCard — the operator-entered half of the constituency master.
 *
 * `name`, `district`, `aliases`, `villages` and `lok_sabha` all come from the
 * bundled state map and are read-only here; they are regenerated from the map
 * on every re-pick, so an edit would be silently reverted. Mandals and keywords
 * are not in the map, which is the whole reason this screen exists.
 *
 * Props: tenant, type ('political' | 'state'), showToast
 */

/** Comma- or newline-separated text to a trimmed list, and back. */
export const parseList = (text) => String(text || '')
  .split(/[\n,]+/)
  .map((v) => v.trim())
  .filter(Boolean);

/**
 * `aliases` are joined with ', ' and mandals with newlines ON PURPOSE: one
 * mandal per line keeps `Name: alias, alias` readable, and a single separator
 * for both would make an alias containing a comma impossible to tell from the
 * next mandal.
 */
export const formatMandals = (mandals) => (Array.isArray(mandals) ? mandals : [])
  // Name FIRST, and drop the row if it has none. Building the line before
  // checking turned a nameless stored row into the literal text
  // "undefined: alias" in the textarea — which `.filter(Boolean)` keeps,
  // because it is a non-empty string, and which the next Save then stored as
  // a mandal actually named "undefined".
  .map((m) => {
    const name = String(m?.name || '').trim();
    if (!name) return '';
    const aliases = (Array.isArray(m?.aliases) ? m.aliases : []).map((a) => String(a || '').trim()).filter(Boolean);
    return aliases.length ? `${name}: ${aliases.join(', ')}` : name;
  })
  .filter(Boolean)
  .join('\n');

export const parseMandals = (text) => String(text || '')
  .split(/\n+/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const idx = line.indexOf(':');
    if (idx === -1) return { name: line, aliases: [] };
    return { name: line.slice(0, idx).trim(), aliases: parseList(line.slice(idx + 1)) };
  })
  .filter((m) => m.name);

export default function SegmentVocabularyCard({ tenant, type, showToast }) {
  const [segments, setSegments] = useState(null);   // null = not loaded yet
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');         // segment name being edited
  const [mandalText, setMandalText] = useState('');
  const [keywordText, setKeywordText] = useState('');
  const [saving, setSaving] = useState(false);

  const supported = type === 'political' || type === 'state';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await axios.get(
        `${API_URL}/api/tenants/${tenant.id}/${type}/segment-vocabulary`,
        { headers: authHeaders() },
      );
      setSegments(Array.isArray(r.data?.segments) ? r.data.segments : []);
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to load segments', 'error');
      setSegments([]);
    } finally {
      setLoading(false);
    }
  }, [tenant?.id, type, showToast]);

  useEffect(() => { if (supported && tenant?.id) load(); }, [supported, tenant?.id, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = segments || [];
    if (!q) return list;
    return list.filter((s) => `${s.name} ${s.district} ${s.lok_sabha}`.toLowerCase().includes(q));
  }, [segments, query]);

  const activeSeg = useMemo(
    () => (segments || []).find((s) => s.name === active) || null,
    [segments, active],
  );

  const select = (seg) => {
    setActive(seg.name);
    setMandalText(formatMandals(seg.mandals));
    setKeywordText((seg.keywords || []).join(', '));
  };

  const save = async () => {
    if (!activeSeg) return;
    setSaving(true);
    try {
      const r = await axios.put(
        `${API_URL}/api/tenants/${tenant.id}/${type}/segment-vocabulary`,
        { constituency: activeSeg.name, mandals: parseMandals(mandalText), keywords: parseList(keywordText) },
        { headers: authHeaders() },
      );
      // Patch the one row in place rather than reloading: a reload would reset
      // the search and scroll position on a list that can run to 175 seats.
      setSegments((prev) => (prev || []).map((s) => (
        s.name === activeSeg.name
          ? { ...s, mandals: r.data?.mandals || [], keywords: r.data?.keywords || [] }
          : s
      )));
      showToast && showToast(`Saved vocabulary for ${activeSeg.name}`);
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to save', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!supported) return null;

  return (
    <div className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between flex-wrap gap-3 px-5 py-4 border-b border-gray-100">
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
            <BookMarked className="h-5 w-5 text-[#033A66]" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-gray-800">Constituency Vocabulary</h3>
            <p className="text-xs text-gray-500">
              Mandals and keywords the location classifier matches on. Seat names, districts,
              villages and the Lok Sabha come from the map and cannot be edited here.
            </p>
          </div>
        </div>
        {segments && (
          <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
            {segments.length} segment{segments.length === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {loading && (
        <div className="px-5 py-8 flex items-center gap-2 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading segments…
        </div>
      )}

      {!loading && segments && segments.length === 0 && (
        <div className="px-5 py-8 text-sm text-amber-600 font-semibold">
          This tenant has no assembly segments configured yet — assign a map first.
        </div>
      )}

      {!loading && segments && segments.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-0">
          {/* Seat list */}
          <div className="lg:col-span-2 border-r border-gray-100">
            <div className="p-3 border-b border-gray-100">
              <div className="relative">
                <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search seat, district or Lok Sabha…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-[#033A66]/20"
                />
              </div>
            </div>
            <div className="max-h-[420px] overflow-y-auto divide-y divide-gray-50">
              {filtered.map((s) => (
                <button
                  key={s.name}
                  onClick={() => select(s)}
                  className={`w-full text-left px-4 py-2.5 hover:bg-gray-50 transition ${active === s.name ? 'bg-[#033A66]/5' : ''}`}
                >
                  <div className="text-sm font-semibold text-gray-800">{s.name}</div>
                  <div className="text-xs text-gray-500 flex items-center gap-2 flex-wrap mt-0.5">
                    {/* Em dash, not 0: an unconfigured count is unknown, not none. */}
                    <span>{s.district || '—'}</span>
                    {s.lok_sabha && (
                      <span className="flex items-center gap-1 text-[#033A66]">
                        <Landmark className="h-3 w-3" /> {s.lok_sabha}
                      </span>
                    )}
                    <span className="text-gray-400">
                      {(s.mandals?.length || 0)} mandal · {(s.keywords?.length || 0)} keyword · {s.village_count} village
                    </span>
                  </div>
                </button>
              ))}
              {filtered.length === 0 && (
                <div className="px-4 py-6 text-sm text-gray-400">No seat matches “{query}”.</div>
              )}
            </div>
          </div>

          {/* Editor */}
          <div className="lg:col-span-3 p-5">
            {!activeSeg && (
              <p className="text-sm text-gray-500">Pick a seat on the left to edit its mandals and keywords.</p>
            )}
            {activeSeg && (
              <>
                <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                  <div>
                    <div className="text-base font-bold text-gray-800">{activeSeg.name}</div>
                    <div className="text-xs text-gray-500">
                      {activeSeg.district || '—'}
                      {activeSeg.lok_sabha ? ` · ${activeSeg.lok_sabha} (Lok Sabha)` : ' · Lok Sabha not configured'}
                      {` · ${activeSeg.village_count} villages from the map`}
                    </div>
                  </div>
                  <button
                    onClick={save}
                    disabled={saving}
                    className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>

                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">
                  Mandals / Taluks
                </label>
                <p className="text-xs text-gray-500 mb-2">
                  One per line. Add alternative spellings after a colon:
                  <span className="font-mono text-gray-600"> Renigunta: Renigunta Mandal, Renigunda</span>
                </p>
                <textarea
                  value={mandalText}
                  onChange={(e) => setMandalText(e.target.value)}
                  rows={7}
                  spellCheck={false}
                  className="w-full px-3 py-2 text-sm font-mono rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-[#033A66]/20"
                  placeholder={'Renigunta: Renigunda\nChandragiri'}
                />

                <label className="flex items-center gap-1.5 text-xs font-bold text-gray-500 uppercase tracking-wider mt-5 mb-1.5">
                  <Tag className="h-3.5 w-3.5" /> Keywords
                </label>
                <p className="text-xs text-gray-500 mb-2">
                  Comma-separated. Terms that imply this seat without being a place in it —
                  a temple, a plant, a landmark. Matched last and at lower confidence than any
                  real place name, so keep them specific. Minimum 3 characters.
                </p>
                <textarea
                  value={keywordText}
                  onChange={(e) => setKeywordText(e.target.value)}
                  rows={3}
                  spellCheck={false}
                  className="w-full px-3 py-2 text-sm font-mono rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-[#033A66]/20"
                  placeholder="TTD, Tirumala, Alipiri"
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export const helpers = { parseList, parseMandals, formatMandals };
