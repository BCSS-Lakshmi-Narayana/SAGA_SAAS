const axios = require('axios');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const AutoApprovalConfig = require('../models/AutoApprovalConfig');
const { notifyAllApproved } = require('../services/notificationService');
const { evaluateRequest } = require('../services/autoApprovalEvaluator');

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

// Fan out to the saga backends, merge, de-dup by id and sort newest-first. Shared by
// the list endpoint (getViralRequests) and the auto-approval sweep so both see the
// exact same set of requests. `status` optionally filters at the saga level.
const fetchAllRequests = async (status) => {
  const fetchFrom = async (type, base = apiFor(type)) => {
    try {
      const r = await axios.get(`${base}/api/super-admin/viral-campaigns`, {
        headers: svcHeaders(), params: { status }, timeout: 8000,
      });
      return (r.data.requests || []).map((req_) => ({ ...req_, type: req_.tenant_type || type }));
    } catch (err) {
      console.error(`[fetchAllRequests:${type}]`, err.response?.status, err.message);
      return [];
    }
  };
  const [merged, legacyPolitical, police] = await Promise.all([
    fetchFrom('state'),                          // merged app: political + state, labeled per tenant_type
    fetchFrom('political', POLITICAL_SAGA_API),  // legacy standalone political app
    fetchFrom('police'),                         // police app
  ]);
  const seen = new Set();
  return [...merged, ...legacyPolitical, ...police]
    .filter((r) => {
      const key = r.id || r._id;
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
};

// The core of an approval, factored out of the Express handler so BOTH a super admin
// clicking "Approve" AND the auto-approval sweep run the identical logic. `actor` is
// { id, name } — a real super admin, or a synthetic { id:'system', name:'Auto-Approval' }.
// Creates + publishes the InfluencerCampaign auction, notifies influencers (best-effort),
// then marks the saga request `open` (best-effort — a saga outage never rolls the auction
// back). Returns the created campaign.
const approveRequestCore = async ({ type, id, body, actor }) => {
  const {
    tenant_id, tenant_name, title, description, content_type, target_platforms,
    target_reach, deadline, budgetMax, offerType, fixedAmount, media, caption, hashtags,
    platform_content,
  } = body || {};

  if (!['political', 'police', 'state'].includes(type)) { const e = new Error('Invalid type'); e.status = 400; throw e; }
  if (!tenant_id || !title) { const e = new Error('tenant_id and title are required to approve'); e.status = 400; throw e; }
  // A campaign with no platform cannot be delivered or measured: deliverables fall back
  // to one post per platform, the creator is never told where to post, and nothing can be
  // matched or counted against it. Refuse it rather than publish an unworkable auction.
  const platforms = (Array.isArray(target_platforms) ? target_platforms : []).filter(Boolean);
  if (!platforms.length) { const e = new Error('At least one platform is required to publish this auction'); e.status = 400; throw e; }

  const offer = offerType === 'fixed' ? 'fixed' : 'auction';
  const assets = (Array.isArray(media) ? media : [])
    .filter((m) => m && m.url)
    .map((m) => ({ url: String(m.url), type: m.kind || 'file', originalName: m.name || '' }));
  // The tenant's per-platform overrides ride along with the auction so the awarded creator
  // is told which brief applies where instead of only getting the shared caption. Entries
  // without a platform are unroutable, so they're dropped. Assets go through the IDENTICAL
  // conversion the shared creative uses just above (kind → type, name → originalName) —
  // a per-platform asset and a shared one must be indistinguishable downstream.
  const platformContent = (Array.isArray(platform_content) ? platform_content : [])
    .filter((p) => p && p.platform)
    .map((p) => ({
      platform: String(p.platform),
      title: p.title || '',
      contentType: p.content_type || '',
      caption: p.caption || '',
      hashtags: Array.isArray(p.hashtags) ? p.hashtags : [],
      assets: (Array.isArray(p.media) ? p.media : [])
        .filter((m) => m && m.url)
        .map((m) => ({ url: String(m.url), type: m.kind || 'file', originalName: m.name || '' })),
    }));
  const hasVideo = (Array.isArray(media) ? media : []).some((m) => m?.kind === 'video');
  const hasImage = (Array.isArray(media) ? media : []).some((m) => m?.kind === 'image');
  const mediaType = hasVideo ? 'video' : hasImage ? 'image' : toMediaType(content_type);

  // Idempotency guard: never publish a SECOND auction for the same request. If a prior
  // approval already created the auction but its best-effort saga sync failed (leaving
  // the request stuck at 'pending'), the next approve — manual or an auto-approval sweep
  // — would otherwise create a duplicate auction and re-notify everyone. Reuse the
  // existing auction and just re-attempt the sync below.
  let campaign = id ? await InfluencerCampaign.findOne({ sourceRequestId: id }) : null;
  if (!campaign) {
    campaign = await InfluencerCampaign.create({
      tenantId: tenant_id,
      tenantType: type,
      tenantName: tenant_name || '',
      title,
      description: description || '',
      mediaType,
      assets,
      caption: caption || '',
      hashtags: Array.isArray(hashtags) ? hashtags : [],
      platformContent,
      platforms,
      budgetMax: Number(budgetMax) || 0,
      deadline: deadline ? new Date(deadline) : undefined,
      status: 'Published',
      biddingStart: new Date(),
      createdBy: actor?.id || '',
      offerType: offer,
      fixedAmount: offer === 'fixed' ? Number(fixedAmount) || Number(budgetMax) || 0 : 0,
      targetReach: Number(target_reach) || 0,
      sourceType: type,
      sourceRequestId: id,
    });

    // Notify approved influencers (best-effort) — only on first creation.
    try {
      await notifyAllApproved({
        type: 'auction',
        title: 'New auction available',
        body: `“${campaign.title}” is open for bidding.`,
        link: '/influencer/auctions',
        campaignId: campaign._id,
      });
    } catch (err) {
      console.error('[approveRequestCore:notify]', err.message);
    }
  }

  // Mark the saga request open + back-link the auction (best-effort). Always attempted,
  // so a request stuck 'pending' from an earlier sync failure gets healed on re-approve.
  try {
    await withLegacyFallback(type, (base) => axios.put(`${base}/api/super-admin/viral-campaigns/${id}`, {
      status: 'open',
      linked_campaign_id: String(campaign._id),
      // The money actually approved, which for a fixed offer is the payout — not budgetMax,
      // which the fixed-price form never edits and so still holds the tenant's original ask.
      approved_budget: campaign.offerType === 'fixed'
        ? (Number(fixedAmount) || Number(budgetMax) || 0)
        : (Number(budgetMax) || 0),
      // Reach/deadline as APPROVED — the reviewer may have trimmed the tenant's ask, and
      // the saga keeps the requested values intact so both sides stay auditable. Always
      // sent, never undefined: an omitted key is dropped by JSON.stringify and the saga
      // would keep reporting the tenant's ask back as the approved figure.
      approved_target_reach: Number(target_reach) || 0,
      approved_deadline: deadline ? new Date(deadline) : null,
      offer_type: offer,
      fixed_amount: offer === 'fixed' ? Number(fixedAmount) || 0 : undefined,
      actor_name: actor?.name || 'Super Admin',
      actor_role: actor?.role || 'superadmin',
    }, { headers: svcHeaders(), timeout: 8000 }));
  } catch (err) {
    console.error('[approveRequestCore:sync]', err.response?.data || err.message);
  }

  return campaign;
};

// Turn a raw saga request into the body approveRequestCore expects. The requested
// `budget` becomes the auction's budgetMax; offerType comes from the auto-approval config.
const approvalBodyFromRequest = (r, offerType) => ({
  tenant_id: r.tenant_id,
  tenant_name: r.tenant_name,
  title: r.title,
  description: r.description,
  content_type: r.content_type,
  target_platforms: r.target_platforms,
  target_reach: r.target_reach,
  deadline: r.deadline,
  budgetMax: Number(r.budget) || 0,
  offerType: offerType === 'fixed' ? 'fixed' : 'auction',
  fixedAmount: offerType === 'fixed' ? (Number(r.budget) || 0) : 0,
  media: r.media,
  caption: r.caption,
  hashtags: r.hashtags,
  // Must be passed through, or an auto-approved campaign silently loses the tenant's
  // per-platform brief while a manually approved one keeps it.
  platform_content: r.platform_content,
});

const viralRequestController = {
  // POST /api/influencer-admin/viral-requests/upload  (multipart 'files')
  // Stores media for the create-request modal and returns the same shape the tenant
  // saga's /uploads/s3 returns: { uploads: [{ url, kind, name }] } with absolute URLs.
  uploadRequestMedia: async (req, res) => {
    try {
      const files = req.files || (req.file ? [req.file] : []);
      if (!files.length) return res.status(400).json({ message: 'No files uploaded' });
      const base = publicBaseUrl(req);
      // Offloaded under the same path the URL below is built from — these come
      // back absolute for the tenant sagas, but the stored path is the relative
      // one, which is what /uploads resolves and what the record must match.
      await require('../services/uploadedFiles')
        .offloadMany('influencer_media', files, (f) => `/uploads/influencers/${f.filename}`);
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
  // Fan out to the saga backends, merge, and decorate each request with an
  // auto-approval `evaluation` ({ result, checks, ... }) computed from the current
  // criteria — so the UI can show PASS/FAIL and reasons whether or not the feature is on.
  getViralRequests: async (req, res) => {
    try {
      const [requests, config] = await Promise.all([
        fetchAllRequests(req.query.status),
        AutoApprovalConfig.getSingleton().catch(() => null),
      ]);
      const criteria = config?.criteria || {};
      const withEval = requests.map((r) => ({ ...r, evaluation: evaluateRequest(r, criteria) }));
      res.json({
        ok: true,
        requests: withEval,
        auto_approval: {
          enabled: !!config?.enabled,
          offerType: config?.offerType || 'auction',
          total_auto_approved: config?.total_auto_approved || 0,
        },
      });
    } catch (error) {
      console.error('[getViralRequests]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-admin/viral-requests/auto-approval/config
  getAutoApprovalConfig: async (req, res) => {
    try {
      const config = await AutoApprovalConfig.getSingleton();
      res.json({ ok: true, config });
    } catch (error) {
      console.error('[getAutoApprovalConfig]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/viral-requests/auto-approval/config
  // Body: { enabled, offerType, criteria }. Saves the singleton and stamps an audit entry.
  updateAutoApprovalConfig: async (req, res) => {
    try {
      const config = await AutoApprovalConfig.getSingleton();
      const wasEnabled = config.enabled;
      const { enabled, offerType, criteria } = req.body || {};

      if (typeof enabled === 'boolean') config.enabled = enabled;
      if (offerType === 'auction' || offerType === 'fixed') config.offerType = offerType;
      if (criteria && typeof criteria === 'object') {
        const c = config.criteria || {};
        const num = (v, d) => (v === undefined || v === null || v === '' ? d : Math.max(0, Number(v) || 0));
        const arr = (v, d) => (Array.isArray(v) ? v.filter(Boolean).map(String) : d);
        c.budgetMin = num(criteria.budgetMin, c.budgetMin);
        c.budgetMax = num(criteria.budgetMax, c.budgetMax);
        c.minTargetReach = num(criteria.minTargetReach, c.minTargetReach);
        c.allowedPlatforms = arr(criteria.allowedPlatforms, c.allowedPlatforms);
        c.allowedContentTypes = arr(criteria.allowedContentTypes, c.allowedContentTypes);
        c.allowedTenantTypes = arr(criteria.allowedTenantTypes, c.allowedTenantTypes);
        c.tenantAllowlist = arr(criteria.tenantAllowlist, c.tenantAllowlist);
        if (typeof criteria.requireMedia === 'boolean') c.requireMedia = criteria.requireMedia;
        if (typeof criteria.requireCaption === 'boolean') c.requireCaption = criteria.requireCaption;
        if (criteria.tenantScope === 'all' || criteria.tenantScope === 'allowlist') c.tenantScope = criteria.tenantScope;
        config.criteria = c;
        config.markModified('criteria');
      }

      const actorName = actorOf(req);
      config.updated_by = actorName;
      config.updated_at = new Date();
      const action = config.enabled === wasEnabled ? 'updated' : (config.enabled ? 'enabled' : 'disabled');
      config.history = [{ action, by: actorName, at: new Date() }, ...(config.history || [])].slice(0, 50);
      await config.save();
      res.json({ ok: true, config });
    } catch (error) {
      console.error('[updateAutoApprovalConfig]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/viral-requests/auto-approval/run
  // When enabled: evaluate every PENDING request and approve the ones that pass ALL
  // enforced criteria. Idempotent-ish (only acts on `pending`, which approval clears).
  // Returns a per-request summary the UI shows ("Auto-approved N of M").
  runAutoApproval: async (req, res) => {
    try {
      const config = await AutoApprovalConfig.getSingleton();
      if (!config.enabled) {
        return res.json({ ok: true, enabled: false, approved: 0, evaluated: 0, results: [] });
      }
      const criteria = config.criteria || {};
      const pending = (await fetchAllRequests('pending')).filter((r) => r.status === 'pending');

      const actor = { id: 'system', name: 'Auto-Approval', role: 'system' };
      const results = [];
      let approved = 0;
      for (const r of pending) {
        const evaluation = evaluateRequest(r, criteria);
        if (evaluation.result !== 'pass') {
          results.push({ id: r.id, title: r.title, tenant_name: r.tenant_name, approved: false, reasons: evaluation.checks.filter((c) => !c.passed) });
          continue;
        }
        try {
          await approveRequestCore({ type: r.type, id: r.id, body: approvalBodyFromRequest(r, config.offerType), actor });
          approved += 1;
          results.push({ id: r.id, title: r.title, tenant_name: r.tenant_name, approved: true });
        } catch (err) {
          console.error('[runAutoApproval:approve]', r.id, err.message);
          results.push({ id: r.id, title: r.title, tenant_name: r.tenant_name, approved: false, error: err.message });
        }
      }

      if (approved > 0) {
        config.total_auto_approved = (config.total_auto_approved || 0) + approved;
      }
      config.last_run_at = new Date();
      await config.save();
      res.json({ ok: true, enabled: true, approved, evaluated: pending.length, results });
    } catch (error) {
      console.error('[runAutoApproval]', error.message);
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
  // Body: the request fields + edited { budgetMax, offerType, fixedAmount }. Runs the
  // shared approval core (also used by the auto-approval sweep).
  approveViralRequest: async (req, res) => {
    try {
      const { type, id } = req.params;
      const actor = { id: req.superAdmin?.id || '', name: actorOf(req), role: 'superadmin' };
      const campaign = await approveRequestCore({ type, id, body: req.body, actor });
      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[approveViralRequest]', error.message);
      res.status(error.status || 500).json({ message: error.message });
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