const axios = require('axios');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const Influencer = require('../models/Influencer');
const { notifyAllApproved } = require('../services/notificationService');
const { apiFor, svcHeaders } = require('../services/sagaSync');

// Compute a follower total + lower-cased platform set for matching.
const profileOf = (inf) => ({
  _id: inf._id,
  name: inf.name,
  email: inf.email,
  niche: inf.niche || '',
  totalFollowers: (inf.socialHandles || []).reduce((s, h) => s + (Number(h.followerCount) || 0), 0),
  platforms: (inf.socialHandles || []).map((h) => String(h.platform || '').toLowerCase()).filter(Boolean),
});

// Rank approved influencers for a suggestion: platform overlap first, niche match as a
// bonus, then follower reach. Returns the top few as lightweight chips.
const matchInfluencers = (pool, suggestion, limit = 5) => {
  const wantPlatforms = (suggestion.target_platforms || []).map((p) => String(p).toLowerCase());
  const niche = String(suggestion.recommended_niche || '').toLowerCase();
  return pool
    .map((p) => {
      const platformHits = wantPlatforms.length ? p.platforms.filter((x) => wantPlatforms.includes(x)).length : 0;
      const nicheHit = niche && p.niche.toLowerCase().includes(niche) ? 1 : 0;
      const score = platformHits * 1_000_000 + nicheHit * 500_000 + p.totalFollowers;
      return { p, score, platformHits };
    })
    .filter((x) => (wantPlatforms.length ? x.platformHits > 0 : true))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ p }) => ({ _id: p._id, name: p.name, email: p.email, niche: p.niche, totalFollowers: p.totalFollowers, platforms: p.platforms }));
};

const campaignSuggestionController = {
  // GET /api/influencer-admin/suggestions?status=
  getSuggestions: async (req, res) => {
    try {
      const status = req.query.status;
      const fetchFrom = async (type) => {
        try {
          const r = await axios.get(`${apiFor(type)}/api/super-admin/campaign-suggestions`, {
            headers: svcHeaders(), params: { status }, timeout: 8000,
          });
          return (r.data.suggestions || []).map((s) => ({ ...s, type }));
        } catch (err) {
          console.error(`[getSuggestions:${type}]`, err.response?.status, err.message);
          return [];
        }
      };
      const [political, police, state] = await Promise.all([fetchFrom('political'), fetchFrom('police'), fetchFrom('state')]);
      const suggestions = [...political, ...police, ...state];

      // Enrich with matching approved influencers from our own pool.
      const approved = await Influencer.find({ status: 'approved' }).select('name email niche socialHandles').lean();
      const pool = approved.map(profileOf);
      const enriched = suggestions
        .map((s) => ({ ...s, recommendedInfluencers: matchInfluencers(pool, s) }))
        .sort((a, b) => (b.impact_score || 0) - (a.impact_score || 0) || (b.urgency_score || 0) - (a.urgency_score || 0));

      res.json({ ok: true, suggestions: enriched });
    } catch (error) {
      console.error('[getSuggestions]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/suggestions/:type/:tenantId/generate
  generateSuggestions: async (req, res) => {
    try {
      const { type, tenantId } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      const r = await axios.post(
        `${apiFor(type)}/api/super-admin/tenants/${tenantId}/campaign-suggestions/generate`,
        { days: req.body?.days, sources: req.body?.sources, actor_name: req.superAdmin?.full_name || req.superAdmin?.email || 'Super Admin' },
        { headers: svcHeaders(), timeout: 60000 } // LLM call — allow time
      );
      res.json({ ok: true, suggestions: (r.data.suggestions || []).map((s) => ({ ...s, type })) });
    } catch (error) {
      const status = error.response?.status || 500;
      console.error('[generateSuggestions]', error.response?.data || error.message);
      res.status(status).json({ message: error.response?.data?.message || error.message });
    }
  },

  // PUT /api/influencer-admin/suggestions/:type/:id/dismiss
  dismissSuggestion: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });
      await axios.put(`${apiFor(type)}/api/super-admin/campaign-suggestions/${id}`, { status: 'dismissed' }, { headers: svcHeaders(), timeout: 8000 });
      res.json({ ok: true });
    } catch (error) {
      console.error('[dismissSuggestion]', error.response?.data || error.message);
      res.status(error.response?.status || 500).json({ message: error.response?.data?.message || error.message });
    }
  },

  // POST /api/influencer-admin/suggestions/:type/:id/approve
  // Body: the suggestion fields + edited { budgetMax, offerType, fixedAmount }. Creates +
  // publishes an InfluencerCampaign, then marks the saga suggestion converted + linked.
  approveSuggestion: async (req, res) => {
    try {
      const { type, id } = req.params;
      if (!['political', 'police', 'state'].includes(type)) return res.status(400).json({ message: 'Invalid type' });

      const {
        tenant_id, tenant_name, title, summary, suggested_message, target_platforms,
        target_reach, budgetMax, offerType, fixedAmount,
      } = req.body;
      if (!tenant_id || !title) return res.status(400).json({ message: 'tenant_id and title are required' });
      const offer = offerType === 'fixed' ? 'fixed' : 'auction';

      const campaign = await InfluencerCampaign.create({
        tenantId: tenant_id,
        tenantType: type,
        tenantName: tenant_name || '',
        title,
        description: suggested_message || summary || '',
        mediaType: 'topic',
        platforms: Array.isArray(target_platforms) ? target_platforms : [],
        budgetMax: Number(budgetMax) || 0,
        status: 'Published',
        biddingStart: new Date(),
        createdBy: req.superAdmin?.id || '',
        offerType: offer,
        fixedAmount: offer === 'fixed' ? Number(fixedAmount) || Number(budgetMax) || 0 : 0,
        targetReach: Number(target_reach) || 0,
        sourceType: type,
        sourceRequestId: id,
      });

      await notifyAllApproved({
        type: 'auction',
        title: 'New auction available',
        body: `“${campaign.title}” is open for bidding.`,
        link: '/influencer/auctions',
        campaignId: campaign._id,
      });

      try {
        await axios.put(`${apiFor(type)}/api/super-admin/campaign-suggestions/${id}`, {
          status: 'converted', linked_campaign_id: String(campaign._id),
        }, { headers: svcHeaders(), timeout: 8000 });
      } catch (err) {
        console.error('[approveSuggestion:sync]', err.response?.data || err.message);
      }

      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[approveSuggestion]', error.message);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = campaignSuggestionController;
