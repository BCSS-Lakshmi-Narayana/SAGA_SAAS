const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Influencer = require('../models/Influencer');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const InfluencerBid = require('../models/InfluencerBid');
const InfluencerAssignment = require('../models/InfluencerAssignment');
const InfluencerPost = require('../models/InfluencerPost');
const Notification = require('../models/Notification');
const AdminNotification = require('../models/AdminNotification');
const { publicInfluencer } = require('./influencerAuthController');
const { notifyInfluencer, notifyAllApproved } = require('../services/notificationService');
const { listLocationSuggestions } = require('../services/locationReference');
const { closeExpiredCampaigns } = require('../services/campaignClosureService');
const { expectedDeliverables } = require('../services/deliverables');
const uploadedFiles = require('../services/uploadedFiles');

const uploadDir = path.join(__dirname, '../../public/uploads/influencers');

const influencerAdminController = {
  // ── Reference data ────────────────────────────────────────────────────────
  // GET /api/influencer-admin/locations — suggestions for the Location field.
  listLocations: async (req, res) => {
    try {
      res.json({ ok: true, locations: await listLocationSuggestions() });
    } catch (error) {
      console.error('[admin:listLocations]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/influencers/proof-upload  (multipart, field "file")
  // Stores a social-handle follower-count proof screenshot and returns its public
  // URL, which the caller saves on the handle as `screenshotUrl`.
  uploadProofScreenshot: async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'No file uploaded' });
      const url = await uploadedFiles.offload(
        'influencer_proofs', req.file, `/uploads/influencer-proofs/${req.file.filename}`
      );
      res.json({ ok: true, url, originalName: req.file.originalname || '' });
    } catch (error) {
      console.error('[admin:uploadProofScreenshot]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Influencer roster + onboarding approval ──────────────────────────────
  // GET /api/influencer-admin/influencers?status=
  listInfluencers: async (req, res) => {
    try {
      const filter = {};
      if (req.query.status) filter.status = req.query.status;
      const influencers = await Influencer.find(filter)
        .select('-passwordHash') // never ship credential material to the admin UI
        .sort({ createdAt: -1 })
        .lean({ virtuals: true });

      // How many campaigns each one has been awarded, so the roster can offer the
      // campaign history only to creators who actually have one.
      const counts = await InfluencerAssignment.aggregate([
        { $match: { influencerId: { $in: influencers.map((i) => i._id) } } },
        { $group: { _id: '$influencerId', n: { $sum: 1 } } },
      ]);
      const countMap = new Map(counts.map((c) => [String(c._id), c.n]));

      res.json({
        ok: true,
        influencers: influencers.map((i) => ({ ...i, campaignCount: countMap.get(String(i._id)) || 0 })),
      });
    } catch (error) {
      console.error('[admin:listInfluencers]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-admin/influencers/:id/campaigns
  // Every campaign this creator was awarded, with the winning bid, the posts they
  // logged against it and the timestamps the progress history is drawn from.
  listInfluencerCampaigns: async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(404).json({ message: 'Influencer not found' });
      }
      const influencer = await Influencer.findById(req.params.id).select('name email status').lean();
      if (!influencer) return res.status(404).json({ message: 'Influencer not found' });

      const [assignments, posts, bids] = await Promise.all([
        InfluencerAssignment.find({ influencerId: influencer._id })
          .populate('campaignId')
          .populate('bidId', 'amount declaredFollowers note createdAt')
          .sort({ createdAt: -1 })
          .lean(),
        InfluencerPost.find({ influencerId: influencer._id }).sort({ postedAt: 1 }).lean(),
        InfluencerBid.find({ influencerId: influencer._id }).select('campaignId amount status createdAt').lean(),
      ]);

      const bidMap = new Map(bids.map((b) => [String(b.campaignId), b]));

      const history = assignments.map((a) => {
        const campaign = a.campaignId || null;
        const mine = posts.filter((p) => String(p.assignmentId) === String(a._id));
        return {
          ...a,
          campaignId: campaign?._id || a.campaignId,
          campaign,
          // The populated award; fall back to the bid row when the assignment was
          // created without one (fixed-price offers accepted straight off).
          bid: a.bidId || bidMap.get(String(campaign?._id)) || null,
          bidId: a.bidId?._id || a.bidId,
          posts: mine,
          expected: expectedDeliverables(campaign),
          totals: mine.reduce(
            (t, p) => ({
              reach: t.reach + (p.reach || 0),
              likes: t.likes + (p.likes || 0),
              comments: t.comments + (p.comments || 0),
            }),
            { reach: 0, likes: 0, comments: 0 }
          ),
        };
      });

      res.json({
        ok: true,
        influencer,
        assignments: history,
        // Bids that never became an assignment — useful context on a creator's
        // track record, and the reason a roster count can differ from bid volume.
        unawardedBids: bids.filter((b) => b.status !== 'Awarded').length,
      });
    } catch (error) {
      console.error('[admin:listInfluencerCampaigns]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/influencers/:id/approve
  approveInfluencer: async (req, res) => {
    try {
      const inf = await Influencer.findById(req.params.id);
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });
      inf.status = 'approved';
      inf.rejectionReason = '';
      await inf.save();
      await notifyInfluencer(inf._id, {
        type: 'approval',
        title: 'Your account is approved 🎉',
        body: 'You can now view auctions, place bids and submit posts.',
        link: '/influencer/auctions',
      });
      res.json({ ok: true, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[admin:approveInfluencer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/influencers/:id/reject  { reason }
  rejectInfluencer: async (req, res) => {
    try {
      const inf = await Influencer.findById(req.params.id);
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });
      inf.status = 'rejected';
      inf.rejectionReason = req.body.reason || '';
      await inf.save();
      await notifyInfluencer(inf._id, {
        type: 'rejection',
        title: 'Onboarding update',
        body: inf.rejectionReason
          ? `Your application needs changes: ${inf.rejectionReason}`
          : 'Your application needs changes. Please update your profile and resubmit.',
        link: '/influencer/dashboard',
      });
      res.json({ ok: true, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[admin:rejectInfluencer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/influencers  (admin creates an influencer directly)
  createInfluencer: async (req, res) => {
    try {
      const { email, password, name, phone, niche, location, bio, socialHandles, status } = req.body;
      if (!email || !password) {
        return res.status(400).json({ message: 'Email and password are required' });
      }
      const normEmail = String(email).toLowerCase().trim();
      if (await Influencer.findOne({ email: normEmail })) {
        return res.status(409).json({ message: 'An influencer with this email already exists' });
      }
      const passwordHash = await bcrypt.hash(password, 10);
      const influencer = await Influencer.create({
        email: normEmail,
        passwordHash,
        name: name || '',
        phone: phone || '',
        niche: niche || '',
        location: location || '',
        bio: bio || '',
        socialHandles: Array.isArray(socialHandles) ? socialHandles : [],
        // Admin-created accounts default to approved so they can be used immediately.
        status: ['incomplete', 'pending', 'approved', 'rejected'].includes(status) ? status : 'approved',
      });
      res.status(201).json({ ok: true, influencer: publicInfluencer(influencer) });
    } catch (error) {
      console.error('[admin:createInfluencer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/influencers/:id  (edit profile / status / optional password)
  updateInfluencer: async (req, res) => {
    try {
      const inf = await Influencer.findById(req.params.id);
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });

      const { name, phone, niche, location, bio, socialHandles, status, password, email } = req.body;
      if (email && String(email).toLowerCase().trim() !== inf.email) {
        const normEmail = String(email).toLowerCase().trim();
        if (await Influencer.findOne({ email: normEmail, _id: { $ne: inf._id } })) {
          return res.status(409).json({ message: 'Another influencer already uses this email' });
        }
        inf.email = normEmail;
      }
      ['name', 'phone', 'niche', 'location', 'bio'].forEach((f) => {
        if (req.body[f] !== undefined) inf[f] = req.body[f];
      });
      if (Array.isArray(socialHandles)) inf.socialHandles = socialHandles;
      if (status && ['incomplete', 'pending', 'approved', 'rejected'].includes(status)) inf.status = status;
      if (password) inf.passwordHash = await bcrypt.hash(password, 10);

      await inf.save();
      res.json({ ok: true, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[admin:updateInfluencer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/influencer-admin/influencers/:id  (and all their bids/assignments/posts/notifications)
  deleteInfluencer: async (req, res) => {
    try {
      const inf = await Influencer.findById(req.params.id);
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });
      await Promise.all([
        InfluencerBid.deleteMany({ influencerId: inf._id }),
        InfluencerAssignment.deleteMany({ influencerId: inf._id }),
        InfluencerPost.deleteMany({ influencerId: inf._id }),
        Notification.deleteMany({ influencerId: inf._id }),
      ]);
      await inf.deleteOne();
      res.json({ ok: true });
    } catch (error) {
      console.error('[admin:deleteInfluencer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Super-admin notification feed (the header bell) ───────────────────────
  // GET /api/influencer-admin/notifications
  listAdminNotifications: async (req, res) => {
    try {
      const [notifications, unread] = await Promise.all([
        AdminNotification.find({}).sort({ createdAt: -1 }).limit(30).lean(),
        AdminNotification.countDocuments({ read: false }),
      ]);
      res.json({ ok: true, notifications, unread });
    } catch (error) {
      console.error('[admin:listAdminNotifications]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/notifications/read-all
  markAllAdminNotificationsRead: async (req, res) => {
    try {
      await AdminNotification.updateMany({ read: false }, { $set: { read: true, readAt: new Date() } });
      res.json({ ok: true });
    } catch (error) {
      console.error('[admin:markAllAdminNotificationsRead]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/notifications/:id/read
  markAdminNotificationRead: async (req, res) => {
    try {
      await AdminNotification.updateOne({ _id: req.params.id }, { $set: { read: true, readAt: new Date() } });
      res.json({ ok: true });
    } catch (error) {
      console.error('[admin:markAdminNotificationRead]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Verification documents (uploaded by the influencer, reviewed here) ────
  // GET /api/influencer-admin/influencers/:id/documents
  listInfluencerDocuments: async (req, res) => {
    try {
      const inf = await Influencer.findById(req.params.id).select('name email status verificationDocuments').lean();
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });
      res.json({
        ok: true,
        influencer: { _id: inf._id, name: inf.name, email: inf.email, status: inf.status },
        documents: inf.verificationDocuments || [],
      });
    } catch (error) {
      console.error('[admin:listInfluencerDocuments]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/influencers/:id/documents/:docId  { status, reviewNote }
  // Sets the review outcome on one document and tells the influencer about it.
  reviewInfluencerDocument: async (req, res) => {
    try {
      const { status, reviewNote } = req.body;
      const allowed = ['Pending Review', 'Verified', 'Rejected'];
      if (!allowed.includes(status)) {
        return res.status(400).json({ message: `Status must be one of: ${allowed.join(', ')}` });
      }

      const inf = await Influencer.findById(req.params.id);
      if (!inf) return res.status(404).json({ message: 'Influencer not found' });

      const doc = (inf.verificationDocuments || []).find((d) => String(d.id) === String(req.params.docId));
      if (!doc) return res.status(404).json({ message: 'Document not found' });

      const changed = doc.status !== status;
      doc.status = status;
      doc.reviewNote = status === 'Rejected' ? (reviewNote || '') : '';
      doc.reviewedAt = status === 'Pending Review' ? undefined : new Date();
      await inf.save();

      // Only ping the influencer when the outcome actually changed.
      if (changed && status !== 'Pending Review') {
        const verified = status === 'Verified';
        await notifyInfluencer(inf._id, {
          type: verified ? 'approval' : 'rejection',
          title: verified ? `${doc.name} verified ✅` : `${doc.name} needs attention`,
          body: verified
            ? `Your ${doc.name} has been verified by the platform team.`
            : `Your ${doc.name} was rejected${doc.reviewNote ? `: ${doc.reviewNote}` : ''}. Please upload a clearer copy.`,
          link: '/influencer/profile',
        });
      }

      res.json({ ok: true, documents: inf.verificationDocuments });
    } catch (error) {
      console.error('[admin:reviewInfluencerDocument]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Campaigns (auctions) ──────────────────────────────────────────────────
  // GET /api/influencer-admin/campaigns?tenantId=&tenantType=&status=
  listCampaigns: async (req, res) => {
    try {
      const filter = {};
      if (req.query.tenantId) filter.tenantId = req.query.tenantId;
      if (req.query.tenantType) filter.tenantType = req.query.tenantType;
      if (req.query.status) filter.status = req.query.status;
      const campaigns = await InfluencerCampaign.find(filter).sort({ createdAt: -1 }).lean();
      // Attach bid + assignment counts for the list view.
      const ids = campaigns.map((c) => c._id);
      const [bidCounts, assignCounts] = await Promise.all([
        InfluencerBid.aggregate([{ $match: { campaignId: { $in: ids } } }, { $group: { _id: '$campaignId', n: { $sum: 1 } } }]),
        InfluencerAssignment.aggregate([{ $match: { campaignId: { $in: ids } } }, { $group: { _id: '$campaignId', n: { $sum: 1 } } }]),
      ]);
      const bidMap = new Map(bidCounts.map((x) => [String(x._id), x.n]));
      const assignMap = new Map(assignCounts.map((x) => [String(x._id), x.n]));
      const data = campaigns.map((c) => ({
        ...c,
        bidCount: bidMap.get(String(c._id)) || 0,
        assignmentCount: assignMap.get(String(c._id)) || 0,
      }));
      res.json({ ok: true, campaigns: data });
    } catch (error) {
      console.error('[admin:listCampaigns]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-admin/campaigns/:id
  // Everything the campaign detail view needs in one call: the campaign itself,
  // who was awarded it (with the contact details and the winning bid), every bid
  // received, and the posts logged against it — which is what the delivery
  // progress is derived from, exactly as the influencer's own workspace does it.
  getCampaign: async (req, res) => {
    try {
      // A non-ObjectId would throw a CastError and surface as a 500 — it's just a
      // bad URL, so answer it the same way a missing campaign is answered.
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(404).json({ message: 'Campaign not found' });
      }
      const campaign = await InfluencerCampaign.findById(req.params.id).lean();
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });

      const [assignments, bids, posts] = await Promise.all([
        InfluencerAssignment.find({ campaignId: campaign._id })
          .populate('influencerId', 'name email phone niche location bio socialHandles status')
          .populate('bidId', 'amount declaredFollowers declaredLikes declaredComments note timeline portfolio similarCampaigns createdAt')
          .sort({ createdAt: 1 })
          .lean(),
        InfluencerBid.find({ campaignId: campaign._id })
          .populate('influencerId', 'name email niche location')
          .sort({ createdAt: -1 })
          .lean(),
        InfluencerPost.find({ campaignId: campaign._id })
          .populate('influencerId', 'name email')
          .sort({ postedAt: -1 })
          .lean(),
      ]);

      // Flatten the populated refs into the shape the portal already renders, so
      // both sides read `influencer` / `bid` rather than an overloaded id field.
      const awarded = assignments.map((a) => ({
        ...a,
        influencer: a.influencerId || null,
        influencerId: a.influencerId?._id || a.influencerId,
        bid: a.bidId || null,
        bidId: a.bidId?._id || a.bidId,
      }));

      const delivered = posts.reduce(
        (t, p) => ({
          posts: t.posts + 1,
          reach: t.reach + (p.reach || 0),
          likes: t.likes + (p.likes || 0),
          comments: t.comments + (p.comments || 0),
        }),
        { posts: 0, reach: 0, likes: 0, comments: 0 }
      );

      res.json({ ok: true, campaign, assignments: awarded, bids, posts, delivered });
    } catch (error) {
      console.error('[admin:getCampaign]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/campaigns
  createCampaign: async (req, res) => {
    try {
      const { tenantId, tenantType, tenantName, title, description, mediaType, platforms,
        referenceUrls, budgetMax, deliverablesCount, deadline, biddingStart, biddingEnd,
        offerType, fixedAmount, targetReach } = req.body;

      if (!tenantId || !['political', 'state', 'police'].includes(tenantType)) {
        return res.status(400).json({ message: 'A valid client tenant (tenantId + tenantType) is required' });
      }
      if (!title) return res.status(400).json({ message: 'Title is required' });
      // A campaign with no platform cannot be delivered or measured: deliverables fall back
  // to one post per platform, the creator is never told where to post, and nothing can be
  // matched or counted against it. Refuse it rather than publish an unworkable auction.
      const platformList = (Array.isArray(platforms) ? platforms : []).filter(Boolean);
      if (!platformList.length) return res.status(400).json({ message: 'At least one platform is required' });

      const campaign = await InfluencerCampaign.create({
        tenantId,
        tenantType,
        tenantName: tenantName || '',
        title,
        description: description || '',
        mediaType: mediaType || 'topic',
        platforms: platformList,
        referenceUrls: Array.isArray(referenceUrls) ? referenceUrls : [],
        budgetMax: Number(budgetMax) || 0,
        deliverablesCount: Math.max(0, Number(deliverablesCount) || 0),
        deadline: deadline ? new Date(deadline) : undefined,
        biddingStart: biddingStart ? new Date(biddingStart) : undefined,
        biddingEnd: biddingEnd ? new Date(biddingEnd) : undefined,
        offerType: offerType === 'fixed' ? 'fixed' : 'auction',
        fixedAmount: Number(fixedAmount) || 0,
        targetReach: Number(targetReach) || 0,
        status: 'Draft',
        createdBy: req.superAdmin?.id || '',
      });
      res.status(201).json({ ok: true, campaign });
    } catch (error) {
      console.error('[admin:createCampaign]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/campaigns/:id
  updateCampaign: async (req, res) => {
    try {
      const campaign = await InfluencerCampaign.findById(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });

      const fields = ['tenantId', 'tenantType', 'tenantName', 'title', 'description', 'mediaType'];
      fields.forEach((f) => { if (req.body[f] !== undefined) campaign[f] = req.body[f]; });
      if (Array.isArray(req.body.platforms)) campaign.platforms = req.body.platforms;
      if (Array.isArray(req.body.referenceUrls)) campaign.referenceUrls = req.body.referenceUrls;
      if (req.body.budgetMax !== undefined) campaign.budgetMax = Number(req.body.budgetMax) || 0;
      if (req.body.deliverablesCount !== undefined) {
        campaign.deliverablesCount = Math.max(0, Number(req.body.deliverablesCount) || 0);
      }
      if (req.body.deadline !== undefined) campaign.deadline = req.body.deadline ? new Date(req.body.deadline) : undefined;
      if (req.body.biddingStart !== undefined) campaign.biddingStart = req.body.biddingStart ? new Date(req.body.biddingStart) : undefined;
      if (req.body.biddingEnd !== undefined) campaign.biddingEnd = req.body.biddingEnd ? new Date(req.body.biddingEnd) : undefined;

      await campaign.save();
      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[admin:updateCampaign]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/campaigns/:id/assets  (multipart, field "files")
  // Appends uploaded content (image/video) the influencers should trend.
  uploadCampaignAssets: async (req, res) => {
    try {
      const campaign = await InfluencerCampaign.findById(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });

      const files = req.files || (req.file ? [req.file] : []);
      if (!files.length) return res.status(400).json({ message: 'No files uploaded' });

      await uploadedFiles.offloadMany('influencer_media', files, (f) => `/uploads/influencers/${f.filename}`);
      const assets = files.map((f) => ({
        url: `/uploads/influencers/${f.filename}`,
        type: f.mimetype?.startsWith('video') ? 'video' : f.mimetype?.startsWith('image') ? 'image' : 'file',
        originalName: f.originalname || '',
      }));
      campaign.assets.push(...assets);
      await campaign.save();
      res.json({ ok: true, assets: campaign.assets });
    } catch (error) {
      console.error('[admin:uploadCampaignAssets]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/influencer-admin/campaigns/:id/assets  { url }
  // Removes one uploaded asset from the campaign and deletes the file from disk.
  removeCampaignAsset: async (req, res) => {
    try {
      const { url } = req.body;
      if (!url) return res.status(400).json({ message: 'Asset url is required' });
      const campaign = await InfluencerCampaign.findById(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });

      const before = campaign.assets.length;
      campaign.assets = campaign.assets.filter((a) => a.url !== url);
      if (campaign.assets.length === before) {
        return res.status(404).json({ message: 'Asset not found on this campaign' });
      }
      await campaign.save();

      // Best-effort cleanup of both copies — the file on this server, and the
      // object in the bucket if this module has been moved to S3.
      try {
        const filename = path.basename(url);
        if (url.startsWith('/uploads/influencers/')) {
          const filePath = path.join(uploadDir, filename);
          if (filePath.startsWith(uploadDir) && fs.existsSync(filePath)) fs.unlinkSync(filePath);
        }
        await uploadedFiles.remove(url);
      } catch (e) { console.error('[admin:removeCampaignAsset:unlink]', e.message); }

      res.json({ ok: true, assets: campaign.assets });
    } catch (error) {
      console.error('[admin:removeCampaignAsset]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/campaigns/close-expired
  // Runs the automatic closure sweep on demand (it also runs on a schedule), so an
  // admin never has to wait for the next tick to tidy up expired campaigns.
  closeExpiredCampaigns: async (req, res) => {
    try {
      const result = await closeExpiredCampaigns();
      res.json({ ok: true, ...result });
    } catch (error) {
      console.error('[admin:closeExpiredCampaigns]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/campaigns/:id/publish  (opens the auction)
  publishCampaign: async (req, res) => {
    try {
      const campaign = await InfluencerCampaign.findById(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      const wasPublished = campaign.status === 'Published';
      campaign.status = 'Published';
      if (!campaign.biddingStart) campaign.biddingStart = new Date();
      await campaign.save();
      // Fan the new offer out to every approved influencer (only on first publish).
      if (!wasPublished) {
        await notifyAllApproved({
          type: 'auction',
          title: 'New auction available',
          body: `“${campaign.title}” is open for bidding.`,
          link: '/influencer/auctions',
          campaignId: campaign._id,
        });
      }
      res.json({ ok: true, campaign });
    } catch (error) {
      console.error('[admin:publishCampaign]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/influencer-admin/campaigns/:id  (and its bids/assignments/posts)
  deleteCampaign: async (req, res) => {
    try {
      const campaign = await InfluencerCampaign.findById(req.params.id);
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });
      await Promise.all([
        InfluencerBid.deleteMany({ campaignId: campaign._id }),
        InfluencerAssignment.deleteMany({ campaignId: campaign._id }),
        InfluencerPost.deleteMany({ campaignId: campaign._id }),
      ]);
      await campaign.deleteOne();
      res.json({ ok: true });
    } catch (error) {
      console.error('[admin:deleteCampaign]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Bids (admin-only visibility, including declared stats) ────────────────
  // GET /api/influencer-admin/campaigns/:id/bids
  listBids: async (req, res) => {
    try {
      const bids = await InfluencerBid.find({ campaignId: req.params.id })
        .populate('influencerId', 'name email niche location socialHandles status')
        .sort({ amount: 1 })
        .lean({ virtuals: true });
      res.json({ ok: true, bids });
    } catch (error) {
      console.error('[admin:listBids]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-admin/bids/:bidId/award  → create assignment, flip statuses
  awardBid: async (req, res) => {
    try {
      const bid = await InfluencerBid.findById(req.params.bidId).populate('campaignId');
      if (!bid) return res.status(404).json({ message: 'Bid not found' });
      const campaign = bid.campaignId;
      if (!campaign) return res.status(404).json({ message: 'Campaign not found' });

      // Create (or reuse) the assignment for this winner.
      const assignment = await InfluencerAssignment.findOneAndUpdate(
        { campaignId: campaign._id, influencerId: bid.influencerId },
        {
          $set: {
            bidId: bid._id,
            tenantId: campaign.tenantId,
            tenantType: campaign.tenantType,
            finalAmount: req.body.finalAmount !== undefined ? Number(req.body.finalAmount) : bid.amount,
            status: 'Assigned',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );

      bid.status = 'Awarded';
      await bid.save();

      // Track the winner on the campaign and mark it Awarded.
      if (!campaign.awardedBidIds.some((id) => String(id) === String(bid._id))) {
        campaign.awardedBidIds.push(bid._id);
      }
      if (!campaign.awardedInfluencerIds.some((id) => String(id) === String(bid.influencerId))) {
        campaign.awardedInfluencerIds.push(bid.influencerId);
      }
      if (campaign.status === 'Published') campaign.status = 'Awarded';
      await campaign.save();

      await notifyInfluencer(bid.influencerId, {
        type: 'award',
        title: 'You won an auction 🏆',
        body: `You've been assigned “${campaign.title}”. Open it to get the content and post.`,
        link: '/influencer/assignments',
        campaignId: campaign._id,
      });

      res.json({ ok: true, assignment });
    } catch (error) {
      console.error('[admin:awardBid]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Assignments ───────────────────────────────────────────────────────────
  // GET /api/influencer-admin/assignments?tenantId=&campaignId=
  listAssignments: async (req, res) => {
    try {
      const filter = {};
      if (req.query.tenantId) filter.tenantId = req.query.tenantId;
      if (req.query.campaignId) filter.campaignId = req.query.campaignId;
      const assignments = await InfluencerAssignment.find(filter)
        .populate('campaignId', 'title tenantName tenantType status mediaType')
        .populate('influencerId', 'name email niche')
        .sort({ createdAt: -1 })
        .lean();
      res.json({ ok: true, assignments });
    } catch (error) {
      console.error('[admin:listAssignments]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-admin/assignments/:id  { status?, notes? }
  updateAssignment: async (req, res) => {
    try {
      const assignment = await InfluencerAssignment.findById(req.params.id);
      if (!assignment) return res.status(404).json({ message: 'Assignment not found' });
      if (req.body.status && ['Assigned', 'InProgress', 'Completed'].includes(req.body.status)) {
        assignment.status = req.body.status;
      }
      if (req.body.paymentStatus && ['pending', 'paid'].includes(req.body.paymentStatus)) {
        assignment.paymentStatus = req.body.paymentStatus;
        assignment.paidAt = req.body.paymentStatus === 'paid' ? new Date() : undefined;
      }
      if (req.body.notes !== undefined) assignment.notes = req.body.notes;
      await assignment.save();
      res.json({ ok: true, assignment });
    } catch (error) {
      console.error('[admin:updateAssignment]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // ── Posts + analytics ─────────────────────────────────────────────────────
  // GET /api/influencer-admin/posts?tenantId=&tenantType=&campaignId=&platform=
  listPosts: async (req, res) => {
    try {
      const filter = {};
      ['tenantId', 'tenantType', 'campaignId', 'platform'].forEach((f) => {
        if (req.query[f]) filter[f] = req.query[f];
      });
      const posts = await InfluencerPost.find(filter)
        .populate('campaignId', 'title tenantName tenantType')
        .populate('influencerId', 'name email')
        .sort({ postedAt: -1 })
        .lean();
      res.json({ ok: true, posts });
    } catch (error) {
      console.error('[admin:listPosts]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-admin/analytics?tenantId=&tenantType=
  // Per-client / per-platform / per-campaign rollups (post count + reach + likes + comments).
  analytics: async (req, res) => {
    try {
      const match = {};
      if (req.query.tenantId) match.tenantId = req.query.tenantId;
      if (req.query.tenantType) match.tenantType = req.query.tenantType;

      const sums = {
        posts: { $sum: 1 },
        reach: { $sum: '$reach' },
        likes: { $sum: '$likes' },
        comments: { $sum: '$comments' },
      };

      const [totals, byTenant, byPlatform, byCampaign] = await Promise.all([
        InfluencerPost.aggregate([{ $match: match }, { $group: { _id: null, ...sums } }]),
        InfluencerPost.aggregate([
          { $match: match },
          { $group: { _id: { tenantId: '$tenantId', tenantType: '$tenantType' }, ...sums } },
          { $sort: { reach: -1 } },
        ]),
        InfluencerPost.aggregate([
          { $match: match },
          { $group: { _id: '$platform', ...sums } },
          { $sort: { reach: -1 } },
        ]),
        InfluencerPost.aggregate([
          { $match: match },
          { $group: { _id: '$campaignId', ...sums } },
          { $sort: { reach: -1 } },
          { $limit: 50 },
        ]),
      ]);

      // Resolve campaign titles for the byCampaign rollup.
      const campaignIds = byCampaign.map((x) => x._id).filter(Boolean);
      const campaigns = await InfluencerCampaign.find({ _id: { $in: campaignIds } })
        .select('title tenantName tenantType')
        .lean();
      const titleMap = new Map(campaigns.map((c) => [String(c._id), c]));
      const byCampaignNamed = byCampaign.map((x) => ({
        campaignId: x._id,
        title: titleMap.get(String(x._id))?.title || '(deleted campaign)',
        tenantName: titleMap.get(String(x._id))?.tenantName || '',
        tenantType: titleMap.get(String(x._id))?.tenantType || '',
        posts: x.posts, reach: x.reach, likes: x.likes, comments: x.comments,
      }));

      res.json({
        ok: true,
        totals: totals[0] || { posts: 0, reach: 0, likes: 0, comments: 0 },
        byTenant: byTenant.map((x) => ({
          tenantId: x._id.tenantId, tenantType: x._id.tenantType,
          posts: x.posts, reach: x.reach, likes: x.likes, comments: x.comments,
        })),
        byPlatform: byPlatform.map((x) => ({
          platform: x._id || '(unknown)', posts: x.posts, reach: x.reach, likes: x.likes, comments: x.comments,
        })),
        byCampaign: byCampaignNamed,
      });
    } catch (error) {
      console.error('[admin:analytics]', error.message);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = influencerAdminController;
