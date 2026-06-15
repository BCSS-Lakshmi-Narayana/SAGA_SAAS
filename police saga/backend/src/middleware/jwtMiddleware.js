const jwt = require('jsonwebtoken');

const jwtMiddleware = (req, res, next) => {
  console.log(`[jwtMiddleware] ${req.method} ${req.path}`);
  try {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
      console.log('[jwtMiddleware] No token provided');
      return res.status(401).json({ error: 'No token provided' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'blura-hub-secret-key-change-in-production');
    console.log('[jwtMiddleware] Token verified for:', decoded.email);

    req.user = {
      id: decoded.sub || decoded.id,
      email: decoded.email,
      role: decoded.role,
      tenantId: decoded.tenantId
    };
    req.tenantId = decoded.tenantId;
    console.log('[jwtMiddleware] TenantId set to:', req.tenantId);

    next();
  } catch (error) {
    console.log('[jwtMiddleware] Error:', error.message);
    return res.status(401).json({ error: 'Invalid token' });
  }
};

module.exports = jwtMiddleware;
