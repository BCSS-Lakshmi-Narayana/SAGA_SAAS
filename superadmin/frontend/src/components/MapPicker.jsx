import React, { useEffect, useRef, useState, useCallback } from 'react';
import axios from 'axios';
import { MapPin, Loader2, Landmark, User2, Layers } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// ── Load Leaflet (CSS + JS) from CDN once, no npm dependency ──
let _leafletPromise = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_leafletPromise) return _leafletPromise;
  _leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    js.onload = () => resolve(window.L);
    js.onerror = reject;
    document.body.appendChild(js);
  });
  return _leafletPromise;
}

const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` });
// Seat match on the full name: "Prathipadu" and "Prathipadu (SC)" are different
// seats, and the value is always an AC_NAME from this map.
const acKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * MapPicker
 * ─────────
 * Ready-made constituency map picker for tenant onboarding / config.
 *   1. Pick a state            → that state's AC map loads, ready.
 *   2. Pick MP (PC) or MLA (AC)→ that constituency highlights on the state map.
 *   3. onSelect(selection)     → fires with the resolved slice for location_config.
 *
 * Props:
 *   value     : { state_slug, level, constituency } (controlled initial selection)
 *   onSelect  : (selection) => void   selection = resolve() payload + {state_slug, level, constituency}
 */
export default function MapPicker({ value, onSelect, lockState = false, lockLevel = false, height, product = 'political' }) {
  const mapEl = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);

  const [states, setStates] = useState([]);
  const [stateSlug, setStateSlug] = useState(value?.state_slug || '');
  const [index, setIndex] = useState(null);       // { pcs:[...], districts:[...] }
  const [level, setLevel] = useState(value?.level || 'pc');   // 'pc' = MP, 'ac' = MLA
  const [constituency, setConstituency] = useState(value?.constituency || '');
  const [loading, setLoading] = useState(false);
  const [hovered, setHovered] = useState(null);

  // When the parent controls state/seat-type (e.g. the candidate form: state is the
  // tenant's fixed state and the seat type comes from the candidate's position),
  // keep our internal selection in sync with `value`.
  useEffect(() => {
    if (lockLevel && value?.level && value.level !== level) { setLevel(value.level); setConstituency(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockLevel, value?.level]);
  useEffect(() => {
    if (lockState && (value?.state_slug || '') !== stateSlug) setStateSlug(value?.state_slug || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockState, value?.state_slug]);

  // init leaflet map
  useEffect(() => {
    let cancelled = false;
    loadLeaflet().then((L) => {
      if (cancelled || mapRef.current || !mapEl.current) return;
      const map = L.map(mapEl.current, { zoomControl: true, attributionControl: false }).setView([22.5, 80], 4);
      L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', { subdomains: 'abcd', maxZoom: 19 }).addTo(map);
      mapRef.current = map;
    });
    return () => { cancelled = true; };
  }, []);

  // load states list
  useEffect(() => {
    axios.get(`${API_URL}/api/map-reference/states`, { headers: authHeaders(), params: { product } })
      .then((r) => setStates(r.data.states || []))
      .catch(() => setStates([]));
  }, [product]);

  const selectedConstituencyKey = useCallback(() => {
    if (!constituency) return null;
    return level === 'pc' ? String(constituency).toLowerCase() : acKey(constituency);
  }, [constituency, level]);

  // style a feature based on current selection
  const styleFor = useCallback((feat) => {
    const p = feat.properties || {};
    const sel = selectedConstituencyKey();
    let inSel = false;
    if (sel) {
      inSel = level === 'pc'
        ? String(p.PC_NAME || '').toLowerCase() === sel
        : acKey(p.AC_NAME) === sel;
    }
    return {
      fillColor: inSel ? '#033A66' : '#94a3b8',
      fillOpacity: inSel ? 0.65 : (sel ? 0.12 : 0.4),
      color: inSel ? '#022a4b' : '#cbd5e1',
      weight: inSel ? 1.4 : 0.7,
    };
  }, [selectedConstituencyKey, level]);

  // Always-current style fn for use inside Leaflet event handlers (avoids the
  // stale closure that L.geoJSON.resetStyle would otherwise reapply on mouseout).
  const styleForRef = useRef(styleFor);
  useEffect(() => { styleForRef.current = styleFor; }, [styleFor]);

  // (re)draw the state geojson when state changes
  const loadStateMap = useCallback(async (slug) => {
    const L = await loadLeaflet();
    const map = mapRef.current;
    if (!map || !slug) return;
    setLoading(true);
    try {
      const [{ data: fc }, { data: idx }] = await Promise.all([
        axios.get(`${API_URL}/api/map-reference/states/${slug}/geojson`, { headers: authHeaders(), params: { product } }),
        axios.get(`${API_URL}/api/map-reference/states/${slug}`, { headers: authHeaders(), params: { product } }),
      ]);
      setIndex(idx);
      if (layerRef.current) { layerRef.current.remove(); layerRef.current = null; }
      const layer = L.geoJSON(fc, {
        style: styleFor,
        onEachFeature: (feat, lyr) => {
          // Hover = emphasis only; on leave, reapply the CURRENT style (keeps the
          // selected constituency highlighted instead of resetting to the base style).
          lyr.on('mouseover', () => { lyr.setStyle({ weight: 2.5, color: '#033A66' }); lyr.bringToFront(); setHovered(feat.properties); });
          lyr.on('mouseout', () => { lyr.setStyle(styleForRef.current(feat)); setHovered(null); });
        },
      }).addTo(map);
      layerRef.current = layer;
      map.invalidateSize();
      map.fitBounds(layer.getBounds(), { padding: [20, 20] });
    } catch (e) {
      console.error('loadStateMap failed', e);
    } finally {
      setLoading(false);
    }
  }, [styleFor]);

  // when state changes: load map. Reset the constituency only on a USER-driven
  // state change — on the first mount we keep any pre-selected constituency
  // (edit mode) so the existing map stays highlighted.
  //
  // NOTE: this used to track "first run" with a plain boolean ref, but that
  // breaks under React.StrictMode — dev deliberately mounts effects twice
  // (mount → cleanup → mount) with the SAME stateSlug, so the boolean flag was
  // already `true` on the 2nd invocation and wiped the seeded constituency
  // before the user ever touched anything (edit-mode's pre-selected PC/AC never
  // showed as selected and the map never highlighted it). Comparing against the
  // *previous* stateSlug value survives that double-invoke since it's unchanged
  // both times.
  const prevStateSlugRef = useRef(undefined);
  useEffect(() => {
    if (!stateSlug) {
      // Locked selector cleared (e.g. the driving state has no map data) — drop
      // any previously loaded map so it doesn't keep showing a stale state.
      if (layerRef.current) { layerRef.current.remove(); layerRef.current = null; }
      setIndex(null);
      setConstituency('');
      return;
    }
    const isUserDrivenChange = prevStateSlugRef.current !== undefined && prevStateSlugRef.current !== stateSlug;
    if (isUserDrivenChange) setConstituency('');
    prevStateSlugRef.current = stateSlug;
    setIndex(null);
    loadStateMap(stateSlug);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateSlug]);

  // restyle + zoom to selection whenever it changes
  useEffect(() => {
    const layer = layerRef.current;
    const map = mapRef.current;
    if (!layer) return;
    layer.setStyle(styleFor);
    const sel = selectedConstituencyKey();
    if (sel && map && window.L) {
      const sub = [];
      layer.eachLayer((lyr) => {
        const p = lyr.feature.properties || {};
        const match = level === 'pc'
          ? String(p.PC_NAME || '').toLowerCase() === sel
          : acKey(p.AC_NAME) === sel;
        if (match) sub.push(lyr);
      });
      if (sub.length) {
        const group = window.L.featureGroup(sub);
        map.fitBounds(group.getBounds(), { padding: [40, 40] });
      }
    }
  }, [constituency, level, index, styleFor, selectedConstituencyKey]);

  // emit resolved selection
  const emitSelection = useCallback(async (slug, lvl, val) => {
    if (!slug || !val) return;
    try {
      const r = await axios.get(`${API_URL}/api/map-reference/states/${slug}/resolve`, {
        headers: authHeaders(), params: { level: lvl, value: val, product },
      });
      onSelect && onSelect({ state_slug: slug, level: lvl, constituency: val, ...r.data });
    } catch (e) {
      console.error('resolve failed', e);
    }
  }, [onSelect]);

  const onConstituencyChange = (val) => {
    setConstituency(val);
    emitSelection(stateSlug, level, val);
  };
  const onLevelChange = (lvl) => {
    setLevel(lvl);
    setConstituency('');
  };

  const acOptions = index
    ? (level === 'pc'
        ? index.pcs.map((pc) => ({ value: pc.pc_name, label: `${pc.pc_name} (${pc.ac_count} ACs)` }))
        : index.pcs.flatMap((pc) => pc.acs).sort((a, b) => a.ac_name.localeCompare(b.ac_name))
            .map((ac) => ({ value: ac.ac_name, label: `${ac.ac_name} — ${ac.district || ''}` })))
    : [];

  return (
    <div className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <div className="flex items-center gap-2.5 px-5 py-4 border-b border-gray-100">
        <div className="h-9 w-9 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
          <MapPin className="h-4.5 w-4.5 text-[#033A66]" />
        </div>
        <div>
          <h3 className="text-base font-bold text-gray-800">Constituency Map</h3>
          <p className="text-xs text-gray-500">Pick the state, then the politician's seat — the ready-made map highlights it.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr]">
        {/* Controls */}
        <div className="p-5 space-y-4 border-r border-gray-100">
          <div>
            <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1"><Layers className="h-3 w-3" /> State <span className="text-red-400">*</span></label>
            <select value={stateSlug} disabled={lockState}
              onChange={(e) => !lockState && setStateSlug(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] disabled:bg-gray-50 disabled:text-gray-500 disabled:cursor-not-allowed">
              <option value="">— select state —</option>
              {states.map((s) => <option key={s.slug} value={s.slug}>{s.state} ({s.ac_count} ACs){s.pre_delimitation ? ' ⚠' : ''}</option>)}
            </select>
            {lockState && <p className="mt-1 text-[10px] text-gray-400">Set from the State field above.</p>}
          </div>

          {!lockLevel && (
          <div>
            <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Seat type</label>
            <div className="mt-1 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => onLevelChange('pc')}
                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition ${level === 'pc' ? 'bg-[#033A66] text-white border-[#033A66]' : 'text-gray-600 border-gray-200 hover:bg-gray-50'}`}>
                <Landmark className="h-3.5 w-3.5" /> MP (Lok Sabha)
              </button>
              <button type="button" onClick={() => onLevelChange('ac')}
                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition ${level === 'ac' ? 'bg-[#033A66] text-white border-[#033A66]' : 'text-gray-600 border-gray-200 hover:bg-gray-50'}`}>
                <User2 className="h-3.5 w-3.5" /> MLA (Assembly)
              </button>
            </div>
          </div>
          )}

          <div>
            <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
              {level === 'pc' ? 'Parliamentary constituency' : 'Assembly constituency'}
            </label>
            <select value={constituency} onChange={(e) => onConstituencyChange(e.target.value)} disabled={!index}
              className="mt-1 w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] disabled:bg-gray-50 disabled:text-gray-400">
              <option value="">{index ? '— select —' : 'select a state first'}</option>
              {acOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>

          {constituency && (
            <div className="rounded-xl bg-[#033A66]/5 border border-[#033A66]/15 p-3 text-xs">
              <p className="font-bold text-[#033A66] mb-1">{constituency}</p>
              {level === 'pc' && index && (() => {
                const pc = index.pcs.find((p) => p.pc_name === constituency);
                return pc ? <p className="text-gray-600">{pc.ac_count} assembly segments will be tagged & mapped.</p> : null;
              })()}
              {level === 'ac' && <p className="text-gray-600">Single assembly constituency.</p>}
            </div>
          )}

          {hovered && (
            <div className="text-[11px] text-gray-500 border-t border-gray-100 pt-3">
              <span className="font-semibold text-gray-700">{hovered.AC_NAME}</span> · {hovered.DIST_NAME} · PC: {hovered.PC_NAME}
            </div>
          )}
        </div>

        {/* Map */}
        <div className="relative">
          <div ref={mapEl} className={height ? 'w-full bg-gray-50' : 'h-[600px] lg:h-[720px] w-full bg-gray-50'} style={height ? { height } : undefined} />
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/60">
              <Loader2 className="h-6 w-6 animate-spin text-[#033A66]" />
            </div>
          )}
          {!stateSlug && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-gray-400 pointer-events-none">
              <MapPin className="h-8 w-8 mb-2" />
              <p className="text-sm">Select a state to load its map</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
