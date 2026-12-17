const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { hasAnyRole } = require('../utils/authIdentity');
const { ENFORCE_SINGLE_SESSION, validateSingleSession } = require('../utils/sessionSecurity');
const { getTenantContext, runWithTenant } = require('../config/tenantContext');
const { forTenant, isPerTenant } = require('../config/tenantConnections');
const { findActiveTenantById } = require('../services/tenantLookupService');

const protect = async (req, res, next) => {
  if (!(req.headers.authorization && req.headers.authorization.startsWith('Bearer'))) {
    console.log('[protect] No token provided');
    return res.status(401).json({ message: 'Not authorized, no token' });
  }

  const token = req.headers.authorization.split(' ')[1];
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
    console.log('[protect] JWT decoded successfully:', { sub: decoded.sub, email: decoded.email });
  } catch (error) {
    console.error('[protect] Error:', error.message);
    return res.status(401).json({ message: 'Not authorized, token failed' });
  }

  // Same rule as jwtMiddleware, for the routes mounted ahead of it.
  if (req.tenant?.id && decoded.tenantId !== req.tenant.id) {
    return res.status(401).json({ code: 'TENANT_MISMATCH', message: 'This session belongs to another workspace. Please sign in again.' });
  }

  // Everything below reads User, which is tenant-scoped — so it must run with a
  // tenant in scope. Kept as one function so it can be invoked either directly
  // (a scope already exists) or wrapped in one (see below).
  const authorizeRequest = async () => {
    try {
      // Get user from the token (use 'sub' for new JWT format, fallback to 'user_id' for backward compatibility)
      const userId = decoded.sub || decoded.user_id;
      console.log('[protect] Looking for user with id:', userId);

      // Single-active-session enforcement for the routes mounted AHEAD of the
      // global jwtMiddleware gate — /api/auth/me and /api/auth/logout. Routes
      // behind that gate are already checked, hence the flag. The session is
      // read separately (not selected into req.user) so it can never leak
      // downstream through a controller that echoes the user.
      const needsSessionCheck = ENFORCE_SINGLE_SESSION && !req.sessionValidated;
      let sessionRow;
      try {
        req.user = await User.findOne({ id: userId }).select('-password');
        if (needsSessionCheck) {
          sessionRow = await User.findOne({ id: userId }).select('active_session').lean();
        }
      } catch (error) {
        // As in jwtMiddleware: a DB fault is not an auth failure. Returning 401
        // here would force-log-out every user during a transient outage.
        console.error('[protect] user lookup failed:', error.message);
        return res.status(503).json({ message: 'Authentication temporarily unavailable' });
      }
      console.log('[protect] User found:', req.user ? `${req.user.email}` : 'null');

      if (!req.user) {
        console.log('[protect] User not found, returning 401');
        return res.status(401).json({ message: 'Not authorized, user not found' });
      }

      // Deactivated mid-session: cut access now rather than at token expiry.
      if (req.user.is_active === false) {
        console.log('[protect] Account deactivated:', userId);
        return res.status(401).json({ code: 'SESSION_REVOKED', message: 'Your account has been deactivated. Please contact your administrator.' });
      }

      if (needsSessionCheck) {
        const sessionCheck = validateSingleSession(decoded.sid, sessionRow && sessionRow.active_session);
        if (!sessionCheck.ok) {
          console.log('[protect] Session rejected:', sessionCheck.reason);
          return res.status(401).json({ code: sessionCheck.code, message: sessionCheck.message });
        }
        req.sessionValidated = true;
      }

      // Set tenantId from JWT payload
      req.tenantId = decoded.tenantId || req.user.tenant_id;
      if (!req.tenantId) {
        console.log('[protect] ⚠ WARNING: req.tenantId is not set!');
      }

      // Roles are tenant-defined, but the authorize() guards below name the
      // built-in roles literally. Resolving the user's role to the built-in it
      // is based on lets a tenant's own role satisfy those guards. Unknown roles
      // resolve to the least privileged base, so this can never widen access.
      try {
        req.baseRole = await require('../services/roleService').resolveBaseRole(req.tenantId, req.user.role);
      } catch (error) {
        console.error('[protect] base role resolution failed:', error.message);
        req.baseRole = 'level-1';
      }

      next();
    } catch (error) {
      console.error('[protect] Error:', error.message);
      return res.status(401).json({ message: 'Not authorized, token failed' });
    }
  };

  // A router mounted ahead of tenantMiddleware reaches protect() with no tenant
  // in scope, and under TENANT_DB_MODE=per-tenant the User model refuses to
  // resolve without one. Nothing in this app mounts that way today, but the
  // police saga does (/api/media, for native <img>/<video> that cannot send
  // headers) and hit exactly that. The token names its own tenant, so derive the
  // scope from it; routes behind the tenant gate already have one and keep it.
  if (isPerTenant() && !getTenantContext()) {
    const tenantId = decoded.tenantId;
    if (!tenantId) {
      return res.status(401).json({ message: 'Not authorized, token carries no tenant' });
    }
    let tenant;
    try {
      tenant = await findActiveTenantById(tenantId);
    } catch (error) {
      console.error('[protect] tenant lookup failed:', error.message);
      return res.status(500).json({ message: 'Tenant resolution failed' });
    }
    if (!tenant) {
      return res.status(403).json({ message: 'Tenant not found or inactive' });
    }
    return runWithTenant({ tenant, tenantId: tenant.id, connection: forTenant(tenant) }, authorizeRequest);
  }

  return authorizeRequest();
};

const authorize = (...roles) => {
  return (req, res, next) => {
    // A tenant-defined role is authorized wherever the built-in role it is based
    // on would be (req.baseRole, set in protect above).
    if (!hasAnyRole(req.user.role, roles) && !hasAnyRole(req.baseRole, roles)) {
      return res.status(403).json({
        message: `User role ${req.user.role} is not authorized to access this route`
      });
    }
    next();
  };
};

module.exports = { protect, authorize };
