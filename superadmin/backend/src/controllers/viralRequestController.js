const axios = require('axios');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const { notifyAllApproved } = require('../services/notificationService');

const POLITICAL_SAGA_API = process.env.POLITICAL_SAGA_API || 'http://localhost:3000';
const POLICE_SAGA_API = process.env.POLICE_SAGA_API || 'http://localhost:3001';
const STATE_SAGA_API = process.env.STATE_SAGA_API || 'http://localhost:3002';
const SERVICE_KEY = process.env.SUPER_ADMIN_SERVICE_KEY || 'change-me-service-key';

// 'political' type viral requests can now live in either the legacy standalone
// political-saga app (requests raised before the merge) or the merged
// political-state saga app (all new ones, either monitoring scope). Unlike tenant
// CRUD elsewhere, there's no tenantId/mirror handy on every one of these routes to
// look up which backend a given request lives in, so mutation actions try the
// merged app first and fall back to the legacy app on a 404.
const apiFor = (type) => (type === 'political' ? STATE_SAGA_API : type === 'state' ? STATE_SAGA_API : POLICE_SAGA_API);
const legacyApiFor = (type) => (type === 'political' ? POLITICAL_SAGA_API : null);
const svcHeaders = () => ({ 'x-service-key': SERVICE_KEY, 'Content-Type': 'application/json' });

// Identity of the acting Super Admin — recorded on the tenant campaign's audit trail.
const actorOf = (req) => req.superAdmin?.full_name || req.superAdmin?.email || 'Super Admin';

// Run a proxy call against the primary backend for `type`; if it 404s and a legacy
// backend exists for this type, retry there once before giving up.
const withLegacyFallback = async (type, fn) => {
  try {
    return await fn(apiFor(type));
  } catch (err) {
    const legacy = legacyApiFor(type);
    if (legacy && err.response?.status === 404) return fn(legacy);
    throw err;
  }
};

// Map a saga content_type → the InfluencerCampaign mediaType vocabulary.
const toMediaType = (contentType) => {
  if (contentType === 'video' || contentType === 'reel') return 'video';
  if (contentType === 'story') return 'image';
  return 'topic';
};

// Build an absolute public base for a stored file so the URL resolves everywhere the
// creative is later shown (Super Admin list, the tenant saga, the influencer portal).
const publicBaseUrl = (req) => {
  if (process.env.PUBLIC_UPLOAD_BASE_URL) return process.env.PUBLIC_UPLOAD_BASE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
};

const kindOfMime = (mime) => (
  mime?.startsWith('video') ? 'video'
    : mime?.startsWith('image') ? 'image'
      : mime?.startsWith('audio') ? 'audio'
        : 'file'
);

const viralRequestController = {
  // POST /api/influencer-admin/viral-requests/upload  (multipart 'files')
  // Stores media for the create-request modal and returns the same shape the tenant
  // saga's /uploads/s3 returns: { uploads: [{ url, kind, name }] } with absolute URLs.
  uploadRequestMedia: async (req, res) => {
    try {
      const files = req.files || (req.file ? [req.file] : []);
      if (!files.length) return res.status(400).json({ message: 'No files uploaded' });
      const base = publicBaseUrl(req);
      const uploads = files.map((f) => ({
        url: `${base}/uploads/influencers/${f.filename}`,
        kind: kindOfMime(f.mimetype),
        name: f.originalname || '',
      }));
      res.json({ uploads });
    } catch (error) {
      console.error('[uploadRequestMedia]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-admin/viral-requests?status=
  // Fan out to both saga backends and merge, tagging each with its vertical.
  getViralRequests: async (req, res) => {
    try {
      const status = req.query.status;
      const fetchFrom = async (type, base = apiFor(type)) => {
        try {
          const r = await axios.get(`${base}/api/super-admin/viral-campaigns`, {
            headers: svcHeaders(), params: { status }, timeout: 8000,
          });
          // Label each request with the tenant's REAL vertical when the backend
          // provides it (the merged app serves both political & state tenants and
          // stores a fixed campaign `type`, so it decorates each row with
          // `tenant_type`). Fall back to the fan-out `type` for the legacy/police
          // backends that don't.
          return (r.data.requests || []).map((req_) => ({ ...req_, type: req_.tenant_type || type }));
        } catch (err) {
          console.error(`[getViralRequests:${type}]`, err.response?.status, err.message);
          return [];
        }
      };
      // The merged political-state saga backend (STATE_SAGA_API) serves BOTH political
      // and state tenants from ONE endpoint, so it is fetched ONCE. Fetching it as both
      // 'political' and 'state' returned every merged request twice — the bug that made
      // a single tenant request show up as two cards (Political + State). The legacy
      // standalone political app and the police app are separate backends fetched on
      // their own.
      const [merged, legacyPolitical, police] = await Promise.all([
        fetchFrom('state'),                          // merged app: political + state tenants, labeled per tenant_type
        fetchFrom('political', POLITICAL_SAGA_API),  // legacy standalone political app (pre-merge requests)
        fetchFrom('police'),                         // police app
      ]);
      // Dedup by request id as a safety net (e.g. if a legacy backend happens to share
      // the merged app's DB) — keep the first occurrence, which carries the correct
      // tenant_type label from the merged fetch.
      const seen = new Set();
      const requests = [...merged, ...legacyPolitical, ...police]
        .filter((r) => {
          const key = r.id || r._id;
          if (!key) return true;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
      res.json({ ok: true, requests });
    } catch (error) {
      console.error('[getViralRequests]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/viral-requests/:type/:tenantId/create
  // Super Admin raises a viral request ON BEHALF OF a tenant → lands as 'pending' in
  // that tenant's saga, then flows through the normal approve step.
  createViralRequest: async (req, res) => {
    try {
      const { type, tenantId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      const r = await withLegacyFallback(type, (base) => axios.post(
        `${base}/api/super-admin/tenants/${tenantId}/viral-campaigns`,
        { ...req.body, actor_name: actorOf(req) },
        { headers: svcHeaders(), timeout: 8000 },
      ));
      res.status(201).json({ ok: true, campaign: r.data.campaign });
    } catch (error) {
      console.error('[createViralRequest]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/influencer-admin/viral-requests/:type/:id
  // Edit money / offer type before approving (proxied to the saga).
  updateViralRequest: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      const r = await withLegacyFallback(type, (base) => axios.put(`${base}/api/super-admin/viral-campaigns/${id}`, req.body, {
        headers: svcHeaders(), timeout: 8000,
      }));
      res.json({ ok: true, campaign: r.data.campaign });
    } catch (error) {
      console.error('[updateViralRequest]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/influencer-admin/viral-requests/:type/:id/approve
  // Body: the request fields + edited { budgetMax, offerType, fixedAmount }. Creates and
  // publishes an InfluencerCampaign (auction), then marks the saga request `open`.
  approveViralRequest: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });

      const {
        tenant_id, tenant_name, title, description, content_type, target_platforms,
        target_reach, deadline, budgetMax, offerType, fixedAmount,
        media, caption, hashtags,
      } = req.body;

      if (!tenant_id || !title) {
        return res.status(400).json({ message: 'tenant_id and title are required to approve' });
      }
      const offer = offerType === 'fixed' ? 'fixed' : 'auction';

      // Carry the tenant's creative to the influencer auction so bidders see the
      // actual asset + caption they'd be posting.
      const assets = (Array.isArray(media) ? media : [])
        .filter((m) => m && m.url)
        .map((m) => ({ url: String(m.url), type: m.kind || 'file', originalName: m.name || '' }));
      const hasVideo = (Array.isArray(media) ? media : []).some((m) => m?.kind === 'video');
      const hasImage = (Array.isArray(media) ? media : []).some((m) => m?.kind === 'image');
      const mediaType = hasVideo ? 'video' : hasImage ? 'image' : toMediaType(content_type);

      // 1) Create + publish the auction in the Super Admin DB.
      const campaign = await InfluencerCampaign.create({
        tenantId: tenant_id,
        tenantType: type,
        tenantName: tenant_name || '',
        title,
        description: description || '',
        mediaType,
        assets,
        caption: caption || '',
        hashtags: Array.isArray(hashtags) ? hashtags : [],
        platforms: Array.isArray(target_platforms) ? target_platforms : [],
        budgetMax: Number(budgetMax) || 0,
        deadline: deadline ? new Date(deadline) : undefined,
        status: 'Published',
        biddingStart: new Date(),
        createdBy: req.superAdmin?.id || '',
        offerType: offer,
        fixedAmount: offer === 'fixed' ? Number(fixedAmount) || Number(budgetMax) || 0 : 0,
        targetReach: Number(target_reach) || 0,
        sourceType: type,
        sourceRequestId: id,
      });

      // Notify approved influencers about the new auction (best-effort).
      await notifyAllApproved({
        type: 'auction',
        title: 'New auction available',
        body: `“${campaign.title}” is open for bidding.`,
        link: '/influencer/auctions',
        campaignId: campaign._id,
      });

      // 2) Mark the saga request as open + back-link the auction (best-effort; the
      //    auction already exists even if this sync call fails).
      try {
        await withLegacyFallback(type, (base) => axios.put(`${base}/api/super-admin/viral-campaigns/${id}`, {
          status: 'open',
          linked_campaign_id: String(campaign._id),
          approved_budget: Number(budgetMax) || 0,
          offer_type: offer,
          fixed_amount: offer === 'fixed' ? Number(fixedAmount) || 0 : undefined,
          actor_name: actorOf(req),
          actor_role: 'superadmin',
        }, { headers: svcHeaders(), timeout: 8000 }));
      } catch (err) {
        console.error('[approveViralRequest:sync]', err.response?.data || err.message);
      }

      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[approveViralRequest]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/viral-requests/:type/:id/reject  { reason }
  rejectViralRequest: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      const r = await withLegacyFallback(type, (base) => axios.put(`${base}/api/super-admin/viral-campaigns/${id}`, {
        status: 'rejected', rejection_reason: req.body.reason || '',
        actor_name: actorOf(req), actor_role: 'superadmin',
      }, { headers: svcHeaders(), timeout: 8000 }));
      res.json({ ok: true, campaign: r.data.campaign });
    } catch (error) {
      console.error('[rejectViralRequest]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
};

module.exports = viralRequestController;
