const Candidate = require('../models/Candidate');
const Tenant = require('../models/Tenant');
const { withTenant } = require('../utils/tenantFilter');
const { createAuditLog } = require('../services/auditService');
const mapRef = require('../services/mapReferenceService');

// Resolve a chosen constituency (via the national map layer) into the Candidate
// `constituency` sub‑doc shape (assembly_segments WITH villages). CM/state‑wide needs
// no resolution. Returns null on an unknown constituency.
const buildConstituency = (stateSlug, level, value) => {
  if (!stateSlug) return null;
  if (level === 'state') {
    const idx = mapRef.getStateIndex(stateSlug);
    return {
      state_slug: stateSlug,
      state_name: idx?.state || '',
      constituency_level: 'state',
      selected_constituency: idx?.state || 'Statewide',
      districts: idx ? [...new Set((idx.pcs || []).flatMap((p) => (p.acs || []).map((a) => a.district)).filter(Boolean))] : [],
      assembly_segments: []
    };
  }
  const resolved = mapRef.resolveConstituency(stateSlug, level, value);
  if (!resolved) return null;
  const segments = resolved.assembly_segments.map((seg, i) => ({
    name: seg.name,
    district: seg.district,
    aliases: seg.aliases || [seg.name],
    villages: resolved.villages_by_ac?.[resolved.ac_keys?.[i]] || []
  }));
  return {
    state_slug: resolved.state_slug,
    state_name: resolved.state,
    constituency_level: level,
    selected_constituency: resolved.label,
    geojson_url: '',
    districts: resolved.districts || [],
    assembly_segments: segments
  };
};

// Default the state_slug from the tenant's state_config when the caller omits it.
const tenantStateSlug = async (tenantId, provided) => {
  if (provided) return provided;
  const t = await Tenant.findOne({ id: tenantId }).select('state_config').lean();
  return t?.state_config?.state_slug || '';
};

const candidateController = {
  // GET /api/candidates?position=&is_active=
  list: async (req, res) => {
    try {
      const q = { ...withTenant(req) };
      if (req.query.position) q.position = req.query.position;
      if (req.query.is_active !== undefined) q.is_active = req.query.is_active === 'true';
      const candidates = await Candidate.find(q).sort({ created_at: -1 }).lean();
      res.status(200).json(candidates);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/candidates/:id
  get: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id }));
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      res.status(200).json(candidate);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/candidates
  // Body: { name, position, party_name, aliases[], photo_url, monitoring{},
  //         constituency: { level, value, state_slug? } }
  create: async (req, res) => {
    try {
      const { name, position, party_name, aliases, photo_url, monitoring, constituency, result } = req.body;
      if (!name) return res.status(400).json({ message: 'name is required' });

      let constituencyDoc = undefined;
      if (constituency && constituency.level) {
        const slug = await tenantStateSlug(req.tenantId, constituency.state_slug);
        constituencyDoc = buildConstituency(slug, constituency.level, constituency.value);
        if (!constituencyDoc) return res.status(400).json({ message: 'Could not resolve the selected constituency' });
      }

      const candidate = await Candidate.create({
        ...withTenant(req),
        name,
        position: ['cm', 'mp', 'mla', 'mlc', 'minister', 'other'].includes(position) ? position : 'mla',
        party_name: party_name || '',
        result: ['won', 'lost', 'contesting'].includes(result) ? result : 'won',
        aliases: Array.isArray(aliases) ? aliases : [],
        photo_url: photo_url || '',
        monitoring: monitoring || {},
        constituency: constituencyDoc,
        created_by: req.user?.email || req.user?.id || 'system'
      });
      await createAuditLog(req.user, 'create', 'candidate', candidate.id, { name: candidate.name }, req.tenantId);
      res.status(201).json(candidate);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/candidates/:id
  update: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id }));
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });

      ['name', 'party_name', 'photo_url'].forEach((f) => { if (req.body[f] !== undefined) candidate[f] = req.body[f]; });
      if (req.body.position && ['cm', 'mp', 'mla', 'mlc', 'minister', 'other'].includes(req.body.position)) candidate.position = req.body.position;
      if (req.body.result && ['won', 'lost', 'contesting'].includes(req.body.result)) candidate.result = req.body.result;
      if (Array.isArray(req.body.aliases)) candidate.aliases = req.body.aliases;
      if (req.body.monitoring) candidate.monitoring = { ...candidate.monitoring, ...req.body.monitoring };
      if (req.body.is_active !== undefined) candidate.is_active = !!req.body.is_active;

      await candidate.save();
      await createAuditLog(req.user, 'update', 'candidate', candidate.id, null, req.tenantId);
      res.status(200).json(candidate);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/candidates/:id/constituency  { level, value, state_slug? }
  setConstituency: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id }));
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      const { level, value, state_slug } = req.body;
      if (!['state', 'pc', 'ac'].includes(level)) return res.status(400).json({ message: "level must be 'state', 'pc' or 'ac'" });
      const slug = await tenantStateSlug(req.tenantId, state_slug);
      const constituencyDoc = buildConstituency(slug, level, value);
      if (!constituencyDoc) return res.status(400).json({ message: 'Could not resolve the selected constituency' });
      candidate.constituency = constituencyDoc;
      await candidate.save();
      await createAuditLog(req.user, 'update', 'candidate_constituency', candidate.id, { level, value }, req.tenantId);
      res.status(200).json(candidate);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/candidates/:id
  delete: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id }));
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      await candidate.deleteOne();
      await createAuditLog(req.user, 'delete', 'candidate', candidate.id, null, req.tenantId);
      res.status(200).json({ ok: true });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  }
};

module.exports = candidateController;
