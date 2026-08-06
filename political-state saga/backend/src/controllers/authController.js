const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const { createAuditLog } = require('../services/auditService');
const { buildEmailLookup, normalizeEmail } = require('../utils/authIdentity');
const { sendUserOtpEmail, sendUserPasswordResetEmail } = require('../utils/mailer');
const { resolveUserPermissions } = require('../services/rbacService');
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
// @desc    Authenticate a user (Step 1: Check password, Send OTP)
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

    // Generate 6-digit numeric OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const otpHash = crypto.createHash('sha256').update(otpCode).digest('hex');
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes validation window

    user.otp_hash = otpHash;
    user.otp_expires = otpExpires;
    await user.save();

    console.log('[LOGIN USER] Generating OTP, attempting to send via SMTP...');
    const emailSent = await sendUserOtpEmail(user.email, otpCode, user.full_name);

    if (!emailSent) {
      // Fallback for development/local testing: log OTP to terminal instead of failing with 500
      console.log(`\n==================================================`);
      console.log(`[DEV BYPASS] SMTP not configured. OTP for ${user.email} is: ${otpCode}`);
      console.log(`==================================================\n`);
      return res.json({
        ok: true,
        requireOtp: true,
        email: user.email,
        message: 'Verification code logged to server console (SMTP not configured).'
      });
    }

    res.json({
      ok: true,
      requireOtp: true,
      email: user.email,
      message: 'Verification code sent to your registered email address.'
    });
  } catch (error) {
    console.error('[LOGIN] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Verify OTP and return Token (Step 2)
// @route   POST /api/auth/verify-otp
// @access  Public
const verifyOtp = async (req, res) => {
  try {
    const { otp } = req.body;
    const email = String(req.body.email || '').toLowerCase().trim();

    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP code are required' });
    }

    let user = await User.findOne({ email });
    if (!user) {
      // Try case-insensitive regex match
      const emailLookup = buildEmailLookup(email);
      user = await User.findOne({ email: emailLookup });
    }

    if (!user || !user.is_active) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (!user.otp_hash || !user.otp_expires || user.otp_expires < new Date()) {
      return res.status(401).json({ message: 'Verification code is invalid or has expired' });
    }

    const hashedOtp = crypto.createHash('sha256').update(otp.trim()).digest('hex');
    if (user.otp_hash !== hashedOtp) {
      return res.status(401).json({ message: 'Invalid verification code' });
    }

    // Clear OTP fields upon successful verification
    user.otp_hash = undefined;
    user.otp_expires = undefined;
    await user.save();

    console.log('[LOGIN] OTP verified successfully, generating token');
    await createAuditLog(user, 'login', 'user', user.id, requestOrigin(req));

    // Include allowed_pages/permissions directly so the frontend's RbacContext
    // can use them immediately instead of costing a separate round trip to
    // GET /api/rbac/my-permissions right after login.
    const { allowed_pages, permissions } = await resolveUserPermissions(user);

    res.json({
      access_token: generateToken(user),
      token_type: 'bearer',
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        tenant_id: user.tenant_id,
        allowed_pages,
        permissions
      }
    });
  } catch (error) {
    console.error('[verifyOtp] Error:', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Generate password reset token and send email
// @route   POST /api/auth/forgot-password
// @access  Public
const forgotPassword = async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    let user = await User.findOne({ email });
    if (!user) {
      const emailLookup = buildEmailLookup(email);
      user = await User.findOne({ email: emailLookup });
    }

    // Return generic success to prevent account enumeration attacks
    if (!user || !user.is_active) {
      return res.json({ message: 'If that email exists, a password reset link has been sent.' });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await user.save();

    // Default to port 3000/3002 depending on setup, can be configured in FRONTEND_URL or derived
    const hostHeader = req.get('origin') || req.get('referer') || 'http://localhost:3000';
    const frontendUrl = hostHeader.split(',')[0].trim();
    const resetUrl = `${frontendUrl}/reset-password/${rawToken}`;

    const sent = await sendUserPasswordResetEmail(user.email, resetUrl, user.full_name);
    if (!sent) {
      // Fallback for local testing: log the reset URL to terminal
      console.log(`\n==================================================`);
      console.log(`[DEV BYPASS] SMTP not configured. Reset Link for ${user.email} is: ${resetUrl}`);
      console.log(`==================================================\n`);
      return res.json({ message: 'If that email exists, a password reset link has been sent (Printed to server console).' });
    }

    res.json({ message: 'If that email exists, a password reset link has been sent.' });
  } catch (error) {
    console.error('[forgotPassword] Error:', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Reset user password using token
// @route   POST /api/auth/reset-password/:token
// @access  Public
const resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    if (!password || password.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long' });
    }

    // Password strength verification
    const strongRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;
    if (!strongRegex.test(password)) {
      return res.status(400).json({
        message: 'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
      });
    }

    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({ message: 'Password reset token is invalid or has expired' });
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(password, salt);
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.passwordChangedAt = new Date();
    await user.save();

    res.json({ ok: true, message: 'Password reset successful. You can now log in.' });
  } catch (error) {
    console.error('[resetPassword] Error:', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Verify reset token status
// @route   GET /api/auth/reset-password/:token/verify
// @access  Public
const verifyResetToken = async (req, res) => {
  try {
    const { token } = req.params;
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({ valid: false, message: 'Token is invalid or has expired' });
    }

    res.json({ valid: true, message: 'Token is valid' });
  } catch (error) {
    console.error('[verifyResetToken] Error:', error);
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
    const { allowed_pages, permissions } = await resolveUserPermissions(user);
    res.status(200).json({ ...user.toObject(), allowed_pages, permissions });
  } catch (error) {
    console.error('[getMe] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  register,
  login,
  verifyOtp,
  forgotPassword,
  resetPassword,
  verifyResetToken,
  getMe,
};
