const InfluencerCampaign = require('../models/InfluencerCampaign');
const InfluencerBid = require('../models/InfluencerBid');
const InfluencerAssignment = require('../models/InfluencerAssignment');
const InfluencerPost = require('../models/InfluencerPost');
const Notification = require('../models/Notification');
const { pushViralResults } = require('../services/sagaSync');
const { sendCampaignRegistrationEmail } = require('../utils/mailer');

// Recompute a campaign's post rollup and push it back to the originating tenant's
// Saga ViralCampaign (only if this campaign came from a viral request).
const syncCampaignResults = async (campaign) => {
  if (!campaign?.sourceType || !campaign?.sourceRequestId) return;
  const agg = await InfluencerPost.aggregate([
    { $match: { campaignId: campaign._id } },
    { $group: { _id: null, posts: { $sum: 1 }, reach: { $sum: '$reach' }, likes: { $sum: '$likes' }, comments: { $sum: '$comments' } } },
  ]);
  const r = agg[0] || { posts: 0, reach: 0, likes: 0, comments: 0 };
  await pushViralResults(campaign.sourceType, campaign.sourceRequestId, {
    results: { posts: r.posts, reach: r.reach, likes: r.likes, comments: r.comments, actual_reach: r.reach, completed_at: new Date() },
    status: 'in_progress',
  });
};

// Campaign brief shown to influencers — deliberately omits the client/tenant identity
// (tenantId/tenantType/tenantName), which is admin-only.
const campaignBrief = (c) => ({
  _id: c._id,
  title: c.title,
  description: c.description,
  mediaType: c.mediaType,
  platforms: c.platforms,
  assets: c.assets,
  referenceUrls: c.referenceUrls,
  budgetMax: c.budgetMax,
  offerType: c.offerType || 'auction',
  fixedAmount: c.fixedAmount || 0,
  targetReach: c.targetReach || 0,
  deadline: c.deadline,
  biddingStart: c.biddingStart,
  biddingEnd: c.biddingEnd,
  status: c.status,
  createdAt: c.createdAt,
});

const influencerPortalController = {
  // GET /api/influencer-portal/campaigns — open auctions (Published only).
  listOpenCampaigns: async (req, res) => {
    try {
      const campaigns = await InfluencerCampaign.find({ status: 'Published' }).sort({ createdAt: -1 }).lean();
      // Attach the caller's own bid (if any) so the UI can show "already bid".
      const myBids = await InfluencerBid.find({
        influencerId: req.influencer._id,
        campaignId: { $in: campaigns.map((c) => c._id) },
      }).lean();
      const bidByCampaign = new Map(myBids.map((b) => [String(b.campaignId), b]));
      const data = campaigns.map((c) => ({
        ...campaignBrief(c),
        myBid: bidByCampaign.get(String(c._id)) || null,
      }));
      res.json({ ok: true, campaigns: data });
    } catch (error) {
      console.error('[portal:listOpenCampaigns]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/campaigns/:id/bid
  placeBid: async (req, res) => {
    try {
      const { id } = req.params;
      const { amount, note, declaredFollowers, declaredLikes, declaredComments } = req.body;

      const campaign = await InfluencerCampaign.findById(id);
      if (!campaign || campaign.status !== 'Published') {
        return res.status(404).json({ message: 'Campaign is not open for bidding' });
      }
      if (campaign.offerType === 'fixed') {
        return res.status(400).json({ message: 'This is a fixed-price offer — use Accept instead of bidding' });
      }
      if (amount === undefined || Number(amount) < 0) {
        return res.status(400).json({ message: 'A valid bid amount is required' });
      }

      // Upsert: one bid per influencer per campaign (re-bidding updates the offer).
      const bid = await InfluencerBid.findOneAndUpdate(
        { campaignId: campaign._id, influencerId: req.influencer._id },
        {
          $set: {
            amount: Number(amount),
            note: note || '',
            declaredFollowers: Number(declaredFollowers) || 0,
            declaredLikes: Number(declaredLikes) || 0,
            declaredComments: Number(declaredComments) || 0,
            status: 'Active',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      // Send confirmation email
      await sendCampaignRegistrationEmail(req.influencer.email, req.influencer.name, campaign.title, campaign.offerType, amount);

      res.status(201).json({ ok: true, bid });
    } catch (error) {
      console.error('[portal:placeBid]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/campaigns/:id/accept — accept a FIXED-price offer.
  // No amount entered; the bid is recorded at the campaign's fixed payout and the
  // admin still chooses who to award. Declared stats are optional.
  acceptOffer: async (req, res) => {
    try {
      const { id } = req.params;
      const { note, declaredFollowers, declaredLikes, declaredComments } = req.body;
      const campaign = await InfluencerCampaign.findById(id);
      if (!campaign || campaign.status !== 'Published') {
        return res.status(404).json({ message: 'Campaign is not open' });
      }
      if (campaign.offerType !== 'fixed') {
        return res.status(400).json({ message: 'This is an auction — place a bid instead' });
      }
      const bid = await InfluencerBid.findOneAndUpdate(
        { campaignId: campaign._id, influencerId: req.influencer._id },
        {
          $set: {
            amount: Number(campaign.fixedAmount) || 0,
            note: note || 'Accepted fixed offer',
            declaredFollowers: Number(declaredFollowers) || 0,
            declaredLikes: Number(declaredLikes) || 0,
            declaredComments: Number(declaredComments) || 0,
            status: 'Active',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );

      // Send confirmation email
      await sendCampaignRegistrationEmail(req.influencer.email, req.influencer.name, campaign.title, campaign.offerType, campaign.fixedAmount || 0);

      res.status(201).json({ ok: true, bid });
    } catch (error) {
      console.error('[portal:acceptOffer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/influencer-portal/bids/:id — withdraw own active bid.
  withdrawBid: async (req, res) => {
    try {
      const bid = await InfluencerBid.findOne({ _id: req.params.id, influencerId: req.influencer._id });
      if (!bid) return res.status(404).json({ message: 'Bid not found' });
      if (bid.status === 'Awarded') {
        return res.status(400).json({ message: 'An awarded bid cannot be withdrawn' });
      }
      bid.status = 'Withdrawn';
      await bid.save();
      res.json({ ok: true });
    } catch (error) {
      console.error('[portal:withdrawBid]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/bids — caller's own bids.
  myBids: async (req, res) => {
    try {
      const bids = await InfluencerBid.find({ influencerId: req.influencer._id })
        .populate('campaignId', 'title status mediaType platforms')
        .sort({ createdAt: -1 })
        .lean();
      res.json({ ok: true, bids });
    } catch (error) {
      console.error('[portal:myBids]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/assignments — campaigns the caller won, with content.
  myAssignments: async (req, res) => {
    try {
      const assignments = await InfluencerAssignment.find({ influencerId: req.influencer._id })
        .populate('campaignId')
        .sort({ createdAt: -1 })
        .lean();
      const data = assignments.map((a) => ({
        _id: a._id,
        status: a.status,
        finalAmount: a.finalAmount,
        paymentStatus: a.paymentStatus || 'pending',
        paidAt: a.paidAt,
        notes: a.notes,
        createdAt: a.createdAt,
        campaign: a.campaignId ? campaignBrief(a.campaignId) : null,
      }));
      res.json({ ok: true, assignments: data });
    } catch (error) {
      console.error('[portal:myAssignments]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/assignments/:id/posts — log a post + manual metrics.
  submitPost: async (req, res) => {
    try {
      const assignment = await InfluencerAssignment.findOne({
        _id: req.params.id,
        influencerId: req.influencer._id,
      }).populate('campaignId');
      if (!assignment) return res.status(404).json({ message: 'Assignment not found' });

      const { platform, postUrl, caption, likes, comments, reach, postedAt } = req.body;
      const post = await InfluencerPost.create({
        assignmentId: assignment._id,
        campaignId: assignment.campaignId._id,
        influencerId: req.influencer._id,
        tenantId: assignment.tenantId || assignment.campaignId.tenantId,
        tenantType: assignment.tenantType || assignment.campaignId.tenantType,
        platform: platform || '',
        postUrl: postUrl || '',
        caption: caption || '',
        likes: Number(likes) || 0,
        comments: Number(comments) || 0,
        reach: Number(reach) || 0,
        postedAt: postedAt ? new Date(postedAt) : new Date(),
      });

      // First post moves the assignment to InProgress.
      if (assignment.status === 'Assigned') {
        assignment.status = 'InProgress';
        await assignment.save();
      }

      // If this campaign originated from a tenant viral request, push the updated
      // results back to the client's Saga app (best-effort, non-blocking).
      syncCampaignResults(assignment.campaignId).catch((e) => console.error('[submitPost:sync]', e.message));

      res.status(201).json({ ok: true, post });
    } catch (error) {
      console.error('[portal:submitPost]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/posts — caller's own posts.
  listMyPosts: async (req, res) => {
    try {
      const posts = await InfluencerPost.find({ influencerId: req.influencer._id })
        .populate('campaignId', 'title')
        .sort({ postedAt: -1 })
        .lean();
      res.json({ ok: true, posts });
    } catch (error) {
      console.error('[portal:listMyPosts]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/notifications — caller's feed + unread count.
  // Available to any logged-in influencer (even pending/rejected) so they see their
  // own approval/rejection notice; not gated behind requireApproved.
  listNotifications: async (req, res) => {
    try {
      const [notifications, unread] = await Promise.all([
        Notification.find({ influencerId: req.influencer._id }).sort({ createdAt: -1 }).limit(50).lean(),
        Notification.countDocuments({ influencerId: req.influencer._id, read: false }),
      ]);
      res.json({ ok: true, notifications, unread });
    } catch (error) {
      console.error('[portal:listNotifications]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-portal/notifications/:id/read
  markNotificationRead: async (req, res) => {
    try {
      await Notification.updateOne(
        { _id: req.params.id, influencerId: req.influencer._id },
        { $set: { read: true, readAt: new Date() } }
      );
      res.json({ ok: true });
    } catch (error) {
      console.error('[portal:markNotificationRead]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-portal/notifications/read-all
  markAllNotificationsRead: async (req, res) => {
    try {
      await Notification.updateMany(
        { influencerId: req.influencer._id, read: false },
        { $set: { read: true, readAt: new Date() } }
      );
      res.json({ ok: true });
    } catch (error) {
      console.error('[portal:markAllNotificationsRead]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/profile/upload-screenshot
  uploadAndOcrScreenshot: async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: 'No file uploaded' });
      }
      
      const ocrService = require('../services/ocrService');
      const filePath = req.file.path;
      const fileName = req.file.originalname;
      
      // Perform OCR and extraction
      const { platform, followerCount, engagementRate, avgImpressions, lastSyncDate, detectedText } = await ocrService.extractProfileDetails(filePath, fileName);
      
      // Return public URL path for frontend serving
      const screenshotUrl = `/uploads/influencer-proofs/${req.file.filename}`;
      
      res.json({
        ok: true,
        screenshotUrl,
        platform,
        followerCount,
        engagementRate,
        avgImpressions,
        lastSyncDate,
        detectedText
      });
    } catch (error) {
      console.error('[portal:uploadAndOcrScreenshot]', error.message);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = influencerPortalController;
