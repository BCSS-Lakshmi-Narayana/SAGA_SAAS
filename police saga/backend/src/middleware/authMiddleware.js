const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { validateSingleSession } = require('../utils/sessionSecurity');

const getTokenFromHeader = (req) => {
  if (req.headers.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer') {
      return parts[1];
    }
    return req.headers.authorization;
  }

  return req.headers['x-access-token'];
};

const protect = async (req, res, next) => {
  let token = getTokenFromHeader(req);

  if (token) {
    try {
      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'blura-hub-secret-key-change-in-production');

      // Get user from the token (use 'sub' for new JWT format, fallback to 'user_id' for backward compatibility)
      // `+active_session` opts the normally-hidden session field into THIS query
      // so the single-session check below costs no extra DB round-trip. It is
      // stripped from req.user immediately after, so no downstream code ever sees it.
      const userId = decoded.sub || decoded.user_id;
      req.user = await User.findOne({ id: userId }).select('-password +active_session').lean();

      if (!req.user) {
        return res.status(401).json({ message: 'Not authorized, user not found' });
      }

      // Single-active-session enforcement (District Officers only). This layer
      // covers routes that mount protect() directly ahead of the global gate —
      // notably GET /api/auth/me, which the frontend calls on app load to
      // validate the token. A no-op for admins/superadmins.
      const activeSession = req.user.active_session;
      delete req.user.active_session; // never expose the session record downstream
      const sessionCheck = validateSingleSession(req.user.role, decoded.sid, activeSession);
      if (!sessionCheck.ok) {
        return res.status(401).json({ code: sessionCheck.code, message: sessionCheck.message });
      }

      // Set tenantId from JWT payload
      req.tenantId = decoded.tenantId || req.user.tenant_id;

      next();
    } catch (error) {
      console.error(error);
      return res.status(401).json({ message: 'Not authorized, token failed' });
    }
  }

  if (!token) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ 
        message: `User role ${req.user.role} is not authorized to access this route`
      });
    }
    next();
  };
};

module.exports = { protect, authorize };
