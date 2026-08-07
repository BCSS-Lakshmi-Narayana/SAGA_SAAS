const Candidate = require('../models/Candidate');
const Tenant = require('../models/Tenant');
const Grievance = require('../models/Grievance');
const { withTenant } = require('../utils/tenantFilter');
const { createAuditLog } = require('../services/auditService');
const { logHistory } = require('../services/historyLogService');
const mapRef = require('../services/mapReferenceService');
// Location-first candidate↔data relevance (shared with the grievance module so the
// candidate dashboard and the grievance list/analytics scope data identically).
const { buildCandidateMatch } = require('../utils/candidateRelevance');
const { constituencyScopeFor, grievanceScopeFilter } = require('../services/userScopeService');
const { normalizeConstituencyKey } = require('../services/mlaReferenceService');

const summarizeSentimentRows = (rows) => {
  const s = { positive: 0, negative: 0, neutral: 0 };
  rows.forEach((r) => { if (Object.prototype.hasOwnProperty.call(s, r._id)) s[r._id] = r.count; });
  return { total: s.positive + s.negative + s.neutral, ...s };
};

// Resolve a chosen constituency (via the national map layer) into the Candidate
// `constituency` sub‑doc shape (assembly_segments WITH villages). CM/state‑wide needs
// no resolution. Returns null on an unknown constituency.
const buildConstituency = (stateSlug, level, value, homeValue) => {
  if (!stateSlug) return null;
  if (level === 'state') {
    const idx = mapRef.getStateIndex(stateSlug);
    // A statewide leader may also hold an assembly seat — resolve it against the
    // map so the stored name is canonical, and ignore an unknown one rather than
    // failing the whole save.
    const home = homeValue
      ? (mapRef.resolveConstituency(stateSlug, 'ac', homeValue)?.label || '')
      : '';
    return {
      state_slug: stateSlug,
      state_name: idx?.state || '',
      constituency_level: 'state',
      selected_constituency: idx?.state || 'Statewide',
      home_constituency: home,
      districts: idx ? [...new Set((idx.pcs || []).flatMap((p) => (p.acs || []).map((a) => a.district)).filter(Boolean))] : [],
      // Left empty on purpose: a statewide scope is every AC in the state, and
      // inlining all of them (with villages) would bloat the document. Consumers
      // expand `state` level against the tenant's own geography instead.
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

/**
 * Keep only the candidates whose seat falls inside the user's assigned
 * constituencies.
 *
 * A candidate carries its OWN constituency sub-doc, so this is matched on the
 * candidate rather than through a shared field. A statewide candidate (a CM
 * pick, `constituency_level: 'state'`) belongs to no single seat and stays
 * visible to everyone — as does a candidate with no constituency resolved yet,
 * matching how untagged records are treated everywhere else here.
 */
const scopeCandidates = async (req, candidates) => {
  const scope = await constituencyScopeFor(req);
  if (scope.unrestricted) return candidates;

  return candidates.filter((c) => {
    const cfg = c.constituency || {};
    if (!cfg.selected_constituency || cfg.constituency_level === 'state') return true;
    // A PC candidate covers several ACs — holding any one of them is enough.
    const segments = (cfg.assembly_segments || []).map((s) => s?.name).filter(Boolean);
    const seats = segments.length > 0 ? segments : [cfg.selected_constituency];
    return seats.some((name) => scope.keys.has(normalizeConstituencyKey(name)));
  });
};

const candidateController = {
  // GET /api/candidates?position=&is_active=&featured=
  list: async (req, res) => {
    try {
      const q = { ...withTenant(req) };
      if (req.query.position) q.position = req.query.position;
      if (req.query.is_active !== undefined) q.is_active = req.query.is_active === 'true';
      if (req.query.featured !== undefined) q.is_featured = req.query.featured === 'true';
      const candidates = await Candidate.find(q).sort({ created_at: -1 }).lean();
      res.status(200).json(await scopeCandidates(req, candidates));
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/candidates/:id
  get: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id }));
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      // Same rule as the list — otherwise a known id would walk straight past it.
      const [visible] = await scopeCandidates(req, [candidate.toObject ? candidate.toObject() : candidate]);
      if (!visible) return res.status(404).json({ message: 'Candidate not found' });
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
      const { name, position, party_name, aliases, photo_url, monitoring, constituency, result, is_featured, voter_profile, booth_data } = req.body;
      if (!name) return res.status(400).json({ message: 'name is required' });

      let constituencyDoc = undefined;
      if (constituency && constituency.level) {
        const slug = await tenantStateSlug(req.tenantId, constituency.state_slug);
        constituencyDoc = buildConstituency(slug, constituency.level, constituency.value, constituency.home_constituency);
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
        is_featured: !!is_featured,
        constituency: constituencyDoc,
        // Optional verified voter/booth JSON (AP.Blura.Saga shape). Stored on the
        // tenant-scoped candidate, so it is isolated by construction.
        voter_profile: (voter_profile && typeof voter_profile === 'object') ? voter_profile : null,
        booth_data: {
          booths: Array.isArray(booth_data?.booths) ? booth_data.booths : [],
          total_booths: Number(booth_data?.total_booths) || (Array.isArray(booth_data?.booths) ? booth_data.booths.length : 0)
        },
        created_by: req.user?.email || req.user?.id || 'system'
      });
      await createAuditLog(req.user, 'create', 'candidate', candidate.id, { name: candidate.name }, req.tenantId);
      logHistory(req, { module: 'candidates', action: 'create', recordId: candidate.id, recordLabel: candidate.name, changes: { name: candidate.name, position: candidate.position, party_name: candidate.party_name, constituency: candidate.constituency?.value } });
      res.status(201).json(candidate);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/candidates/photo-upload — base64 data-URL → disk storage on this saga's
  // public folder (same approach as branding / the super-admin uploader). Returns a
  // relative /uploads/candidates/... URL. File is prefixed with the tenant id.
  // Body: { image: 'data:image/...;base64,...' }
  uploadPhoto: async (req, res) => {
    try {
      const { image } = req.body;
      const m = /^data:(image\/(png|jpe?g|webp|gif|avif|svg\+xml));base64,(.+)$/i.exec(image || '');
      if (!m) return res.status(400).json({ message: 'Invalid image data' });
      const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : (m[2].toLowerCase() === 'svg+xml' ? 'svg' : m[2].toLowerCase());
      const buf = Buffer.from(m[3], 'base64');
      if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ message: 'Image too large (max 5MB)' });

      const fs = require('fs');
      const path = require('path');
      const dir = path.join(__dirname, '../../public/uploads/candidates');
      fs.mkdirSync(dir, { recursive: true });
      const filename = `${req.tenantId}-cand-${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(dir, filename), buf);
      res.json({ ok: true, url: `/uploads/candidates/${filename}` });
    } catch (error) {
      console.error('[candidate uploadPhoto]', error);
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
      if (req.body.is_featured !== undefined) candidate.is_featured = !!req.body.is_featured;
      if (req.body.voter_profile !== undefined) {
        candidate.voter_profile = (req.body.voter_profile && typeof req.body.voter_profile === 'object') ? req.body.voter_profile : null;
        candidate.markModified('voter_profile'); // Mixed type — force change detection
      }
      if (req.body.booth_data !== undefined) {
        const bd = req.body.booth_data || {};
        candidate.booth_data = {
          booths: Array.isArray(bd.booths) ? bd.booths : [],
          total_booths: Number(bd.total_booths) || (Array.isArray(bd.booths) ? bd.booths.length : 0)
        };
        candidate.markModified('booth_data');
      }

      await candidate.save();
      await createAuditLog(req.user, 'update', 'candidate', candidate.id, null, req.tenantId);
      logHistory(req, { module: 'candidates', action: 'update', recordId: candidate.id, recordLabel: candidate.name, changes: req.body });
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
      const { level, value, state_slug, home_constituency } = req.body;
      if (!['state', 'pc', 'ac'].includes(level)) return res.status(400).json({ message: "level must be 'state', 'pc' or 'ac'" });
      const slug = await tenantStateSlug(req.tenantId, state_slug);
      const constituencyDoc = buildConstituency(slug, level, value, home_constituency);
      if (!constituencyDoc) return res.status(400).json({ message: 'Could not resolve the selected constituency' });
      candidate.constituency = constituencyDoc;
      await candidate.save();
      await createAuditLog(req.user, 'update', 'candidate_constituency', candidate.id, { level, value, home_constituency }, req.tenantId);
      logHistory(req, { module: 'candidates', action: 'update', recordId: candidate.id, recordLabel: candidate.name, changes: { constituency_level: level, constituency: value, home_constituency } });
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
      logHistory(req, { module: 'candidates', action: 'delete', recordId: candidate.id, recordLabel: candidate.name, changes: { name: candidate.name, party_name: candidate.party_name } });
      res.status(200).json({ ok: true });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/candidates/:id/summary — sentiment summary for this candidate's area/relevance.
  summary: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id })).lean();
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      const match = buildCandidateMatch(req, candidate);
      const rows = await Grievance.aggregate([
        { $match: match },
        { $group: { _id: '$analysis.sentiment', count: { $sum: 1 } } }
      ]);
      res.status(200).json({ candidate_id: candidate.id, ...summarizeSentimentRows(rows) });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/candidates/:id/grievances?page=&limit= — the candidate's matched grievances.
  grievances: async (req, res) => {
    try {
      const candidate = await Candidate.findOne(withTenant(req, { id: req.params.id })).lean();
      if (!candidate) return res.status(404).json({ message: 'Candidate not found' });
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const match = buildCandidateMatch(req, candidate);
      const [items, total] = await Promise.all([
        Grievance.find(match).sort({ detected_date: -1, created_at: -1 })
          .skip((page - 1) * limit).limit(limit).lean(),
        Grievance.countDocuments(match)
      ]);
      res.status(200).json({ candidate_id: candidate.id, page, limit, total, grievances: items });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/candidates/dashboard — party-grouped directory + a per-constituency sentiment
  // map (ONE aggregation) so every candidate card reads its area sentiment client-side, plus
  // a whole-tenant sentiment total for the state overview. Party-wide, tenant-scoped.
  dashboard: async (req, res) => {
    try {
      const all = await Candidate.find(withTenant(req)).sort({ created_at: -1 }).lean();
      const candidates = await scopeCandidates(req, all);
      // The sentiment rollups feed the candidate cards, so they are narrowed the
      // same way — otherwise a scoped user's card totals would count mentions
      // from seats they cannot open.
      const seatScope = await grievanceScopeFilter(req);

      const [byConstituency, byDistrict, totalRows] = await Promise.all([
        Grievance.aggregate([
          { $match: withTenant(req, { 'detected_location.constituency': { $nin: [null, ''] }, ...(Object.keys(seatScope).length > 0 ? { $and: [seatScope] } : {}) }) },
          { $group: { _id: { c: '$detected_location.constituency', s: '$analysis.sentiment' }, count: { $sum: 1 } } }
        ]),
        Grievance.aggregate([
          { $match: withTenant(req, { 'detected_location.district': { $nin: [null, ''] }, ...seatScope }) },
          { $group: { _id: { d: '$detected_location.district', s: '$analysis.sentiment' }, count: { $sum: 1 } } }
        ]),
        Grievance.aggregate([
          { $match: withTenant(req, seatScope) },
          { $group: { _id: '$analysis.sentiment', count: { $sum: 1 } } }
        ])
      ]);

      const rollup = (rows, key) => {
        const map = {};
        rows.forEach((r) => {
          const name = r._id[key];
          if (!name) return;
          const bucket = (map[name] = map[name] || { total: 0, positive: 0, negative: 0, neutral: 0 });
          if (Object.prototype.hasOwnProperty.call(bucket, r._id.s)) bucket[r._id.s] += r.count;
          bucket.total += r.count;
        });
        return map;
      };

      res.status(200).json({
        candidates,
        sentiment_by_constituency: rollup(byConstituency, 'c'),
        sentiment_by_district: rollup(byDistrict, 'd'),
        state_totals: summarizeSentimentRows(totalRows)
      });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  }
};

module.exports = candidateController;
