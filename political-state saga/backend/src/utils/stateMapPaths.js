/**
 * stateMapPaths — a state's districts as SVG paths, from the bundled assembly map the tenant uses
 * (data/maps/states/<slug>.geojson). The PDF is drawn without JavaScript, so the map must arrive
 * as static SVG. Seats of one district are filled alike and carry no outline of their own.
 *
 * The seat maps carry the districts of 2008. Where a state has made new ones since, the seat's
 * present district comes from data/maps/ac-districts/<slug>.json; other states keep the map's own.
 */
const fs = require('fs');
const path = require('path');
const { getStateGeojson } = require('../services/mapReferenceService');

const presentDistricts = new Map();
const presentOf = (slug) => {
  if (!presentDistricts.has(slug)) {
    let t = {}; const file = path.join(__dirname, '../data/maps/ac-districts', `${String(slug).replace(/[^a-z-]/g, '')}.json`);
    if (fs.existsSync(file)) { try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.warn(`[maps] ${slug}: district list not read: ${e.message}`); } }
    presentDistricts.set(slug, t);
  }
  return presentDistricts.get(slug);
};
/** The present district of a seat on the map. */
const districtOf = (slug, properties) => presentOf(slug).districts?.[properties?.AC_NO] || titleCase(String(properties?.DIST_NAME || '').replace(/[\s*]+$/, ''));
/** Districts called after a person or a river, which a text names only as "Krishna district". */
const personNamed = (slug) => presentOf(slug).person_names || [];

const ringsOf = (g) => (g?.type === 'Polygon' ? g.coordinates : g?.type === 'MultiPolygon' ? g.coordinates.flat() : []);
const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s.(-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

const memo = new Map();
/** { width, height, districts: [{ key, name, paths: [d], cx, cy }] }, or null when the state has no map. */
const stateDistrictPaths = (slug, width = 300) => {
  const id = `${slug}:${width}`; if (memo.has(id)) return memo.get(id);
  const fc = slug ? getStateGeojson(slug) : null;
  const features = (fc?.features || []).filter((f) => f.properties?.DIST_NAME && f.properties.AC_NAME && ringsOf(f.geometry).length);
  if (!features.length) { memo.set(id, null); return null; }
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
  for (const f of features) for (const r of ringsOf(f.geometry)) for (const [lon, lat] of r) { if (lon < x0) x0 = lon; if (lon > x1) x1 = lon; if (lat < y0) y0 = lat; if (lat > y1) y1 = lat; }
  const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180);
  // A tall state is limited by its height, so the map always fits its card.
  const s = Math.min(width / ((x1 - x0) * k), (width * 1.35) / (y1 - y0));
  const districts = new Map();
  for (const f of features) {
    const own = districtOf(slug, f.properties); const key = keyOf(own); if (!districts.has(key)) districts.set(key, { key, name: own, paths: [], a: 0, x: 0, y: 0 });
    const D = districts.get(key); let d = '';
    for (const r of ringsOf(f.geometry)) {
      const pts = [];
      for (const [lon, lat] of r) { const p = [(lon - x0) * k * s, (y1 - lat) * s]; const last = pts[pts.length - 1]; if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.7) pts.push(p); }
      if (pts.length < 3) continue;
      d += `M${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L')}Z`;
      let a = 0; let cx = 0; let cy = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) { const c = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]; a += c; cx += (pts[j][0] + pts[i][0]) * c; cy += (pts[j][1] + pts[i][1]) * c; }
      if (a) { const w = Math.abs(a / 2); D.a += w; D.x += w * (cx / (3 * a)); D.y += w * (cy / (3 * a)); }
    }
    if (d) D.paths.push(d);
  }
  const out = { width: Math.round((x1 - x0) * k * s), height: Math.round((y1 - y0) * s), districts: [...districts.values()].filter((d) => d.paths.length).map(({ a, x, y, ...d }) => ({ ...d, cx: a ? x / a : 0, cy: a ? y / a : 0 })) };
  memo.set(id, out);
  return out;
};

module.exports = { stateDistrictPaths, districtOf, personNamed, keyOf, titleCase };
