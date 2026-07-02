const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { hasAnyRole } = require('../utils/authIdentity');

const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    try {
      // Get token from header
      token = req.headers.authorization.split(' ')[1];
      console.log('[protect] Token found, verifying...');

      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'blura-hub-secret-key-change-in-production');
      console.log('[protect] JWT decoded successfully:', { sub: decoded.sub, email: decoded.email });

      // Get user from the token (use 'sub' for new JWT format, fallback to 'user_id' for backward compatibility)
      const userId = decoded.sub || decoded.user_id;
      console.log('[protect] Looking for user with id:', userId);

      req.user = await User.findOne({ id: userId }).select('-password');
      console.log('[protect] User found:', req.user ? `${req.user.email}` : 'null');

      if (!req.user) {
        console.log('[protect] User not found, returning 401');
        return res.status(401).json({ message: 'Not authorized, user not found' });
      }

      // Set tenantId from JWT payload
      req.tenantId = decoded.tenantId || req.user.tenant_id;
      console.log('[protect] TenantId set from JWT:', decoded.tenantId);
      console.log('[protect] TenantId from User DB:', req.user.tenant_id);
      console.log('[protect] Final req.tenantId:', req.tenantId);
      if (!req.tenantId) {
        console.log('[protect] ⚠ WARNING: req.tenantId is not set!');
      }

      next();
    } catch (error) {
      console.error('[protect] Error:', error.message);
      res.status(401).json({ message: 'Not authorized, token failed' });
    }
  }

  if (!token) {
    console.log('[protect] No token provided');
    res.status(401).json({ message: 'Not authorized, no token' });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!hasAnyRole(req.user.role, roles)) {
      return res.status(403).json({ 
        message: `User role ${req.user.role} is not authorized to access this route`
      });
    }
    next();
  };
};

module.exports = { protect, authorize };
