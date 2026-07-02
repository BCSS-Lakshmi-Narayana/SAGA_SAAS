/**
 * Map Reference routes  (mounted at /api/map-reference)
 * ─────────────────────────────────────────────────────
 * Public, read-only India geographic reference data used to build the map
 * picker (state -> PC/AC) and render ready-made maps. Contains NO tenant data,
 * so it is intentionally unauthenticated and shared across all tenants. The
 * super-admin orchestrator proxies these for the onboarding map picker.
 */
const express = require('express');
const router = express.Router();
const mapRef = require('../services/mapReferenceService');

// GET /api/map-reference/states  -> [{ state, slug, ac_count, pc_count, district_count, pre_delimitation }]
router.get('/states', (req, res) => {
  try {
    res.json({ states: mapRef.getStates() });
  } catch (e) {
    res.status(500).json({ message: 'Failed to load states', error: e.message });
  }
});

// GET /api/map-reference/states/:slug  -> dropdown index (PCs -> ACs, districts)
router.get('/states/:slug', (req, res) => {
  try {
    const index = mapRef.getStateIndex(req.params.slug);
    if (!index) return res.status(404).json({ message: 'State not found' });
    res.json(index);
  } catch (e) {
    res.status(500).json({ message: 'Failed to load state index', error: e.message });
  }
});

// GET /api/map-reference/states/:slug/geojson  -> AC polygon FeatureCollection
router.get('/states/:slug/geojson', (req, res) => {
  try {
    const fc = mapRef.getStateGeojson(req.params.slug);
    if (!fc) return res.status(404).json({ message: 'State map not found' });
    res.set('Cache-Control', 'public, max-age=86400');
    res.json(fc);
  } catch (e) {
    res.status(500).json({ message: 'Failed to load geojson', error: e.message });
  }
});

// GET /api/map-reference/states/:slug/villages  -> AC -> villages lookup
router.get('/states/:slug/villages', (req, res) => {
  try {
    const v = mapRef.getStateVillages(req.params.slug);
    if (!v) return res.status(404).json({ message: 'Villages not found' });
    res.set('Cache-Control', 'public, max-age=86400');
    res.json(v);
  } catch (e) {
    res.status(500).json({ message: 'Failed to load villages', error: e.message });
  }
});

// GET /api/map-reference/states/:slug/resolve?level=pc|ac&value=<name>
// Resolves a chosen constituency into the slice used to populate location_config.
router.get('/states/:slug/resolve', (req, res) => {
  try {
    const { level = 'pc', value } = req.query;
    if (!value) return res.status(400).json({ message: 'value query param required' });
    if (!['pc', 'ac'].includes(level)) return res.status(400).json({ message: "level must be 'pc' or 'ac'" });
    const out = mapRef.resolveConstituency(req.params.slug, level, value);
    if (!out) return res.status(404).json({ message: 'Constituency not found' });
    res.json(out);
  } catch (e) {
    res.status(500).json({ message: 'Failed to resolve constituency', error: e.message });
  }
});

module.exports = router;
