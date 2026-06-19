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
const requireApproved = (req, res, next) => {
  if (req.influencer?.status !== 'approved') {
    return res.status(403).json({ message: 'Your account is pending admin approval' });
  }
  next();
};

module.exports = { protectInfluencer, requireApproved };
