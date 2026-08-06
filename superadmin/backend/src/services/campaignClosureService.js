const InfluencerCampaign = require('../models/InfluencerCampaign');
const InfluencerBid = require('../models/InfluencerBid');
const InfluencerAssignment = require('../models/InfluencerAssignment');
const InfluencerPost = require('../models/InfluencerPost');
const { notifyInfluencers, notifyAdmins } = require('./notificationService');
const { pushViralResults } = require('./sagaSync');

/**
 * Automatic campaign closure.
 *
 * A campaign expires at its delivery `deadline`; an auction that never reached a
 * deadline expires when its bidding window (`biddingEnd`) closes. What closure
 * means depends on where the campaign got to:
 *
 *   Published (nobody was awarded) → Cancelled — the auction lapsed. Bids still
 *       Active become Lost so they stop showing as live proposals.
 *   Awarded                        → Completed — the delivery window is over.
 *       Assignments are left exactly as they are; unfinished ones are reported to
 *       the admin rather than silently marked delivered.
 *   Draft                          → untouched. It never went live.
 *
 * The sweep is idempotent: it only ever reads Published/Awarded campaigns and the
 * statuses it writes are terminal, so re-running it changes nothing.
 */

// The moment a campaign stops being live.
const expiryOf = (campaign) => {
  if (campaign.status === 'Awarded') return campaign.deadline || null;
  return campaign.deadline || campaign.biddingEnd || null;
};

// True once no further bids should be accepted on a published campaign.
const isBiddingClosed = (campaign, at = new Date()) => {
  if (!campaign) return true;
  if (campaign.status !== 'Published') return true;
  if (campaign.biddingEnd && new Date(campaign.biddingEnd) <= at) return true;
  if (campaign.deadline && new Date(campaign.deadline) <= at) return true;
  return false;
};

const rollupResults = async (campaignId) => {
  const agg = await InfluencerPost.aggregate([
    { $match: { campaignId } },
    { $group: { _id: null, posts: { $sum: 1 }, reach: { $sum: '$reach' }, likes: { $sum: '$likes' }, comments: { $sum: '$comments' } } },
  ]);
  return agg[0] || { posts: 0, reach: 0, likes: 0, comments: 0 };
};

const closeLapsedAuction = async (campaign, now) => {
  const bids = await InfluencerBid.find({ campaignId: campaign._id, status: 'Active' }).lean();

  campaign.status = 'Cancelled';
  campaign.closedAt = now;
  campaign.autoClosed = true;
  campaign.closureReason = bids.length
    ? `Bidding window closed with ${bids.length} unawarded bid${bids.length > 1 ? 's' : ''}`
    : 'Expired without any bids';
  await campaign.save();

  if (bids.length) {
    await InfluencerBid.updateMany(
      { campaignId: campaign._id, status: 'Active' },
      { $set: { status: 'Lost' } }
    );
    await notifyInfluencers(bids.map((b) => b.influencerId), {
      type: 'rejection',
      title: 'Auction closed',
      body: `“${campaign.title}” closed without an award. Your proposal is no longer active.`,
      link: '/influencer/bids',
      campaignId: campaign._id,
    });
  }

  await notifyAdmins({
    type: 'system',
    title: 'Campaign auto-closed (expired)',
    body: `“${campaign.title}” passed its ${campaign.deadline ? 'deadline' : 'bidding window'} without an awarded bid and was cancelled. ${bids.length} bid${bids.length === 1 ? '' : 's'} marked as lost.`,
    link: '/influencer-campaigns',
    campaignId: campaign._id,
  });

  if (campaign.sourceType && campaign.sourceRequestId) {
    await pushViralResults(campaign.sourceType, campaign.sourceRequestId, { status: 'cancelled' });
  }

  return { _id: campaign._id, title: campaign.title, from: 'Published', to: 'Cancelled', reason: campaign.closureReason };
};

const closeDeliveredCampaign = async (campaign, now) => {
  const assignments = await InfluencerAssignment.find({ campaignId: campaign._id }).lean();
  const unfinished = assignments.filter((a) => a.status !== 'Completed');
  const results = await rollupResults(campaign._id);

  campaign.status = 'Completed';
  campaign.closedAt = now;
  campaign.autoClosed = true;
  campaign.closureReason = unfinished.length
    ? `Deadline reached with ${unfinished.length} of ${assignments.length} assignment${assignments.length > 1 ? 's' : ''} still open`
    : 'Deadline reached — all assignments delivered';
  await campaign.save();

  if (unfinished.length) {
    await notifyInfluencers(unfinished.map((a) => a.influencerId), {
      type: 'assignment',
      title: 'Campaign deadline reached',
      body: `“${campaign.title}” has closed. Contact the campaign team if you still need to submit deliverables.`,
      link: '/influencer/assignments',
      campaignId: campaign._id,
    });
  }

  await notifyAdmins({
    type: 'system',
    title: 'Campaign auto-closed (deadline reached)',
    body: `“${campaign.title}” reached its deadline and was completed — ${results.posts} post${results.posts === 1 ? '' : 's'}, ${Number(results.reach).toLocaleString('en-IN')} reach.`
      + (unfinished.length ? ` ${unfinished.length} assignment${unfinished.length > 1 ? 's are' : ' is'} still open and may need follow-up.` : ''),
    link: '/influencer-campaigns',
    campaignId: campaign._id,
  });

  if (campaign.sourceType && campaign.sourceRequestId) {
    await pushViralResults(campaign.sourceType, campaign.sourceRequestId, {
      results: { ...results, actual_reach: results.reach, completed_at: now },
      status: 'completed',
    });
  }

  return { _id: campaign._id, title: campaign.title, from: 'Awarded', to: 'Completed', reason: campaign.closureReason };
};

/**
 * Close every campaign that is past its expiry. Safe to call at any time and from
 * anywhere (scheduler, manual admin action); returns what it changed.
 */
const closeExpiredCampaigns = async ({ now = new Date() } = {}) => {
  const closed = [];
  try {
    const candidates = await InfluencerCampaign.find({ status: { $in: ['Published', 'Awarded'] } });

    for (const campaign of candidates) {
      const expiry = expiryOf(campaign);
      if (!expiry || new Date(expiry) > now) continue; // no expiry set, or not due yet

      try {
        closed.push(
          campaign.status === 'Awarded'
            ? await closeDeliveredCampaign(campaign, now)
            : await closeLapsedAuction(campaign, now)
        );
      } catch (err) {
        // One bad campaign must not stop the sweep.
        console.error(`[campaignClosure] ${campaign._id} failed:`, err.message);
      }
    }

    if (closed.length) {
      console.log(`[campaignClosure] closed ${closed.length} campaign(s): ${closed.map((c) => `${c.title} → ${c.to}`).join('; ')}`);
    }
  } catch (err) {
    console.error('[campaignClosure] sweep failed:', err.message);
  }
  return { closed, count: closed.length, ranAt: now };
};

// Periodic sweep. Interval is configurable; set CAMPAIGN_CLOSURE_INTERVAL_MINUTES=0
// to disable it (e.g. when a single scheduler instance owns the job).
const startCampaignClosureScheduler = () => {
  const minutes = Number(process.env.CAMPAIGN_CLOSURE_INTERVAL_MINUTES ?? 15);
  if (!minutes || minutes <= 0) {
    console.log('[campaignClosure] scheduler disabled (CAMPAIGN_CLOSURE_INTERVAL_MINUTES=0)');
    return null;
  }

  // Sweep on boot so anything that expired while the server was down is caught up.
  closeExpiredCampaigns().catch((e) => console.error('[campaignClosure] startup sweep', e.message));

  const timer = setInterval(
    () => closeExpiredCampaigns().catch((e) => console.error('[campaignClosure] sweep', e.message)),
    minutes * 60 * 1000
  );
  timer.unref?.(); // never hold the process open on its own
  console.log(`[campaignClosure] scheduler running every ${minutes} minute(s)`);
  return timer;
};

module.exports = { closeExpiredCampaigns, startCampaignClosureScheduler, isBiddingClosed, expiryOf };
