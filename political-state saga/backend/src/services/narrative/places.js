/**
 * places — which districts a post NAMES.
 *
 * Only names of districts and assembly seats on the state's own map count, written in the post
 * itself (its English reading). The stored `detected_location` is not used here: when a post names
 * no place the pipeline assigns one in turn (source 'round_robin') so the dashboard map is filled,
 * and a report may not show a district that no post named.
 */
const { getStateGeojson } = require('../mapReferenceService');
const { keyOf, districtOf, personNamed } = require('../../utils/stateMapPaths');
const { escapeRx } = require('./client');

const plainName = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').replace(/\b(?:SC|ST|BC)\b/g, ' ').replace(/\s+/g, ' ').trim();
const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');

/** Official new names against the names on the bundled maps (public record, the same for every client). */
const RENAMED = { bengaluru: 'bangalore', mysuru: 'mysore', belagavi: 'belgaum', kalaburagi: 'gulbarga', shivamogga: 'shimoga', tumakuru: 'tumkur', ballari: 'bellary', vijayapura: 'bijapur', chikkamagaluru: 'chikmagalur', hubballi: 'hubli', mangaluru: 'mangalore', prayagraj: 'allahabad', ayodhya: 'faizabad', gurugram: 'gurgaon', kadapa: 'cuddapah', visakhapatnam: 'vishakhapatnam', rangareddy: 'rangareddi', puducherry: 'pondicherry', thiruvananthapuram: 'trivandrum', kozhikode: 'calicut', rajamahendravaram: 'rajahmundry', thoothukudi: 'tuticorin', tiruchirappalli: 'trichy', chhatrapatisambhajinagar: 'aurangabad', dharashiv: 'osmanabad' };
const title = (s) => s[0].toUpperCase() + s.slice(1);

const TOWN = /\s+(?:rural|urban|city|town|north|south|east|west|central|cantonment|cantt)\.?$/i;
const tables = new Map();
/** place name → district key; a name that belongs to two districts is left out. */
const tableOf = (slug) => {
  if (tables.has(slug)) return tables.get(slug);
  const places = new Map(); const districts = new Map();
  const add = (name, key) => { const k = flat(name); if (k.length < 4) return; const e = places.get(k); if (!e) places.set(k, { name, key }); else if (e.key !== key) e.key = null; };
  const rows = (slug && getStateGeojson(slug)?.features) || [];
  for (const f of rows) { const d = districtOf(slug, f.properties); if (d) districts.set(keyOf(d), d); }
  for (const f of rows) {
    const d = districtOf(slug, f.properties); const seat = plainName(f.properties?.AC_NAME); if (!d || !seat) continue;
    add(seat, keyOf(d));
    // "Kakinada Rural" and "Kakinada City" are both called Kakinada.
    const town = seat.replace(TOWN, ''); if (town !== seat) add(town, keyOf(d));
  }
  // A district's own name beats a seat elsewhere that shares it.
  for (const [key, d] of districts) { places.set(flat(d), { name: d, key }); const town = d.replace(TOWN, ''); if (town !== d) places.set(flat(town), { name: town, key }); }
  const needWord = new Set(personNamed(slug).map(flat));
  for (const [now, then] of Object.entries(RENAMED)) { const p = places.get(then); const q = places.get(now); if (p?.key && !q) places.set(now, { name: title(now), key: p.key }); else if (q?.key && !p) places.set(then, { name: title(then), key: q.key }); }
  const known = [...places.values()].filter((p) => p.key);
  const rx = known.length ? new RegExp(`(?<![\\p{L}\\p{M}])(?:${known.map((p) => escapeRx(p.name).replace(/\\?[\s.-]+/g, '[\\s.-]*')).sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{M}])`, 'giu') : null;
  const t = { places, rx, needWord }; tables.set(slug, t); return t;
};

/** (text) → [district keys] for one client. A place inside a leader's name ("Nandigama Suresh") is a person. */
const placeFinder = (client) => {
  const { places, rx, needWord } = tableOf(client.stateSlug); if (!rx) return () => [];
  const people = client.leaderNames.filter((n) => /^[\x20-\x7E]{4,}$/.test(n));
  const names = people.length ? new RegExp(`(?<![A-Za-z])(?:${[...people].sort((a, b) => b.length - a.length).map(escapeRx).join('|')})(?![A-Za-z])`, 'gi') : null;
  return (text) => {
    const t = names ? String(text || '').replace(names, ' · ') : String(text || ''); const out = new Set();
    for (const m of t.matchAll(rx)) { if (!/^\p{Lu}/u.test(m[0]) || (needWord.has(flat(m[0])) && !/^\s*(?:district|dist\b|zilla)/i.test(t.slice(m.index + m[0].length)))) continue; const p = places.get(flat(m[0])); if (p?.key) out.add(p.key); }
    return [...out];
  };
};

module.exports = { placeFinder, plainName };
