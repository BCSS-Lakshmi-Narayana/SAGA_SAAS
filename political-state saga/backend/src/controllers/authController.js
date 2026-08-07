const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const { createAuditLog } = require('../services/auditService');
const { buildEmailLookup, normalizeEmail } = require('../utils/authIdentity');
const { resolveUserPermissions, resolveRoleLabel } = require('../services/rbacService');
const { findActiveTenantById } = require('../services/tenantLookupService');

const generateToken = (user) => {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenant_id
    },
    process.env.JWT_SECRET || 'blura-hub-secret-key-change-in-production',
    { expiresIn: '24h' }
  );
};

// @desc    Register new user
// @route   POST /api/auth/register
// @access  Public (for super admin creating initial tenant admin)
const register = async (req, res) => {
  try {
    const { password, full_name, role, tenant_id } = req.body;
    const email = normalizeEmail(req.body?.email);

    if (!email || !password || !full_name || !tenant_id) {
      return res.status(400).json({ message: 'Please add all required fields (email, password, full_name, tenant_id)' });
    }

    // Verify tenant exists and is active
    const tenant = await Tenant.findOne({ id: tenant_id, status: { $in: ['trial', 'active'] } });
    if (!tenant) {
      return res.status(404).json({ message: 'Tenant not found or inactive' });
    }

    // Check if user exists
    const userExists = await User.findOne({ email: buildEmailLookup(email) });

    if (userExists) {
      return res.status(400).json({ message: 'User already exists' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create user with tenant_id binding
    const user = await User.create({
      email,
      password: hashedPassword,
      full_name: String(full_name).trim(),
      role: role || 'level-1',
      tenant_id: tenant_id
    });

    if (user) {
      res.status(201).json({
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        tenant_id: user.tenant_id,
        created_at: user.created_at
      });
    } else {
      res.status(400).json({ message: 'Invalid user data' });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Where the attempt came from — surfaced in Access Management > Login History.
const requestOrigin = (req) => ({
  ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip,
  user_agent: req.headers['user-agent'] || null
});

// A rejected attempt is logged against the account it targeted so admins can see
// repeated failures. Unknown emails have no account (and no tenant) to attach to,
// so they are logged against the host tenant with the attempted address.
const logFailedLogin = async (req, user, reason, attemptedEmail) => {
  const tenantId = user?.tenant_id || req.tenant?.id || req.tenantId;
  if (!tenantId) return;

  await createAuditLog(
    user || { id: 'unknown', email: attemptedEmail || 'unknown', full_name: 'Unknown user' },
    'login_failed',
    'user',
    user?.id || null,
    { ...requestOrigin(req), reason, attempted_email: attemptedEmail },
    tenantId
  );
};

// @desc    Authenticate a user
// @route   POST /api/auth/login
// @access  Public
const login = async (req, res) => {
  try {
    const { password } = req.body;
    const email = normalizeEmail(req.body?.email);

    console.log('[LOGIN] Attempting login for:', email);

    // Check for user email - try direct match first, then regex
    let user = await User.findOne({ email: email });

    if (!user) {
      // Try case-insensitive regex match
      const emailLookup = buildEmailLookup(email);
      user = await User.findOne({ email: emailLookup });
    }

    console.log('[LOGIN] User found:', user ? user.email : 'NOT FOUND');

    if (!user) {
      console.log('[LOGIN] User not found, returning 401');
      await logFailedLogin(req, null, 'user_not_found', email);
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const passwordMatch = await bcrypt.compare(password, user.password);
    console.log('[LOGIN] Password match:', passwordMatch);

    if (!passwordMatch) {
      console.log('[LOGIN] Password mismatch, returning 401');
      await logFailedLogin(req, user, 'invalid_password', email);
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (!user.is_active) {
      console.log('[LOGIN] User inactive, returning 403');
      await logFailedLogin(req, user, 'account_inactive', email);
      return res.status(403).json({ message: 'Account is inactive' });
    }

    // Validate user's tenant exists and is active
    if (!user.tenant_id) {
      console.log('[LOGIN] No tenant_id, returning 403');
      return res.status(403).json({ message: 'User has no tenant assigned' });
    }

    // Existence/active check only — use the slim cached lookup rather than
    // pulling the tenant's full ~0.5MB location_config, which dominated the
    // login response time.
    const tenant = await findActiveTenantById(user.tenant_id);
    console.log('[LOGIN] Tenant found:', tenant ? tenant.slug : 'NOT FOUND');

    if (!tenant) {
      console.log('[LOGIN] Tenant not found or inactive, returning 403');
      await logFailedLogin(req, user, 'tenant_inactive', email);
      return res.status(403).json({ message: 'Tenant inactive or not found' });
    }

    console.log('[LOGIN] All checks passed, generating token');
    await createAuditLog(user, 'login', 'user', user.id, requestOrigin(req));

    // Include allowed_pages/permissions directly so the frontend's RbacContext
    // can use them immediately instead of costing a separate round trip to
    // GET /api/rbac/my-permissions right after login.
    const { allowed_pages, permissions, dashboard_widgets } = await resolveUserPermissions(user);
    // Roles are tenant-defined, so the display name lives in the Role Master.
    // Sending it with the login response means the UI can label the signed-in
    // user without a second call just to translate the stored slug.
    const role_label = await resolveRoleLabel(user.tenant_id, user.role);

    res.json({
      access_token: generateToken(user),
      token_type: 'bearer',
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        role_label,
        tenant_id: user.tenant_id,
        allowed_pages,
        permissions,
        dashboard_widgets
      }
    });
  } catch (error) {
    console.error('[LOGIN] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get user data
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
  try {
    console.log('[getMe] Called with req.user:', req.user?.email);
    // Ensure we have the complete user object
    const user = await User.findOne({ id: req.user.id }).select('-password');
    console.log('[getMe] User found:', user ? user.email : 'null');
    if (!user) {
      console.log('[getMe] User not found, returning 404');
      return res.status(404).json({ message: 'User not found' });
    }
    console.log('[getMe] Returning user data');
    // Same reasoning as login(): include allowed_pages/permissions so a page
    // refresh (which re-hits /auth/me) doesn't also cost RbacContext a
    // separate GET /api/rbac/my-permissions round trip.
    const { allowed_pages, permissions, dashboard_widgets } = await resolveUserPermissions(user);
    const role_label = await resolveRoleLabel(user.tenant_id, user.role);
    res.status(200).json({ ...user.toObject(), role_label, allowed_pages, permissions, dashboard_widgets });
  } catch (error) {
    console.error('[getMe] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  register,
  login,
  getMe,
};
