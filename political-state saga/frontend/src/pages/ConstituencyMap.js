import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { geoMercator, geoPath, geoCentroid, geoArea } from 'd3-geo';
import { useNavigate } from 'react-router-dom';
import api, { resolveMediaUrl } from '../lib/api';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Loader2, TrendingUp, TrendingDown, Minus, BarChart3, Tag, MapPin, ArrowRight, Landmark } from 'lucide-react';
import { cn } from '../lib/utils';
import { useTenant } from '../context/TenantContext';
import { useCandidate } from '../context/CandidateContext';
import {
  getTenantScope,
  isFeatureInScope,
  describeScope,
  aggregateScopeStats,
  groupScopeByDistrict,
  seatStatsOf,
} from '../lib/tenantScope';
// Neutral placeholder portrait used when a tenant has not uploaded a politician photo.
const LOCAL_FALLBACK = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="100%" height="100%" fill="#1f2937"/><text x="50%" y="50%" fill="#9ca3af" font-family="sans-serif" font-size="20" text-anchor="middle" dominant-baseline="middle">No Photo</text></svg>`
);

const TOPIC_STYLES = {
  'Political Criticism': 'bg-purple-50 text-purple-700 ring-purple-200',
  'Hate Speech': 'bg-red-50 text-red-700 ring-red-200',
  'Hate Speech Threat': 'bg-red-50 text-red-700 ring-red-200',
  'Public Complaint': 'bg-blue-50 text-blue-700 ring-blue-200',
  'Corruption Complaint': 'bg-orange-50 text-orange-700 ring-orange-200',
  'General Complaint': 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  'Traffic Complaint': 'bg-amber-50 text-amber-700 ring-amber-200',
  'Public Nuisance': 'bg-rose-50 text-rose-700 ring-rose-200',
  'Road & Infrastructure': 'bg-yellow-50 text-yellow-700 ring-yellow-200',
  'Law & Order': 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  'Normal': 'bg-gray-50 text-gray-600 ring-gray-200',
};

const canonicalizeTopic = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const normalized = raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

  if (normalized === 'normal' || normalized === 'govt praise' || normalized === 'government praise' || normalized === 'general praise' || normalized === 'general complaint') return 'General Complaint';
  if (normalized === 'public complaint') return 'Public Complaint';
  if (normalized === 'political criticism') return 'Political Criticism';
  if (normalized === 'corruption complaint') return 'Corruption Complaint';
  if (normalized === 'traffic complaint') return 'Traffic Complaint';
  if (normalized === 'public nuisance') return 'Public Nuisance';
  if (normalized === 'road and infrastructure' || normalized === 'road & infrastructure') return 'Road & Infrastructure';
  if (normalized === 'law and order' || normalized === 'law & order') return 'Law & Order';
  if (normalized === 'hate speech') return 'Hate Speech';

  return normalized
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

const getTopicStyle = (topic) => TOPIC_STYLES[canonicalizeTopic(topic)] || 'bg-teal-50 text-teal-700 ring-teal-200';

const SENTIMENT_TIERS = {
  high:    { fill: '#15803d', hover: '#166534', stroke: '#14532d' },
  medium:  { fill: '#22c55e', hover: '#16a34a', stroke: '#15803d' },
  low:     { fill: '#86efac', hover: '#4ade80', stroke: '#22c55e' },
  none:    { fill: '#e2e8f0', hover: '#cbd5e1', stroke: '#94a3b8' },
};

const getSentimentColors = (stats) => {
  if (!stats || stats.count === 0) return SENTIMENT_TIERS.none;
  const ratio = (stats.positive || 0) / stats.count;
  if (ratio >= 0.6) return SENTIMENT_TIERS.high;
  if (ratio >= 0.3) return SENTIMENT_TIERS.medium;
  return SENTIMENT_TIERS.low;
};

const formatTopicLabel = (value) => {
  const canonical = canonicalizeTopic(value);
  return canonical || 'Normal';
};

const mergeTopicEntries = (entries = []) => {
  const topicMap = {};
  entries.forEach((item) => {
    const [rawTopic, rawCount] = Array.isArray(item)
      ? item
      : [item?.name || item?.topic, item?.count || 0];
    const topic = canonicalizeTopic(rawTopic);
    const count = Number(rawCount) || 0;
    if (!topic || count <= 0) return;
    topicMap[topic] = (topicMap[topic] || 0) + count;
  });
  return Object.entries(topicMap).sort((a, b) => b[1] - a[1]);
};

/* ─── Sentiment Pie (pure SVG donut) ─── */
const SentimentPie = ({ positive = 0, negative = 0, neutral = 0, size = 180 }) => {
  const total = positive + negative + neutral;
  if (total === 0) {
    return (
      <div className="flex items-center justify-center" style={{ width: size, height: size }}>
        <div className="text-sm text-slate-400">No data</div>
      </div>
    );
  }

  const r = size / 2 - 8;
  const cx = size / 2;
  const cy = size / 2;
  const slices = [
    { value: negative, color: '#ef4444', label: 'Negative' },
    { value: neutral, color: '#94a3b8', label: 'Neutral' },
    { value: positive, color: '#22c55e', label: 'Positive' },
  ].filter(s => s.value > 0);

  let startAngle = -Math.PI / 2;
  const paths = slices.map((slice) => {
    const angle = (slice.value / total) * 2 * Math.PI;
    const endAngle = startAngle + angle;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const largeArc = angle > Math.PI ? 1 : 0;
    const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
    startAngle = endAngle;
    return { ...slice, d };
  });

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {paths.map((p, i) => (
        <path key={i} d={p.d} fill={p.color} stroke="white" strokeWidth={2} />
      ))}
      <circle cx={cx} cy={cy} r={r * 0.55} fill="white" />
      <text x={cx} y={cy - 6} textAnchor="middle" fill="#1e293b" fontSize="18" fontWeight="700">{total}</text>
      <text x={cx} y={cy + 12} textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="500">Total</text>
    </svg>
  );
};

const ConstituencyMap = ({ embedded = false }) => {
  const navigate = useNavigate();
  const { tenant, constituency, politicianName, partyName } = useTenant() || {};
  // State‑party product: when a candidate is selected, the map follows THAT candidate's
  // constituency; otherwise it falls back to the tenant's own location_config (legacy
  // single‑leader tenants) or the party's whole‑state view (state_config.state_slug).
  const { candidates, selectedCandidate } = useCandidate() || {};
  // A CM / state‑wide candidate carries no assembly_segments (their "area" is the whole
  // state), so fall back to the tenant's whole‑state location_config for them and for the
  // no‑selection overview. MLA/MP candidates use their own constituency segments.
  const candCfg = selectedCandidate?.constituency;
  const candIsStatewide = !candCfg || candCfg.constituency_level === 'state' || !(candCfg.assembly_segments?.length);
  const effectiveLocCfg = useMemo(
    () => ((candCfg && !candIsStatewide) ? candCfg : (tenant?.location_config || {})),
    [candCfg, candIsStatewide, tenant?.location_config]
  );

  // The geography this page is drawing: the selected candidate's seat for a
  // state-party tenant, otherwise the tenant's own PC / AC / district.
  const scope = useMemo(() => getTenantScope(tenant, effectiveLocCfg), [tenant, effectiveLocCfg]);

  // Main-dashboard "leader" for the photo card: the selected candidate, else the
  // party's CM from the directory, else the tenant's branding (single-leader tenants).
  const cmCandidate = useMemo(() => (candidates || []).find((c) => c.position === 'cm') || null, [candidates]);
  const leader = selectedCandidate || cmCandidate;
  const leaderName = leader?.name || politicianName || tenant?.state_config?.party_name || '';
  const leaderParty = leader?.party_name || partyName || tenant?.state_config?.party_name || '';
  const leaderConstituency = leader?.constituency?.selected_constituency
    || scope.label || constituency || tenant?.state_config?.state || '';
  const [geojson, setGeojson] = useState(null);
  const [loading, setLoading] = useState(true);
  const [hoveredDistrict, setHoveredDistrict] = useState(null);
  // Emphasis driven from the left-hand district breakdown. Kept separate from
  // `hoveredDistrict` so hovering a chip lights up the map WITHOUT floating the
  // map tooltip at a stale cursor position.
  const [highlightedSegment, setHighlightedSegment] = useState(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });
  const [sentimentData, setSentimentData] = useState(null);
  const [categoryData, setCategoryData] = useState(null);
  const [grievanceStats, setGrievanceStats] = useState(null);
  const [hoverTweets, setHoverTweets] = useState([]);
  const [hoverTweetsLoading, setHoverTweetsLoading] = useState(false);
  // Embedded map pan/zoom (saga-intelligence style) — lets the user zoom into a
  // selected candidate's constituency and drag to pan.
  const [mapZoom, setMapZoom] = useState(1);
  const [mapPan, setMapPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef({ active: false, pointerId: null, x: 0, y: 0 });
  const svgRef = useRef(null);
  const containerRef = useRef(null);
  const hoverHideTimerRef = useRef(null);

  // ── Dynamic constituency membership ───────────────────────────────
  // Every tenant shape works off the same rules: MP ('pc') = many assembly
  // segments across several districts, MLA ('ac') = one segment, and legacy
  // tenants with no segments fall back to district matching (the original
  // single-district setup). See lib/tenantScope.
  const isInConstituency = useCallback((f) => isFeatureInScope(scope, f), [scope]);

  const clearHoverHideTimer = useCallback(() => {
    if (hoverHideTimerRef.current) {
      clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  const scheduleHoverHide = useCallback(() => {
    clearHoverHideTimer();
    hoverHideTimerRef.current = setTimeout(() => {
      setHoveredDistrict(null);
    }, 220);
  }, [clearHoverHideTimer]);

  const handleDistrictClick = useCallback((acName) => {
    if (!acName) return;
    // acName is the AC (constituency) name — filter grievances by constituency.
    const clean = acName.replace(/\s*\((SC|ST)\)\s*$/i, '').trim();
    navigate(`/grievances?location_constituency=${encodeURIComponent(clean)}`);
  }, [navigate]);

  const handleTopicClick = useCallback((topic) => {
    if (!topic) return;
    navigate(`/grievances?grievance_type=${encodeURIComponent(topic)}`);
  }, [navigate]);

  useEffect(() => {
    // Load the tenant's assigned state AC map.
    // 1) Preferred: the bundled map library, by the tenant's location_config.state_slug
    //    (served at /api/map-reference/states/<slug>/geojson — authoritative AC polygons).
    // 2) Fallbacks: a configured geojson_url, then the legacy bundled Telangana files
    //    so the original single-district tenant keeps working unchanged.
    // Prefer the selected candidate's constituency geo; then legacy tenant location_config;
    // then the party's whole‑state map (state_config.state_slug) for the state overview.
    const tenantGeojson = effectiveLocCfg?.geojson_url;
    const stateSlug = effectiveLocCfg?.state_slug || tenant?.state_config?.state_slug;
    const tenantStateName = String(effectiveLocCfg?.state_name || tenant?.state_config?.state || '').toUpperCase().trim();

    const normaliseProps = (props = {}) => {
      const dist = props.DIST_NAME || props.district || props.dtname || props.NAME_2 || props.DISTRICT || '';
      const state = props.ST_NAME || props.st_nm || props.st_name || props.STATE || '';
      return {
        ...props,
        DIST_NAME: String(dist || '').toUpperCase().trim(),
        ST_NAME:   String(state || '').toUpperCase().trim(),
        AC_NAME:   props.AC_NAME || props.ac_name || '',
        PC_NAME:   props.PC_NAME || props.pc_name || ''
      };
    };

    // d3-geo uses spherical orientation: a polygon whose spherical area exceeds
    // half the globe is wound "inside-out" and will fill the whole map. Reverse
    // its rings so it renders as the intended (small) shape. Makes rendering
    // robust to any geojson source regardless of its winding order.
    const HALF_SPHERE = 2 * Math.PI;
    const rewindPolygon = (rings) => (geoArea({ type: 'Polygon', coordinates: rings }) > HALF_SPHERE
      ? rings.map((r) => r.slice().reverse()) : rings);
    const rewindFeature = (f) => {
      const g = f.geometry;
      if (!g) return f;
      if (g.type === 'Polygon') g.coordinates = rewindPolygon(g.coordinates);
      else if (g.type === 'MultiPolygon') g.coordinates = g.coordinates.map(rewindPolygon);
      return f;
    };

    const finalise = (data, { filterState }) => {
      const allNorm = data.features.map((f) => rewindFeature({ ...f, properties: normaliseProps(f.properties) }));
      // For the map-library state file every feature is already the one state, so
      // we keep all features. For mixed bundled files, filter to the tenant's state.
      let features = allNorm;
      if (filterState) {
        const stateFilter = tenantStateName || 'TELANGANA';
        const matched = allNorm.filter((f) => f.properties.ST_NAME === stateFilter);
        if (matched.length) features = matched;
      }
      const seen = new Set();
      features = features.filter((f) => {
        const k = `${f.properties?.AC_NAME || ''}|${f.properties?.PC_NAME || ''}|${f.properties?.DIST_NAME || ''}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      setGeojson({ ...data, features });
    };

    const tryLoad = async () => {
      // 1) Map library by state slug (authoritative)
      if (stateSlug) {
        try {
          const res = await api.get(`/map-reference/states/${stateSlug}/geojson`);
          if (res.data?.features?.length) { finalise(res.data, { filterState: false }); return; }
        } catch (_) { /* fall through */ }
      }
      // 2) Configured URL / 3) legacy bundled files
      const sources = [
        ...(tenantGeojson ? [tenantGeojson] : []),
        '/telangana_districts.geojson',
        '/telangana_ac.geojson',
      ];
      for (const url of sources) {
        try {
          const r = await fetch(url);
          if (!r.ok) continue;
          const txt = await r.text();
          if (!txt || !txt.trim()) continue;
          let data;
          try { data = JSON.parse(txt); } catch (_) { continue; }
          if (!data?.features?.length) continue;
          finalise(data, { filterState: true });
          return;
        } catch (_) { /* try next */ }
      }
    };
    tryLoad();
  }, [effectiveLocCfg?.state_slug, effectiveLocCfg?.geojson_url, effectiveLocCfg?.state_name, tenant?.state_config?.state_slug]);

  useEffect(() => {
    if (embedded) return;
    Promise.all([
      api.get('/grievances/sentiment-analytics').catch(() => ({ data: null })),
      api.get('/grievances/category-analytics').catch(() => ({ data: null })),
      api.get('/grievances/dashboard-stats').catch(() => ({ data: null })),
    ]).then(([sentRes, catRes, statsRes]) => {
      setSentimentData(sentRes.data);
      setCategoryData(catRes.data);
      setGrievanceStats(statsRes.data);
    });
  }, [embedded]);

  // Per-CONSTITUENCY (AC) grievance counts from the dynamic tagging — keyed by
  // normalized AC name (matches normAC(AC_NAME) and the backend's own key).
  // This is the single source the map colours from; `loading` tracks it.
  const [constituencyStats, setConstituencyStats] = useState(null);
  const [bySeat, setBySeat] = useState(null); // full seat names; see seatStatsOf
  useEffect(() => {
    setLoading(true);
    api.get('/grievances/constituency-stats', { params: { days: 365 } })
      .then((r) => { setConstituencyStats(r.data?.constituencies || {}); setBySeat(r.data?.by_seat || null); })
      .catch(() => setConstituencyStats({}))
      .finally(() => setLoading(false));
  }, []);

  const byConstituency = useMemo(() => {
    const m = {};
    if (constituencyStats) {
      for (const [k, v] of Object.entries(constituencyStats)) {
        m[k] = {
          count: v.count || 0,
          positive: v.positive || 0,
          negative: v.negative || 0,
          neutral: v.neutral || 0,
          categories: Array.isArray(v.categories) ? v.categories : []
        };
      }
    }
    return m;
  }, [constituencyStats]);

  // Stats for a given feature, by its AC (normalized) — the unit the map now uses.
  const statsForFeature = useCallback((f) => {
    if (!f) return null;
    return seatStatsOf(byConstituency, bySeat, f.properties?.AC_NAME) || null;
  }, [byConstituency, bySeat]);

  useEffect(() => () => {
    if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadHoverTweets = async () => {
      if (!embedded || !hoveredDistrict) {
        setHoverTweets([]);
        setHoverTweetsLoading(false);
        return;
      }
      const acQuery = hoveredDistrict.replace(/\s*\(SC\)\s*$/i, '').trim();
      setHoverTweetsLoading(true);
      try {
        const res = await api.get('/grievances', {
          params: {
            limit: 5,
            location_constituency: acQuery
          }
        });
        if (cancelled) return;
        const items = Array.isArray(res.data?.grievances) ? res.data.grievances : [];
        setHoverTweets(items);
      } catch (error) {
        if (!cancelled) setHoverTweets([]);
      } finally {
        if (!cancelled) setHoverTweetsLoading(false);
      }
    };

    loadHoverTweets();
    return () => { cancelled = true; };
  }, [embedded, hoveredDistrict]);

  const byAC = useMemo(() => {
    return {};
  }, []);

  // The tenant's constituency = the set of features in its assembly_segments
  // (AC mode) or, for legacy tenants, the district named like the constituency.
  const constituencyFC = useMemo(() => {
    if (!geojson) return null;
    const feats = geojson.features.filter(isInConstituency);
    return feats.length ? { ...geojson, features: feats } : null;
  }, [geojson, isInConstituency]);

  const focusFeatures = useMemo(() => {
    if (!geojson || !embedded) return null;
    return constituencyFC || { ...geojson, features: [] };
  }, [geojson, embedded, constituencyFC]);

  // ── Reference-style layout boxes ────────────────────────────────────
  // SVG is laid out as two sub-regions inside one viewBox:
  //   • STATE_BOX = full Telangana on the left
  //   • FOCUS_BOX = blown-up focus district on the right
  // Embedded view (dashboard card) gets a tighter overall canvas.
  const layout = useMemo(() => {
    if (embedded) {
      return {
        dims:      { w: 980, h: 440 },
        stateBox:  { x: 20,  y: 20,  w: 540, h: 400 },
        karimBox:  { x: 640, y: 130, w: 280, h: 200 },
        labelX:    640,
        labelY:    105
      };
    }
    return {
      dims:      { w: 1200, h: 640 },
      stateBox:  { x: 40,  y: 40,  w: 620, h: 560 },
      karimBox:  { x: 800, y: 230, w: 370, h: 280 },
      labelX:    800,
      labelY:    195
    };
  }, [embedded]);

  const dims = layout.dims;

  // State (Telangana) projection — always fits the whole-state outline
  // into the left box, regardless of embedded vs. full-page mode.
  const { projection, pathGenerator } = useMemo(() => {
    if (!geojson) return { projection: null, pathGenerator: null };
    const b = layout.stateBox;
    const proj = geoMercator().fitExtent([[b.x, b.y], [b.x + b.w, b.y + b.h]], geojson);
    return { projection: proj, pathGenerator: geoPath().projection(proj) };
  }, [geojson, layout]);

  // Constituency-specific blown-up projection on the right side of the canvas.
  // Fits ALL of the constituency's ACs (MP = several, MLA = one) into the box.
  const { karimProjection, karimPath } = useMemo(() => {
    if (!constituencyFC) return { karimProjection: null, karimPath: null };
    const b = layout.karimBox;
    const proj = geoMercator().fitExtent([[b.x + 10, b.y + 10], [b.x + b.w - 10, b.y + b.h - 10]], constituencyFC);
    return { karimProjection: proj, karimPath: geoPath().projection(proj) };
  }, [constituencyFC, layout]);

  // Centroid of the whole constituency (on the state map) for the leader line.
  const constituencyCentroid = useMemo(() => {
    if (!constituencyFC || !projection) return null;
    try { return projection(geoCentroid(constituencyFC)); } catch (_) { return null; }
  }, [constituencyFC, projection]);

  // ── Embedded pan/zoom + "fill" projection ───────────────────────────────────
  // The embedded map shows ONLY one seat, fitted to fill the frame, whenever
  // there IS a single seat to show: a selected (non-statewide) candidate on a
  // state-party tenant, or a single-politician tenant's own PC / AC / district.
  // Otherwise (statewide candidate / no selection) it draws the whole state.
  const embFocused = ((!!selectedCandidate && !candIsStatewide) || (tenant?.type === 'political' && scope.level !== 'state'))
    && !!constituencyFC;
  const embFC = embFocused ? constituencyFC : geojson;
  const embPath = useMemo(() => {
    if (!embFC) return null;
    const proj = geoMercator().fitExtent([[24, 24], [dims.w - 24, dims.h - 24]], embFC);
    return geoPath().projection(proj);
  }, [embFC, dims.w, dims.h]);
  const updateZoom = useCallback((delta) => {
    setMapZoom((c) => Math.min(2.8, Math.max(0.75, Number((c + delta).toFixed(2)))));
  }, []);
  const beginMapDrag = useCallback((e) => {
    dragRef.current = { active: true, pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, []);
  const moveMapDrag = useCallback((e) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = (e.clientX - d.x) * (dims.w / rect.width);
    const dy = (e.clientY - d.y) * (dims.h / rect.height);
    dragRef.current = { ...d, x: e.clientX, y: e.clientY };
    setMapPan((c) => ({ x: c.x + dx, y: c.y + dy }));
  }, [dims.w, dims.h]);
  const endMapDrag = useCallback((e) => {
    if (dragRef.current.pointerId === e.pointerId) dragRef.current = { active: false, pointerId: null, x: 0, y: 0 };
  }, []);
  // Reset the view whenever the selected candidate changes.
  useEffect(() => { setMapZoom(1); setMapPan({ x: 0, y: 0 }); }, [selectedCandidate?.id]);

  const districtCentroids = useMemo(() => {
    if (!geojson || !projection) return {};
    const groups = {};
    geojson.features.forEach(f => {
      const d = f.properties.DIST_NAME;
      if (!groups[d]) groups[d] = [];
      groups[d].push(f);
    });
    const out = {};
    Object.entries(groups).forEach(([name, feats]) => {
      let sx = 0, sy = 0;
      feats.forEach(f => { const c = geoCentroid(f); sx += c[0]; sy += c[1]; });
      const px = projection([sx / feats.length, sy / feats.length]);
      if (px) out[name] = px;
    });
    return out;
  }, [geojson, projection]);

  const acCentroids = useMemo(() => {
    if (!focusFeatures || !projection) return {};
    const out = {};
    focusFeatures.features.forEach(f => {
      const name = f.properties.AC_NAME;
      const c = geoCentroid(f);
      const px = projection(c);
      if (px) out[name] = px;
    });
    return out;
  }, [focusFeatures, projection]);

  // Hover lookups are keyed by the label the map paths carry (AC name, or the
  // district name for district-level maps) → the feature it came from, so the
  // tooltip can name the right unit and tell whether it's inside this seat.
  const featureByLabel = useMemo(() => {
    if (!geojson) return {};
    const m = {};
    geojson.features.forEach((f) => {
      const label = f.properties?.AC_NAME || f.properties?.DIST_NAME || '';
      if (label && !m[label]) m[label] = f;
    });
    return m;
  }, [geojson]);

  const hoveredFeature = hoveredDistrict ? featureByLabel[hoveredDistrict] : null;
  const hoveredInScope = hoveredFeature ? isInConstituency(hoveredFeature) : false;

  const handleMouseMove = (e, distName) => {
    clearHoverHideTimer();
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect) setTooltipPos({ x: e.clientX - rect.left + 16, y: e.clientY - rect.top - 10 });
    setHoveredDistrict(distName);
  };

  const getTooltipTop = useCallback((estimatedHeight) => {
    const containerHeight = containerRef.current?.offsetHeight || dims.h || 700;
    const gap = 10;
    const fromTop = tooltipPos.y;
    const showAbove = fromTop > (containerHeight * 0.58);
    const rawTop = showAbove ? (fromTop - estimatedHeight - gap) : (fromTop + gap);
    const maxTop = Math.max(6, containerHeight - estimatedHeight - 6);
    return Math.min(Math.max(rawTop, 6), maxTop);
  }, [tooltipPos.y, dims.h]);

  // Seat-wide totals: summed across THIS scope's assembly segments only (a PC
  // rolls up all of its ACs, an MLA seat just its own). Tenants with no segment
  // list fall back to every key in the payload, which is already tenant-scoped
  // server-side.
  const constituencyAggregate = useMemo(
    () => aggregateScopeStats(scope, byConstituency, bySeat),
    [scope, byConstituency, bySeat]
  );

  // District-wise rollup of the seat — the cut a Parliamentary constituency
  // needs, since its segments span several districts.
  const districtRollup = useMemo(
    () => groupScopeByDistrict(scope, byConstituency, bySeat),
    [scope, byConstituency, bySeat]
  );

  const totalSentiment = useMemo(() => ({
    positive: constituencyAggregate.positive,
    negative: constituencyAggregate.negative,
    neutral: constituencyAggregate.neutral
  }), [constituencyAggregate]);

  const totalGrievances = useMemo(() => constituencyAggregate.total, [constituencyAggregate]);

  const topCategories = useMemo(
    () => mergeTopicEntries(constituencyAggregate.categories).slice(0, 6),
    [constituencyAggregate]
  );

  if (!geojson) return <div className={cn('flex items-center justify-center', embedded ? 'h-full' : 'h-screen')}><Loader2 className="h-8 w-8 animate-spin text-green-600" /></div>;

  /* ── Embedded: the tenant's seat (or the whole state) as a dashboard card ── */
  if (embedded) {
    // Hover surfaces per-AC (constituency) stats from the dynamic tagging.
    const hovAcName = hoveredDistrict;
    const hovStats = hovAcName ? (seatStatsOf(byConstituency, bySeat, hovAcName) || { count: 0, positive: 0, negative: 0, neutral: 0, categories: [] }) : null;
    const hovTopCats = hovStats?.categories || [];
    const hovTotal = (hovStats?.negative || 0) + (hovStats?.positive || 0) + (hovStats?.neutral || 0);
    // Name the hovered unit truthfully: an AC polygon is an assembly segment
    // (with its parent district), a district-level map is a district.
    const hovProps = hoveredFeature?.properties || {};
    const hovUnitLabel = hovProps.AC_NAME
      ? `Assembly segment${hovProps.DIST_NAME ? ` · ${hovProps.DIST_NAME}` : ''}`
      : `District · ${scope.stateName || ''}`;

    return (
      <div className="relative w-full h-full" ref={containerRef}>
        {loading && <div className="absolute top-2 right-2 z-10"><Loader2 className="h-4 w-4 animate-spin text-green-500" /></div>}
        <div className="relative bg-white h-full overflow-hidden">
          {/* Zoom controls */}
          <div className="absolute top-2 left-2 z-10 flex overflow-hidden rounded-md border border-slate-200 bg-white/90 shadow-sm backdrop-blur-sm">
            <button type="button" onClick={() => updateZoom(-0.15)} disabled={mapZoom <= 0.75} aria-label="Zoom out"
              className="h-7 w-7 text-base font-semibold leading-none text-slate-700 hover:bg-slate-100 disabled:text-slate-300">-</button>
            <button type="button" onClick={() => updateZoom(0.15)} disabled={mapZoom >= 2.8} aria-label="Zoom in"
              className="h-7 w-7 border-l border-slate-200 text-base font-semibold leading-none text-slate-700 hover:bg-slate-100 disabled:text-slate-300">+</button>
          </div>
          {embFocused && (
            <div className="absolute bottom-2 left-2 z-10 rounded-md border border-slate-200 bg-white/90 px-2 py-1 text-[10px] font-semibold text-slate-600 shadow-sm backdrop-blur-sm">Drag map after zoom</div>
          )}
          {/* Sentiment legend */}
          <div className="absolute bottom-2 right-2 z-10 flex max-w-[240px] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-slate-200 bg-white/90 px-2 py-1.5 text-[9px] text-slate-600 shadow-sm backdrop-blur-sm">
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded border border-slate-300" style={{ background: SENTIMENT_TIERS.none.fill }} /> No Data</span>
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: SENTIMENT_TIERS.low.fill }} /> Low Positive</span>
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: SENTIMENT_TIERS.medium.fill }} /> Medium Positive</span>
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: SENTIMENT_TIERS.high.fill }} /> High Positive</span>
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-green-500" /> Positive</span>
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-500" /> Negative</span>
          </div>
          {/* Seat pin (only when one seat is focused) — names the unit it marks,
              so an MP seat doesn't read as if it were a single assembly seat. */}
          {embFocused && (
            <div className="pointer-events-none absolute left-1/2 top-1/2 z-10" style={{ transform: 'translate(-50%,-50%)' }}>
              <div className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white/95 px-2.5 py-1 text-[10px] font-semibold text-slate-700 shadow-md backdrop-blur-sm">
                <MapPin className="h-3 w-3 text-emerald-600" />
                <span>{scope.label || constituency || 'Constituency'}</span>
                <span className="text-[9px] font-medium text-slate-400">· {scope.levelShort}</span>
              </div>
            </div>
          )}
          <svg ref={svgRef} viewBox={`0 0 ${dims.w} ${dims.h}`}
            className={cn('w-full h-full touch-none select-none', mapZoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-default')}
            onPointerDown={beginMapDrag} onPointerMove={moveMapDrag} onPointerUp={endMapDrag} onPointerCancel={endMapDrag}
            onWheel={(e) => { if (!embFocused) return; e.preventDefault(); updateZoom(e.deltaY > 0 ? -0.12 : 0.12); }}>
            <g transform={`translate(${mapPan.x} ${mapPan.y}) translate(${dims.w / 2} ${dims.h / 2}) scale(${mapZoom}) translate(${-dims.w / 2} ${-dims.h / 2})`}>
              {(embFC?.features || geojson.features).map((f, i) => {
                const acName = f.properties.AC_NAME || f.properties.DIST_NAME || '';
                const isSel = isInConstituency(f);
                const isHov = hoveredDistrict === acName;
                // Every AC coloured by its real per-constituency sentiment (heatmap).
                const tier = getSentimentColors(statsForFeature(f));
                return (
                  <path
                    key={i}
                    d={embPath(f.geometry)}
                    fill={isHov ? tier.hover : tier.fill}
                    stroke={isSel && !embFocused ? '#dc2626' : tier.stroke}
                    strokeWidth={isSel && !embFocused ? 2 : (embFocused ? 1.1 : 0.6)}
                    strokeLinejoin="round"
                    className="cursor-pointer transition-all duration-150"
                    onMouseEnter={(e) => handleMouseMove(e, acName)}
                    onMouseMove={(e) => handleMouseMove(e, acName)}
                    onMouseLeave={scheduleHoverHide}
                    onClick={() => handleDistrictClick(acName)}
                  />
                );
              })}
            </g>
          </svg>
          {hovAcName && (
            <div
              className="absolute z-30"
              onMouseEnter={clearHoverHideTimer}
              onMouseLeave={scheduleHoverHide}
              style={{
              left: Math.min(tooltipPos.x + 12, (containerRef.current?.offsetWidth || 500) - 260),
              top: getTooltipTop(230), maxWidth: 280,
            }}>
              <div className="bg-white border border-gray-200 text-xs rounded-xl shadow-xl overflow-hidden">
                <div className="bg-green-600 text-white px-3 py-1.5 flex items-center justify-between">
                  <span className="font-bold text-[12px]">{hovAcName}</span>
                  <span className="text-[9px] bg-white/20 px-1.5 py-0.5 rounded">
                    {hovUnitLabel}
                  </span>
                </div>
                <div className="p-2.5">
                  {!hovStats || hovStats.negative === 0 ? (
                    <div className="text-gray-400 italic text-[11px]">No grievances detected</div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 text-[10px] mb-1.5">
                        <span className="inline-flex items-center gap-1 text-red-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-red-500" />{hovStats.negative} grievance{hovStats.negative !== 1 ? 's' : ''}
                        </span>
                        <span className="inline-flex items-center gap-1 text-green-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-green-500" />{hovStats.positive || 0}
                        </span>
                        <span className="inline-flex items-center gap-1 text-gray-500">
                          <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />{hovStats.neutral || 0}
                        </span>
                      </div>

                      {hovTotal > 0 && (
                        <div className="flex h-1.5 rounded-full overflow-hidden mb-2.5">
                          {hovStats.negative > 0 && <div className="bg-red-500" style={{ width: `${(hovStats.negative / hovTotal) * 100}%` }} />}
                          {hovStats.neutral > 0 && <div className="bg-gray-300" style={{ width: `${(hovStats.neutral / hovTotal) * 100}%` }} />}
                          {hovStats.positive > 0 && <div className="bg-green-500" style={{ width: `${(hovStats.positive / hovTotal) * 100}%` }} />}
                        </div>
                      )}

                      {hovTopCats.length > 0 ? (
                        <div>
                          <div className="text-[9px] font-semibold text-red-500 uppercase tracking-wide mb-1 flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-500" /> Grievance Topics
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {hovTopCats.slice(0, 5).map(([cat, cnt]) => (
                              <button
                                key={cat}
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleTopicClick(cat);
                                }}
                                className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ring-1 transition-colors hover:brightness-95 ${getTopicStyle(cat)}`}
                              >
                                <Tag className="h-2.5 w-2.5" />
                                {formatTopicLabel(cat)} <span className="font-bold">({cnt})</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="text-[10px] text-gray-500 italic mt-1">No grievance topics found</div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════════
  //  STANDALONE: Constituency Overview Dashboard
  // ═══════════════════════════════════════════════
  const hovStats = hoveredDistrict ? (seatStatsOf(byConstituency, bySeat, hoveredDistrict) || { count: 0, positive: 0, negative: 0, neutral: 0, categories: [] }) : null;
  const topCats = hovStats?.categories || [];
  const hovTotal = (hovStats?.negative || 0) + (hovStats?.positive || 0) + (hovStats?.neutral || 0);

  return (
    <div className="p-4 lg:p-6 min-h-screen bg-slate-50" ref={containerRef}>
      {/* Header — names the seat AND the level it is, so an MP seat, an MLA seat
          and a district tenant each read correctly. */}
      <div className="mb-5 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-bold text-gray-900">{leaderConstituency || 'Constituency'} Overview Dashboard</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600">
              <Landmark className="h-3 w-3" /> {scope.levelLabel}
            </span>
          </div>
          <p className="text-xs text-orange-700 font-semibold mt-1 tracking-wide uppercase">
            {leaderName} · {leaderParty}
            {describeScope(scope) ? <span className="text-slate-400 normal-case font-medium"> · {describeScope(scope)}</span> : null}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {loading && <Loader2 className="h-5 w-5 animate-spin text-gray-400" />}
          <Button onClick={() => navigate('/dashboard')} className="gap-2 bg-slate-800 hover:bg-slate-700 text-white">
            <BarChart3 className="h-4 w-4" />
            View More Details
          </Button>
        </div>
      </div>

      {/* Main 2-column: Left analytics | Right map */}
      <div className="flex gap-5 items-start">
        {/* LEFT PANEL */}
        <div className="w-[340px] flex-shrink-0 space-y-4">
          
          {/* Leader Photo */}
          <Card className="overflow-hidden border-0 shadow-lg">
            <div className="relative">
              <img
                src={(leader?.photo_url ? resolveMediaUrl(leader.photo_url) : resolveMediaUrl(tenant?.branding?.politician_photo_url)) || LOCAL_FALLBACK}
                alt={leaderName}
                referrerPolicy="no-referrer"
                className="w-full object-cover object-top"
                style={{ height: '320px' }}
                onError={(e) => {
                  if (e.currentTarget.dataset.fallbackUsed) return;
                  e.currentTarget.dataset.fallbackUsed = '1';
                  e.currentTarget.src = LOCAL_FALLBACK;
                }}
              />
              {/* saffron gradient overlay at bottom */}
              <div className="absolute inset-0 bg-gradient-to-t from-orange-900/90 via-orange-900/20 to-transparent" />
              <div className="absolute bottom-0 left-0 right-0 p-4">
                <h3 className="text-xl font-extrabold text-white leading-tight drop-shadow">{leaderName}</h3>
                <p className="text-amber-200 text-sm font-medium mt-0.5">{leaderParty}</p>
                <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                  <span className="inline-block px-2 py-0.5 rounded-full bg-white/20 backdrop-blur-sm text-white text-[11px] font-semibold border border-white/30">{leaderConstituency}</span>
                  <span className="inline-block px-2 py-0.5 rounded-full bg-black/30 backdrop-blur-sm text-white/90 text-[10px] font-semibold border border-white/20">{scope.levelShort}</span>
                </div>
              </div>
            </div>
            {/* Same destination a statewide-leaderboard row opens. */}
            <button
              type="button"
              onClick={() => leaderConstituency && navigate(`/mla/${encodeURIComponent(leaderConstituency)}`)}
              disabled={!leaderConstituency}
              className="w-full flex items-center justify-center gap-1.5 bg-gradient-to-br from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white transition-all hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              View Detail <ArrowRight className="h-4 w-4" />
            </button>
          </Card>

          {/* Sentiment Pie */}
          <Card className="p-4 border-0 shadow-md">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-700">Sentiment Analysis</h4>
              <span className="text-[10px] font-semibold text-orange-700 bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">{leaderConstituency || 'Constituency'}</span>
            </div>
            <div className="flex justify-center">
              <SentimentPie
                positive={totalSentiment.positive || 0}
                negative={totalSentiment.negative || 0}
                neutral={totalSentiment.neutral || 0}
                size={180}
              />
            </div>
            <div className="flex justify-center gap-4 mt-3">
              <div className="flex items-center gap-1.5 text-xs">
                <TrendingUp className="h-3.5 w-3.5 text-green-500" />
                <span className="text-green-700 font-semibold">{totalSentiment.positive || 0}</span>
                <span className="text-slate-400">Positive</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <TrendingDown className="h-3.5 w-3.5 text-red-500" />
                <span className="text-red-700 font-semibold">{totalSentiment.negative || 0}</span>
                <span className="text-slate-400">Negative</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <Minus className="h-3.5 w-3.5 text-slate-400" />
                <span className="text-slate-600 font-semibold">{totalSentiment.neutral || 0}</span>
                <span className="text-slate-400">Neutral</span>
              </div>
            </div>
          </Card>

          {/* Grievance Summary + Top Categories — side by side */}
          <div className="flex gap-3">
            {/* Quick Stats */}
            <Card className="p-3 border-0 shadow-md flex-1">
              <h4 className="text-xs font-semibold text-slate-700 mb-2">Grievance Summary</h4>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-blue-50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold text-blue-700">{totalGrievances}</div>
                  <div className="text-[9px] text-blue-500 font-medium">Total</div>
                </div>
                <div className="bg-green-50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold text-green-700">{totalSentiment.positive || 0}</div>
                  <div className="text-[9px] text-green-500 font-medium">Positive</div>
                </div>
                <div className="bg-amber-50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold text-amber-700">{totalSentiment.neutral || 0}</div>
                  <div className="text-[9px] text-amber-500 font-medium">Moderate</div>
                </div>
                <div className="bg-red-50 rounded-lg p-2 text-center">
                  <div className="text-lg font-bold text-red-700">{totalSentiment.negative || 0}</div>
                  <div className="text-[9px] text-red-500 font-medium">Negative</div>
                </div>
              </div>
            </Card>

            {/* Top Categories */}
            {topCategories.length > 0 && (
              <Card className="p-3 border-0 shadow-md flex-1">
                <h4 className="text-xs font-semibold text-slate-700 mb-2">Top Topics</h4>
                <div className="flex flex-wrap gap-1.5">
                  {topCategories.map(([cat, cnt]) => {
                    const style = getTopicStyle(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => handleTopicClick(cat)}
                        className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ring-1 transition-colors hover:brightness-95 ${style}`}
                      >
                        <Tag className="h-2.5 w-2.5" />
                        {formatTopicLabel(cat)} <span className="font-bold">({cnt})</span>
                      </button>
                    );
                  })}
                </div>
              </Card>
            )}
          </div>

          {/* District-wise breakdown — a Parliamentary constituency spans several
              districts, so its segments are grouped by the district they sit in.
              A single-segment seat has nothing to break down, so it's skipped. */}
          {scope.isMultiSegment && districtRollup.length > 0 && (
            <Card className="p-3 border-0 shadow-md">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-semibold text-slate-700">District-wise Breakdown</h4>
                <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                  {districtRollup.length} district{districtRollup.length !== 1 ? 's' : ''}
                </span>
              </div>
              <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
                {districtRollup.map((row) => (
                  <div key={row.district}>
                    <button
                      type="button"
                      onClick={() => navigate(`/grievances?location_district=${encodeURIComponent(row.district)}`)}
                      className="w-full flex items-center justify-between gap-2 text-left group"
                    >
                      <span className="text-[11px] font-semibold text-slate-700 truncate group-hover:text-orange-700">
                        {row.district}
                      </span>
                      <span className="text-[10px] font-bold tabular-nums text-slate-500 shrink-0">{row.total}</span>
                    </button>
                    {row.total > 0 && (
                      <div className="mt-1 flex h-1.5 rounded-full overflow-hidden bg-slate-100">
                        <div className="bg-green-500" style={{ width: `${(row.positive / row.total) * 100}%` }} />
                        <div className="bg-gray-300" style={{ width: `${(row.neutral / row.total) * 100}%` }} />
                        <div className="bg-red-500" style={{ width: `${(row.negative / row.total) * 100}%` }} />
                      </div>
                    )}
                    <div className="mt-1 flex flex-wrap gap-1">
                      {row.segments.map((seg) => (
                        <button
                          key={seg.key}
                          type="button"
                          onClick={() => handleDistrictClick(seg.name)}
                          onMouseEnter={() => setHighlightedSegment(seg.name)}
                          onMouseLeave={() => setHighlightedSegment(null)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-slate-200 bg-slate-50 text-slate-600 transition-colors hover:bg-orange-50 hover:text-orange-700 hover:ring-orange-200"
                        >
                          {seg.name}
                          <span className="font-bold tabular-nums">{seg.total}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

        </div>

        {/* RIGHT PANEL: Map */}
        <div className="flex-1 min-w-0">
          <div className="relative bg-white rounded-2xl border shadow-sm overflow-hidden h-full">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${dims.w} ${dims.h}`}
              className="w-full h-full"
              style={{ maxHeight: '82vh' }}
            >
              <defs>
                {/* Soft 3-D drop shadow for the whole Telangana shape — matches the reference image */}
                <filter id="telangana-shadow" x="-10%" y="-10%" width="125%" height="125%">
                  <feOffset dx="5" dy="7" in="SourceAlpha" result="off" />
                  <feGaussianBlur stdDeviation="3" in="off" result="blr" />
                  <feColorMatrix in="blr" type="matrix"
                    values="0 0 0 0 0   0 0 0 0 0   0 0 0 0 0   0 0 0 0.55 0" result="shd" />
                  <feMerge>
                    <feMergeNode in="shd" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* LEFT — Full state with the tenant's constituency highlighted */}
              <g filter="url(#telangana-shadow)">
                {geojson.features.map((f, i) => {
                  const acName = f.properties.AC_NAME || f.properties.DIST_NAME || '';
                  const isSel = isInConstituency(f);
                  const isHov = hoveredDistrict === acName || highlightedSegment === acName;
                  return (
                    <path
                      key={i}
                      d={pathGenerator(f.geometry)}
                      fill={isSel
                        ? (isHov ? '#b91c1c' : '#dc2626')
                        : (isHov ? '#fef3c7' : '#ffffff')}
                      stroke="#1f2937"
                      strokeWidth={isSel ? 1.6 : 0.9}
                      strokeLinejoin="round"
                      className="cursor-pointer transition-all duration-200"
                      onMouseEnter={(e) => handleMouseMove(e, acName)}
                      onMouseMove={(e) => handleMouseMove(e, acName)}
                      onMouseLeave={scheduleHoverHide}
                      onClick={() => handleDistrictClick(acName)}
                    />
                  );
                })}
              </g>

              {/* Leader line: constituency centroid (on the state map) → marker on the blown-up rect */}
              {(() => {
                const k = constituencyCentroid;
                if (!k || !karimPath) return null;
                const x1 = k[0], y1 = k[1];
                const x2 = layout.karimBox.x + 12;
                const y2 = layout.karimBox.y + layout.karimBox.h / 2;
                return (
                  <g pointerEvents="none">
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#dc2626" strokeWidth={2.5} strokeLinecap="round" />
                    <circle cx={x1} cy={y1} r={5} fill="#dc2626" stroke="#fff" strokeWidth={1.8} />
                    <circle cx={x2} cy={y2} r={7} fill="#dc2626" stroke="#fff" strokeWidth={2} />
                  </g>
                );
              })()}

              {/* RIGHT — Blown-up seat. A Parliamentary constituency is drawn as
                  its separate assembly segments (each hoverable/clickable), an
                  assembly seat as its single shape. */}
              {constituencyFC && karimPath && (
                <g>
                  <g pointerEvents="none">
                    {constituencyFC.features.map((f, i) => (
                      <path key={`blow-${i}`} d={karimPath(f.geometry)} transform="translate(3,5)" fill="#1a1a1a" opacity={0.85} />
                    ))}
                  </g>
                  {constituencyFC.features.map((f, i) => {
                    const acName = f.properties.AC_NAME || f.properties.DIST_NAME || '';
                    const isHov = hoveredDistrict === acName || highlightedSegment === acName;
                    return (
                      <path
                        key={`blow-f-${i}`}
                        d={karimPath(f.geometry)}
                        fill={isHov ? '#7f1d1d' : '#dc2626'}
                        stroke={isHov ? '#fff' : '#1f2937'}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        className="cursor-pointer transition-all duration-150"
                        onMouseEnter={(e) => handleMouseMove(e, acName)}
                        onMouseMove={(e) => handleMouseMove(e, acName)}
                        onMouseLeave={scheduleHoverHide}
                        onClick={() => handleDistrictClick(acName)}
                      />
                    );
                  })}
                  {/* Segment names — only worth drawing when the seat has several
                      and the blow-up is big enough to read them. */}
                  {scope.isMultiSegment && constituencyFC.features.length <= 12 && (
                    <g pointerEvents="none">
                      {constituencyFC.features.map((f, i) => {
                        const c = karimPath.centroid(f);
                        if (!c || Number.isNaN(c[0])) return null;
                        return (
                          <text
                            key={`blow-t-${i}`}
                            x={c[0]} y={c[1]}
                            textAnchor="middle" dominantBaseline="middle"
                            style={{ fontSize: '9px', fontWeight: 700, fill: '#fff', paintOrder: 'stroke', stroke: '#7f1d1d', strokeWidth: 2 }}
                          >
                            {f.properties.AC_NAME || ''}
                          </text>
                        );
                      })}
                    </g>
                  )}
                </g>
              )}

              {/* Label for the blown-up region — placed above the blown-up rect */}
              <text x={layout.labelX} y={layout.labelY}
                style={{ fontSize: '32px', fontWeight: 900, fill: '#0f172a', letterSpacing: '0.04em' }}>
                {(leaderConstituency || 'CONSTITUENCY').toUpperCase()}
              </text>
              {/* Level + segment count under the blown-up seat's name */}
              <text x={layout.labelX} y={layout.labelY + 20}
                style={{ fontSize: '12px', fontWeight: 700, fill: '#64748b', letterSpacing: '0.08em' }}>
                {`${scope.levelLabel.toUpperCase()}${scope.acKeys.size > 1 ? ` · ${scope.acKeys.size} SEGMENTS` : ''}`}
              </text>

              {/* Optional grievance badge on top of the blown-up focus district */}
              {(totalGrievances || 0) > 0 && (
                <g pointerEvents="none">
                  <rect
                    x={layout.karimBox.x + layout.karimBox.w / 2 - 26}
                    y={layout.karimBox.y + layout.karimBox.h - 30}
                    width={52} height={22} rx={6}
                    fill="#0f172a" opacity={0.85}
                  />
                  <text
                    x={layout.karimBox.x + layout.karimBox.w / 2}
                    y={layout.karimBox.y + layout.karimBox.h - 14}
                    textAnchor="middle"
                    style={{ fontSize: '12px', fontWeight: 800, fill: '#fff' }}
                  >
                    {totalGrievances}
                  </text>
                </g>
              )}
            </svg>

            {/* Summary strip */}
            <div className="absolute top-3 left-3 bg-white/90 backdrop-blur-sm border border-orange-200 rounded-lg px-3 py-2 text-[11px] text-gray-600 shadow-sm">
              <span className="font-bold text-orange-700">{leaderConstituency || 'Constituency'}</span>
              {describeScope(scope) && <span className="text-[10px] text-slate-400"> · {describeScope(scope)}</span>}
              <div className="flex items-center gap-1 mt-0.5">
                <span className="inline-block w-2 h-2 rounded-sm bg-orange-500" />
                <span className="text-[10px] text-slate-500">
                  Hover over any {scope.hasSegments ? 'assembly segment' : 'district'} to see mention details
                </span>
              </div>
            </div>

            {/* Hover tooltip */}
            {hoveredDistrict && (
              <div
                className="absolute bg-white border border-gray-200 shadow-xl rounded-xl z-50 overflow-hidden"
                onMouseEnter={clearHoverHideTimer}
                onMouseLeave={scheduleHoverHide}
                style={{
                  left: Math.min(tooltipPos.x, (containerRef.current?.offsetWidth || 800) - 370),
                  top: getTooltipTop(260),
                  minWidth: 280, maxWidth: 360
                }}
              >
                {/* Header — highlighted when the hovered unit belongs to this seat */}
                <div className={cn(
                  'px-3.5 py-2 flex items-center justify-between',
                  hoveredInScope ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-800'
                )}>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm">{hoveredDistrict}</span>
                    {hovTotal > 0 && (
                      <span className={cn('text-[10px] font-medium', hoveredInScope ? 'text-white/80' : 'text-gray-500')}>
                        {hovTotal} grievance{hovTotal !== 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                  {hoveredInScope ? (
                    <Badge className="bg-white/20 text-white text-[10px] border-0">
                      {leaderName}'s {scope.levelShort}
                    </Badge>
                  ) : hoveredFeature?.properties?.DIST_NAME ? (
                    <Badge className="bg-slate-200 text-slate-600 text-[10px] border-0">
                      {hoveredFeature.properties.DIST_NAME}
                    </Badge>
                  ) : null}
                </div>

                <div className="p-3">
                  {!hovStats || hovStats.negative === 0 ? (
                    <div className="text-xs text-gray-400 italic py-1">No grievances detected in this area</div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 text-[10px] mb-1.5">
                        <span className="inline-flex items-center gap-1 text-red-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-red-500" />{hovStats.negative} grievance{hovStats.negative !== 1 ? 's' : ''}
                        </span>
                        <span className="inline-flex items-center gap-1 text-green-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-green-500" />{hovStats.positive || 0}
                        </span>
                        <span className="inline-flex items-center gap-1 text-gray-500">
                          <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />{hovStats.neutral || 0}
                        </span>
                      </div>

                      {hovTotal > 0 && (
                        <div className="flex h-1.5 rounded-full overflow-hidden mb-2.5">
                          {hovStats.negative > 0 && <div className="bg-red-500" style={{ width: `${(hovStats.negative / hovTotal) * 100}%` }} />}
                          {hovStats.neutral > 0 && <div className="bg-gray-300" style={{ width: `${(hovStats.neutral / hovTotal) * 100}%` }} />}
                          {hovStats.positive > 0 && <div className="bg-green-500" style={{ width: `${(hovStats.positive / hovTotal) * 100}%` }} />}
                        </div>
                      )}

                      {topCats.length > 0 ? (
                        <div>
                          <div className="text-[9px] font-semibold text-red-500 uppercase tracking-wide mb-1 flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-500" /> Grievance Topics
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {topCats.slice(0, 5).map(([cat, cnt]) => (
                              <button
                                key={cat}
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleTopicClick(cat);
                                }}
                                className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ring-1 transition-colors hover:brightness-95 ${getTopicStyle(cat)}`}
                              >
                                <Tag className="h-2.5 w-2.5" />
                                {formatTopicLabel(cat)} <span className="font-bold">({cnt})</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="text-[10px] text-gray-500 italic mt-1">No grievance topics found</div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          
          {/* Bottom legend */}
          <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-gray-500 justify-center">
            <span className="flex items-center gap-1.5"><span className="w-4 h-4 rounded border border-gray-300" style={{ background: '#f8fafc' }} /> Other Districts</span>
            <span className="flex items-center gap-1.5"><span className="w-4 h-4 rounded" style={{ background: SENTIMENT_TIERS.low.fill }} /> Low Positive</span>
            <span className="flex items-center gap-1.5"><span className="w-4 h-4 rounded" style={{ background: SENTIMENT_TIERS.medium.fill }} /> Medium Positive</span>
            <span className="flex items-center gap-1.5"><span className="w-4 h-4 rounded" style={{ background: SENTIMENT_TIERS.high.fill }} /> High Positive</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-green-500" /> Positive</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-red-500" /> Negative</span>
          </div>
          
        </div>
      </div>
    </div>
  );
};

export default ConstituencyMap;
