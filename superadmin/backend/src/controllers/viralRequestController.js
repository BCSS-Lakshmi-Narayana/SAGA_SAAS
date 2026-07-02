const axios = require('axios');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const { notifyAllApproved } = require('../services/notificationService');

const POLITICAL_SAGA_API = process.env.POLITICAL_SAGA_API || 'http://localhost:3000';
const POLICE_SAGA_API = process.env.POLICE_SAGA_API || 'http://localhost:3001';
const STATE_SAGA_API = process.env.STATE_SAGA_API || 'http://localhost:3002';
const SERVICE_KEY = process.env.SUPER_ADMIN_SERVICE_KEY || 'change-me-service-key';

const apiFor = (type) => (type === 'political' ? POLITICAL_SAGA_API : type === 'state' ? STATE_SAGA_API : POLICE_SAGA_API);
const svcHeaders = () => ({ 'x-service-key': SERVICE_KEY, 'Content-Type': 'application/json' });

// Map a saga content_type → the InfluencerCampaign mediaType vocabulary.
const toMediaType = (contentType) => {
  if (contentType === 'video' || contentType === 'reel') return 'video';
  if (contentType === 'story') return 'image';
  return 'topic';
};

const viralRequestController = {
  // GET /api/influencer-admin/viral-requests?status=
  // Fan out to both saga backends and merge, tagging each with its vertical.
  getViralRequests: async (req, res) => {
    try {
      const status = req.query.status;
      const fetchFrom = async (type) => {
        try {
          const r = await axios.get(`${apiFor(type)}/api/super-admin/viral-campaigns`, {
            headers: svcHeaders(), params: { status }, timeout: 8000,
          });
          return (r.data.requests || []).map((req_) => ({ ...req_, type }));
        } catch (err) {
          console.error(`[getViralRequests:${type}]`, err.response?.status, err.message);
          return [];
        }
      };
      const [political, police, state] = await Promise.all([fetchFrom('political'), fetchFrom('police'), fetchFrom('state')]);
      const requests = [...political, ...police, ...state].sort(
        (a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)
      );
      res.json({ ok: true, requests });
    } catch (error) {
      console.error('[getViralRequests]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/viral-requests/:type/:id
  // Edit money / offer type before approving (proxied to the saga).
  updateViralRequest: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      const r = await axios.put(`${apiFor(type)}/api/super-admin/viral-campaigns/${id}`, req.body, {
        headers: svcHeaders(), timeout: 8000,
      });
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
      } = req.body;

      if (!tenant_id || !title) {
        return res.status(400).json({ message: 'tenant_id and title are required to approve' });
      }
      const offer = offerType === 'fixed' ? 'fixed' : 'auction';

      // 1) Create + publish the auction in the Super Admin DB.
      const campaign = await InfluencerCampaign.create({
        tenantId: tenant_id,
        tenantType: type,
        tenantName: tenant_name || '',
        title,
        description: description || '',
        mediaType: toMediaType(content_type),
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
        await axios.put(`${apiFor(type)}/api/super-admin/viral-campaigns/${id}`, {
          status: 'open',
          linked_campaign_id: String(campaign._id),
          approved_budget: Number(budgetMax) || 0,
          offer_type: offer,
          fixed_amount: offer === 'fixed' ? Number(fixedAmount) || 0 : undefined,
        }, { headers: svcHeaders(), timeout: 8000 });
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
      const r = await axios.put(`${apiFor(type)}/api/super-admin/viral-campaigns/${id}`, {
        status: 'rejected', rejection_reason: req.body.reason || '',
      }, { headers: svcHeaders(), timeout: 8000 });
      res.json({ ok: true, campaign: r.data.campaign });
    } catch (error) {
      console.error('[rejectViralRequest]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },
};

module.exports = viralRequestController;
