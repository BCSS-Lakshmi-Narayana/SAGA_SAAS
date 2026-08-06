const jwt = require('jsonwebtoken');
const Influencer = require('../models/Influencer');

/**
 * protectInfluencer — gate for the self-service influencer portal. A distinct JWT
 * audience (role: 'influencer') from the super-admin `protect` middleware so the two
 * principals never cross. Loads the live Influencer doc onto req.influencer.
 */
const protectInfluencer = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'No authorization token' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'your-secret-key');
    if (decoded.role !== 'influencer') {
      return res.status(401).json({ message: 'Invalid token audience' });
    }
    const influencer = await Influencer.findById(decoded.id);
    if (!influencer) {
      return res.status(401).json({ message: 'Account not found' });
    }
    req.influencer = influencer;
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
};

// Some actions (bidding, submitting posts) require an approved onboarding status.
// The message is status-specific so an INCOMPLETE profile isn't told it's "pending
// approval" (it hasn't been submitted yet) — that was misleading. `status` and
// `reason` are returned so the UI can branch (e.g. show a "Complete profile" CTA).
const requireApproved = (req, res, next) => {
  const status = req.influencer?.status;
  if (status === 'approved') return next();

  const messages = {
    incomplete: 'Complete your profile — add at least one social account — to submit it for admin approval.',
    pending: 'Your account is pending admin approval.',
    rejected: req.influencer?.rejectionReason
      ? `Your account was not approved: ${req.influencer.rejectionReason}`
      : 'Your account was not approved. Please update your profile and resubmit.',
  };
  return res.status(403).json({
    message: messages[status] || 'Your account is not approved yet.',
    status: status || 'incomplete',
    reason: req.influencer?.rejectionReason || '',
  });
};

module.exports = { protectInfluencer, requireApproved };
