const jwt = require('jsonwebtoken');

const protect = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'No authorization token' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    // Influencer portal tokens are signed with the same secret. Only a super-admin
    // token may pass: typ 'superadmin' (new logins) or, for tokens issued before the
    // marker existed, a permissions object and no influencer role.
    const isSuperAdminToken = decoded && decoded.role !== 'influencer' && (
      decoded.typ === 'superadmin'
      || (decoded.typ === undefined && decoded.permissions && typeof decoded.permissions === 'object'));
    if (!isSuperAdminToken) {
      return res.status(403).json({ message: 'Not a super admin token' });
    }
    req.superAdmin = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
};

const authorize = (...permissions) => {
  return (req, res, next) => {
    if (!req.superAdmin) {
      return res.status(401).json({ message: 'Not authenticated' });
    }

    const hasPermission = permissions.some(perm => req.superAdmin.permissions?.[perm]);

    if (!hasPermission) {
      return res.status(403).json({ message: 'Insufficient permissions' });
    }

    next();
  };
};

module.exports = { protect, authorize };
