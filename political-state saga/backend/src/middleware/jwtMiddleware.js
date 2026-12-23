const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { ENFORCE_SINGLE_SESSION, validateSingleSession } = require('../utils/sessionSecurity');

// Used directly in <img>/<video> tags and plain downloads, which cannot send a token. Both serve
// public social-media files only (platform post ids; numeric tweet ids).
const PUBLIC_PATHS = ['/api/media/stream', '/api/media/proxy/', '/api/media/twitter-video'];

// Only rewrite last_active_at when it is this stale, so an active user doesn't
// cause a DB write on every request.
const LAST_ACTIVE_THROTTLE_MS = 60 * 1000;

const jwtMiddleware = async (req, res, next) => {
  // Skip auth for public proxy endpoints used in <img> / <video> tags
  if (PUBLIC_PATHS.some(p => req.path.startsWith(p))) return next();

  console.log(`[jwtMiddleware] ${req.method} ${req.path}`);

  // Token verification only. Kept in its own try so that a failure here — and
  // ONLY here — means "bad token"; see the session lookup below.
  let decoded;
  try {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
      console.log('[jwtMiddleware] No token provided');
      return res.status(401).json({ error: 'No token provided' });
    }

    decoded = jwt.verify(token, process.env.JWT_SECRET);
    console.log('[jwtMiddleware] Token verified for:', decoded.sub);
  } catch (error) {
    console.log('[jwtMiddleware] Error:', error.message);
    return res.status(401).json({ error: 'Invalid token' });
  }

  // A token is only good on its own tenant's site. req.tenant is the tenant the
  // host resolved to (tenantMiddleware), and its database is the one in scope.
  if (req.tenant?.id && decoded.tenantId !== req.tenant.id) {
    console.log('[jwtMiddleware] Token tenant does not match site tenant');
    return res.status(401).json({ code: 'TENANT_MISMATCH', error: 'This session belongs to another workspace. Please sign in again.' });
  }

  // Single-active-session enforcement. This is the universal gate every
  // protected /api route passes through, so it is the authoritative check.
  // The tenant DB is already in scope here (tenantDbMiddleware runs earlier).
  // With the kill-switch off this whole block is skipped, so it costs nothing.
  const userId = decoded.sub || decoded.id;
  if (ENFORCE_SINGLE_SESSION) {
    let dbUser;
    try {
      // Projects ONLY the two fields needed — this runs on every request, so it
      // must not pull the whole user document.
      dbUser = await User.findOne({ id: userId }).select('active_session is_active').lean();
    } catch (error) {
      // A DB fault must NOT be reported as a bad token. The client force-logs-out
      // on 401, so returning one here would sign every active user out during a
      // transient outage. 503 leaves the session intact.
      console.error('[jwtMiddleware] session lookup failed:', error.message);
      return res.status(503).json({ error: 'Session verification unavailable' });
    }

    // Deactivated mid-session: cut access now rather than at token expiry.
    if (dbUser && dbUser.is_active === false) {
      console.log('[jwtMiddleware] Account deactivated:', userId);
      return res.status(401).json({ code: 'SESSION_REVOKED', message: 'Your account has been deactivated. Please contact your administrator.' });
    }

    const activeSession = dbUser && dbUser.active_session;
    const sessionCheck = validateSingleSession(decoded.sid, activeSession);
    if (!sessionCheck.ok) {
      console.log('[jwtMiddleware] Session rejected:', sessionCheck.reason);
      return res.status(401).json({ code: sessionCheck.code, message: sessionCheck.message });
    }
    // Tells protect() the session was already checked, so routes behind both
    // gates don't pay for a second lookup.
    req.sessionValidated = true;

    // Throttled "last active" refresh (fire-and-forget; never blocks the request).
    const last = activeSession.last_active_at ? new Date(activeSession.last_active_at).getTime() : 0;
    if (Date.now() - last > LAST_ACTIVE_THROTTLE_MS) {
      User.updateOne({ id: userId }, { $set: { 'active_session.last_active_at': new Date() } }).catch(() => {});
    }
  }

  req.user = {
    id: userId,
    email: decoded.email,
    role: decoded.role,
    tenantId: decoded.tenantId
  };
  req.tenantId = decoded.tenantId;
  console.log('[jwtMiddleware] TenantId set to:', req.tenantId);

  // Outside the try above on purpose: a downstream synchronous throw must reach
  // Express's error handler, not be relabelled "Invalid token".
  next();
};

module.exports = jwtMiddleware;
