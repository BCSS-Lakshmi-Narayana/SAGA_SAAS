const path = require('path');
const fs = require('fs');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const InfluencerBid = require('../models/InfluencerBid');
const InfluencerAssignment = require('../models/InfluencerAssignment');
const InfluencerPost = require('../models/InfluencerPost');
const Notification = require('../models/Notification');
const { publicInfluencer } = require('./influencerAuthController');
const { pushViralResults } = require('../services/sagaSync');
const { notifyAdmins } = require('../services/notificationService');
const { isBiddingClosed } = require('../services/campaignClosureService');
const { listLocationSuggestions } = require('../services/locationReference');
const { expectedDeliverables } = require('../services/deliverables');
const uploadedFiles = require('../services/uploadedFiles');

const docsDir = path.join(__dirname, '../../public/uploads/influencer-docs');

// Free-text proposal fields, trimmed and capped. Bounded because these are stored
// verbatim and rendered straight into the admin's bid list.
const PROPOSAL_LIMITS = { note: 2000, timeline: 300, portfolio: 500, similarCampaigns: 500 };
const proposalText = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

// The three fields beyond the pitch, applied only when the caller actually sent them
// so a partial update never blanks what it did not touch.
const proposalPatch = (body) => {
  const patch = {};
  ['timeline', 'portfolio', 'similarCampaigns'].forEach((k) => {
    if (body[k] !== undefined) patch[k] = proposalText(body[k], PROPOSAL_LIMITS[k]);
  });
  return patch;
};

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

// Icon key the portal uses to render a document row, derived from its name.
const documentIconType = (name = '') => {
  if (/\b(id|identity|aadhaar|passport|licence|license)\b/i.test(name)) return 'id-card';
  if (/\b(bank|passbook|cheque|ifsc)\b/i.test(name)) return 'landmark';
  if (/\b(address|bill|utility|rent)\b/i.test(name)) return 'map-pin';
  return 'file-text';
};

// Best-effort cleanup — only ever touches files inside our own docs folder, and
// the bucket copy too when this module has been moved to S3. Removing one and
// not the other would leave an identity document sitting in storage that nothing
// in the app can see or delete.
const removeDocumentFile = async (url) => {
  try {
    if (!url || !url.startsWith('/uploads/influencer-docs/')) return;
    const filePath = path.join(docsDir, path.basename(url));
    if (filePath.startsWith(docsDir) && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    await uploadedFiles.remove(url);
  } catch (e) {
    console.error('[portal:removeDocumentFile]', e.message);
  }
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
  // The copy the awarded creator is contracted to publish — part of the brief, not
  // the client's identity, and myAssignments() serves the same shape.
  caption: c.caption || '',
  hashtags: c.hashtags || [],
  // Per-platform overrides of the above: the client may brief each platform differently,
  // and the creator has to know which brief applies where. Brief material, not client
  // identity — safe to send.
  platformContent: c.platformContent || [],
  referenceUrls: c.referenceUrls,
  budgetMax: c.budgetMax,
  // Explicit scope when the admin set one; the UI falls back to platform count.
  deliverablesCount: c.deliverablesCount || 0,
  offerType: c.offerType || 'auction',
  fixedAmount: c.fixedAmount || 0,
  targetReach: c.targetReach || 0,
  deadline: c.deadline,
  biddingStart: c.biddingStart,
  biddingEnd: c.biddingEnd,
  status: c.status,
  // Whether the campaign still accepts bids right now — the Auctions page needs
  // this between closure sweeps, when a campaign is Published but already past
  // its window.
  biddingClosed: isBiddingClosed(c),
  closedAt: c.closedAt,
  closureReason: c.closureReason,
  createdAt: c.createdAt,
});

const influencerPortalController = {
  // GET /api/influencer-portal/locations — suggestions for the profile Location
  // field. Open to any logged-in influencer (a profile is completed *before*
  // approval, so this must not sit behind requireApproved).
  listLocations: async (req, res) => {
    try {
      res.json({ ok: true, locations: await listLocationSuggestions() });
    } catch (error) {
      console.error('[portal:listLocations]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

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
      // The scheduled sweep closes expired campaigns, but a bid can land between
      // ticks — the window is authoritative, not the last sweep.
      if (isBiddingClosed(campaign)) {
        return res.status(400).json({ message: 'Bidding on this campaign has closed' });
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
            note: proposalText(note, PROPOSAL_LIMITS.note),
            // Re-bidding replaces the whole proposal, so unsent fields are cleared
            // rather than left over from the previous attempt.
            timeline: proposalText(req.body.timeline, PROPOSAL_LIMITS.timeline),
            portfolio: proposalText(req.body.portfolio, PROPOSAL_LIMITS.portfolio),
            similarCampaigns: proposalText(req.body.similarCampaigns, PROPOSAL_LIMITS.similarCampaigns),
            declaredFollowers: Number(declaredFollowers) || 0,
            declaredLikes: Number(declaredLikes) || 0,
            declaredComments: Number(declaredComments) || 0,
            status: 'Active',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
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
      if (isBiddingClosed(campaign)) {
        return res.status(400).json({ message: 'This offer has closed' });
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
      res.status(201).json({ ok: true, bid });
    } catch (error) {
      console.error('[portal:acceptOffer]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-portal/bids/:id — revise own bid while it is still Active.
  updateBid: async (req, res) => {
    try {
      const bid = await InfluencerBid.findOne({ _id: req.params.id, influencerId: req.influencer._id });
      if (!bid) return res.status(404).json({ message: 'Bid not found' });
      if (bid.status !== 'Active') {
        return res.status(400).json({ message: `A bid that is ${bid.status.toLowerCase()} can no longer be edited` });
      }

      const { amount, note, declaredFollowers, declaredLikes, declaredComments } = req.body;
      if (amount !== undefined) {
        if (Number.isNaN(Number(amount)) || Number(amount) <= 0) {
          return res.status(400).json({ message: 'A valid bid amount is required' });
        }
        // A fixed-price offer is accepted at the published payout — it is not negotiable.
        const campaign = await InfluencerCampaign.findById(bid.campaignId).lean();
        if (campaign?.offerType === 'fixed') {
          return res.status(400).json({ message: 'This is a fixed-price offer — the amount cannot be changed' });
        }
        bid.amount = Number(amount);
      }
      if (note !== undefined) bid.note = proposalText(note, PROPOSAL_LIMITS.note);
      Object.assign(bid, proposalPatch(req.body));
      if (declaredFollowers !== undefined) bid.declaredFollowers = Number(declaredFollowers) || 0;
      if (declaredLikes !== undefined) bid.declaredLikes = Number(declaredLikes) || 0;
      if (declaredComments !== undefined) bid.declaredComments = Number(declaredComments) || 0;

      await bid.save();
      res.json({ ok: true, bid });
    } catch (error) {
      console.error('[portal:updateBid]', error.message);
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

  // GET /api/influencer-portal/bids — caller's own bids, each with the campaign
  // brief it was placed on (the listing shows the campaign name, not just an id).
  myBids: async (req, res) => {
    try {
      const bids = await InfluencerBid.find({ influencerId: req.influencer._id })
        .populate('campaignId')
        .sort({ createdAt: -1 })
        .lean();
      const data = bids.map((b) => ({
        ...b,
        campaignId: b.campaignId?._id || b.campaignId || null,
        campaign: b.campaignId ? campaignBrief(b.campaignId) : null,
      }));
      res.json({ ok: true, bids: data });
    } catch (error) {
      console.error('[portal:myBids]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/assignments — campaigns the caller won, with the
  // full campaign brief and the winning bid so the detail view can render the
  // agreed amount and the original pitch.
  myAssignments: async (req, res) => {
    try {
      const assignments = await InfluencerAssignment.find({ influencerId: req.influencer._id })
        .populate('campaignId')
        .populate('bidId', 'amount note timeline portfolio similarCampaigns declaredFollowers declaredLikes declaredComments status')
        .sort({ createdAt: -1 })
        .lean();
      const data = assignments.map((a) => ({
        _id: a._id,
        status: a.status,
        finalAmount: a.finalAmount,
        paymentStatus: a.paymentStatus || 'pending',
        paidAt: a.paidAt,
        completedAt: a.completedAt,
        notes: a.notes,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        bid: a.bidId || null,
        campaign: a.campaignId ? campaignBrief(a.campaignId) : null,
      }));
      res.json({ ok: true, assignments: data });
    } catch (error) {
      console.error('[portal:myAssignments]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/assignments/:id/posts — log a post + manual metrics.
  // POST /assignments/:id/posts/extract-metrics  (multipart 'file' = screenshot)
  // Runs PaddleOCR on the uploaded screenshot and returns the numbers it read so the
  // client can pre-fill the log-post form. Never hard-fails on OCR being offline.
  extractPostMetrics: async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'No screenshot uploaded' });
      // Confirm the assignment belongs to this influencer before doing any work.
      const assignment = await InfluencerAssignment.findOne({
        _id: req.params.id,
        influencerId: req.influencer._id,
      });
      if (!assignment) return res.status(404).json({ message: 'Assignment not found' });

      const { extractPostMetrics } = require('../services/postMetricsOcr');
      const result = await extractPostMetrics(req.file.path);
      const screenshotUrl = `/uploads/influencer-proofs/${req.file.filename}`;

      if (!result.ok) {
        return res.status(200).json({
          ok: false,
          screenshotUrl,
          platform: '',
          metrics: {},
          message: 'Screenshot saved, but auto-read is offline — please enter the numbers manually.',
        });
      }
      res.json({
        ok: true,
        screenshotUrl,
        platform: result.platform || '',
        metrics: result.metrics || {},
        text: result.text || '',
      });
    } catch (error) {
      console.error('[portal:extractPostMetrics]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  submitPost: async (req, res) => {
    try {
      const assignment = await InfluencerAssignment.findOne({
        _id: req.params.id,
        influencerId: req.influencer._id,
      }).populate('campaignId');
      if (!assignment) return res.status(404).json({ message: 'Assignment not found' });

      const {
        platform, postUrl, caption, likes, comments, reach, views, shares,
        postedAt, screenshotUrl, metricsSource, ocrText,
      } = req.body;
      // Only accept the audit-trail values our schema knows about.
      const source = ['manual', 'ocr', 'ocr_edited'].includes(metricsSource) ? metricsSource : 'manual';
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
        views: Number(views) || 0,
        shares: Number(shares) || 0,
        screenshotUrl: screenshotUrl || '',
        metricsSource: source,
        ocrText: ocrText || '',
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

  // PUT /api/influencer-portal/assignments/:id/complete
  // The influencer declares the work delivered once every expected deliverable is
  // logged. That closes their side (progress hits 100%) and puts the assignment on
  // the super-admin queue for sign-off and payout.
  completeAssignment: async (req, res) => {
    try {
      const assignment = await InfluencerAssignment.findOne({
        _id: req.params.id,
        influencerId: req.influencer._id,
      }).populate('campaignId');
      if (!assignment) return res.status(404).json({ message: 'Assignment not found' });
      if (assignment.status === 'Completed') {
        return res.status(400).json({ message: 'This assignment is already marked as completed' });
      }

      // Same rule the portal uses to draw the progress bar.
      const expected = expectedDeliverables(assignment.campaignId);
      const submitted = await InfluencerPost.countDocuments({ assignmentId: assignment._id });
      if (submitted < expected) {
        return res.status(400).json({
          message: `Submit all ${expected} deliverable${expected > 1 ? 's' : ''} before marking this assignment complete (${submitted} submitted so far).`,
        });
      }

      assignment.status = 'Completed';
      assignment.completedAt = new Date();
      await assignment.save();

      await notifyAdmins({
        type: 'assignment_completed',
        title: 'Assignment marked complete',
        body: `${req.influencer.name || req.influencer.email} delivered all ${expected} deliverable${expected > 1 ? 's' : ''} for “${assignment.campaignId?.title || 'a campaign'}” — ready for sign-off and payout.`,
        link: '/influencers',
        influencerId: req.influencer._id,
        influencerName: req.influencer.name || req.influencer.email,
        campaignId: assignment.campaignId?._id,
        assignmentId: assignment._id,
      });

      // Keep the originating tenant's viral campaign rollup current.
      if (assignment.campaignId) {
        syncCampaignResults(assignment.campaignId).catch((e) => console.error('[complete:sync]', e.message));
      }

      res.json({ ok: true, assignment });
    } catch (error) {
      console.error('[portal:completeAssignment]', error.message);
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
      const {
        platform, username, displayName, bio, postsCount, followerCount, followingCount,
        engagementRate, avgImpressions, lastSyncDate, detectedText,
      } = await ocrService.extractProfileDetails(filePath, fileName);

      // Offloaded AFTER the OCR, deliberately: the OCR reads the file from disk,
      // and this module may be set to delete the local copy once uploaded.
      const screenshotUrl = await uploadedFiles.offload(
        'influencer_proofs', req.file, `/uploads/influencer-proofs/${req.file.filename}`
      );

      res.json({
        ok: true,
        screenshotUrl,
        platform,
        username,
        displayName,
        bio,
        postsCount,
        followerCount,
        followingCount,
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

  // ── Verification documents (KYC) ──────────────────────────────────────────
  // GET /api/influencer-portal/profile/documents
  listDocuments: async (req, res) => {
    res.json({ ok: true, documents: req.influencer.verificationDocuments || [] });
  },

  // POST /api/influencer-portal/profile/documents  (multipart, field "file")
  uploadDocument: async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'No file uploaded' });

      const name = String(req.body.name || '').trim();
      if (!name) {
        // Don't keep an orphan file when the request is rejected.
        fs.promises.unlink(req.file.path).catch(() => {});
        return res.status(400).json({ message: 'A document name is required' });
      }

      const inf = req.influencer;
      // Re-uploading the same document type replaces the previous copy.
      const previous = (inf.verificationDocuments || []).filter((d) => d.name === name);
      inf.verificationDocuments = (inf.verificationDocuments || []).filter((d) => d.name !== name);
      await Promise.all(previous.map((d) => removeDocumentFile(d.url)));

      const url = await uploadedFiles.offload('influencer_docs', req.file, `/uploads/influencer-docs/${req.file.filename}`);

      inf.verificationDocuments.unshift({
        name,
        type: documentIconType(name),
        url,
        originalName: req.file.originalname || '',
        mimeType: req.file.mimetype || '',
        size: req.file.size || 0,
        status: 'Pending Review',
        uploadedAt: new Date(),
      });
      await inf.save();

      res.status(201).json({ ok: true, documents: inf.verificationDocuments, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[portal:uploadDocument]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // DELETE /api/influencer-portal/profile/documents/:docId — remove own document.
  // Locked once onboarding is approved: those documents are the evidence the
  // approval was granted on, so removing them is an admin-side action from then on.
  deleteDocument: async (req, res) => {
    try {
      const inf = req.influencer;
      if (inf.status === 'approved') {
        return res.status(403).json({
          message: 'Your account is verified — documents can no longer be deleted. Contact the platform team if one needs to change.',
        });
      }
      const docs = inf.verificationDocuments || [];
      const doc = docs.find((d) => String(d.id) === String(req.params.docId));
      if (!doc) return res.status(404).json({ message: 'Document not found' });

      inf.verificationDocuments = docs.filter((d) => String(d.id) !== String(req.params.docId));
      await inf.save();
      await removeDocumentFile(doc.url);

      res.json({ ok: true, documents: inf.verificationDocuments, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[portal:deleteDocument]', error.message);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = influencerPortalController;
