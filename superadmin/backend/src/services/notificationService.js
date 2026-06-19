const Notification = require('../models/Notification');
const Influencer = require('../models/Influencer');

// Notifications are best-effort: a failure here must never break the admin action
// that triggered it (publish / award / approve), so everything is wrapped + logged.

const notifyInfluencer = async (influencerId, payload) => {
  try {
    if (!influencerId) return;
    await Notification.create({ influencerId, ...payload });
  } catch (err) {
    console.error('[notify:one]', err.message);
  }
};

const notifyInfluencers = async (influencerIds, payload) => {
  try {
    const ids = (influencerIds || []).filter(Boolean);
    if (!ids.length) return;
    await Notification.insertMany(ids.map((influencerId) => ({ influencerId, ...payload })), { ordered: false });
  } catch (err) {
    console.error('[notify:many]', err.message);
  }
};

// Fan out an offer to every approved influencer (used when a campaign is published).
const notifyAllApproved = async (payload) => {
  try {
    const approved = await Influencer.find({ status: 'approved' }).select('_id').lean();
    await notifyInfluencers(approved.map((a) => a._id), payload);
  } catch (err) {
    console.error('[notify:allApproved]', err.message);
  }
};

module.exports = { notifyInfluencer, notifyInfluencers, notifyAllApproved };
