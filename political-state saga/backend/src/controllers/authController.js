const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const { createAuditLog } = require('../services/auditService');
const { buildEmailLookup, normalizeEmail } = require('../utils/authIdentity');
const { resolveUserPermissions, resolveRoleLabel } = require('../services/rbacService');
const { findActiveTenantById } = require('../services/tenantLookupService');
const { isSessionLive, noLiveSessionFilter, buildSessionRecord } = require('../utils/sessionSecurity');

// `sessionId` is embedded as the `sid` claim so the auth gates can match this
// token against the user's stored active_session.
const generateToken = (user, sessionId) => {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenant_id,
      sid: sessionId
    },
    process.env.JWT_SECRET,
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
    // A truthy `force` means the user saw the "already signed in elsewhere"
    // prompt and chose to take over — revoke the old session and log in.
    const force = req.body.force === true || req.body.force === 'true';

    // Check for user email - try direct match first, then regex.
    // `+active_session` opts the normally-hidden session field into the query so
    // we can detect an existing live session.
    let user = await User.findOne({ email: email }).select('+active_session');

    if (!user) {
      // Try case-insensitive regex match
      const emailLookup = buildEmailLookup(email);
      user = await User.findOne({ email: emailLookup }).select('+active_session');
    }

    if (!user) {
      await logFailedLogin(req, null, 'user_not_found', email);
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const passwordMatch = await bcrypt.compare(password, user.password);

    if (!passwordMatch) {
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

    // Single-session gate. If a live session already exists and this is NOT a
    // deliberate takeover, report it WITHOUT issuing a token so the client can
    // show the "sign out other session?" prompt.
    const prevSession = user.active_session;
    if (!force && isSessionLive(prevSession)) {
      console.log('[LOGIN] Live session exists, returning 409');
      return res.status(409).json({
        code: 'SESSION_CONFLICT',
        message: 'You are already signed in on another device.',
        existing_session: {
          device: prevSession.device || 'Unknown device',
          login_at: prevSession.login_at,
          last_active_at: prevSession.last_active_at || prevSession.login_at
        }
      });
    }

    console.log('[LOGIN] All checks passed, generating token');

    // Claim the session slot ATOMICALLY. The gate above is a read, so two
    // simultaneous logins could both pass it; this conditional write lets only
    // one win. A takeover (force) deliberately overwrites whatever is there.
    const now = new Date();
    const sessionId = crypto.randomUUID();
    const claimFilter = force
      ? { _id: user._id }
      : { _id: user._id, ...noLiveSessionFilter(now) };

    const claimed = await User.findOneAndUpdate(
      claimFilter,
      { $set: { active_session: buildSessionRecord(req, sessionId, now) } },
      { new: false }
    ).select('_id').lean();

    // No match → another login claimed the slot in between. Report it as a
    // conflict rather than handing out a token that is already superseded.
    if (!claimed) {
      console.log('[LOGIN] Lost session claim race, returning 409');
      const fresh = await User.findOne({ _id: user._id }).select('active_session').lean();
      const current = (fresh && fresh.active_session) || {};
      return res.status(409).json({
        code: 'SESSION_CONFLICT',
        message: 'You are already signed in on another device.',
        existing_session: {
          device: current.device || 'Unknown device',
          login_at: current.login_at || null,
          last_active_at: current.last_active_at || current.login_at || null
        }
      });
    }

    // Logged only after the claim succeeds, so the audit trail never records a
    // login that did not actually happen.
    await createAuditLog(user, 'login', 'user', user.id, requestOrigin(req));

    // Record a takeover (a DIFFERENT live session was just revoked).
    if (force && prevSession && prevSession.session_id) {
      createAuditLog(user, 'session_forced_logout', 'user', user.id, {
        ...requestOrigin(req),
        revoked_device: prevSession.device || null
      }).catch(() => {});
    }

    // Include allowed_pages/permissions directly so the frontend's RbacContext
    // can use them immediately instead of costing a separate round trip to
    // GET /api/rbac/my-permissions right after login.
    const { allowed_pages, permissions, dashboard_widgets } = await resolveUserPermissions(user);
    // Roles are tenant-defined, so the display name lives in the Role Master.
    // Sending it with the login response means the UI can label the signed-in
    // user without a second call just to translate the stored slug.
    const role_label = await resolveRoleLabel(user.tenant_id, user.role);

    res.json({
      access_token: generateToken(user, sessionId),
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

// @desc    Log out — end the current server-side session
// @route   POST /api/auth/logout
// @access  Private (protect)
// Clears active_session so the token in hand (and any copy of it) is rejected on
// its next request. Idempotent and best-effort by design.
const logout = async (req, res) => {
  try {
    await User.updateOne({ id: req.user.id }, { $set: { active_session: null } });
    createAuditLog(req.user, 'logout', 'user', req.user.id, requestOrigin(req)).catch(() => {});
    res.status(200).json({ message: 'Logged out' });
  } catch (error) {
    console.error('[logout] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get user data
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
  try {
    console.log('[getMe] Called with req.user:', req.user?.id);
    // Ensure we have the complete user object
    const user = await User.findOne({ id: req.user.id }).select('-password');
    console.log('[getMe] User found:', user ? user.id : 'null');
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

const forgotPassword = async (req, res) => {
  try {
    const { buildEmailLookup } = require('../utils/authIdentity');
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    let user = await User.findOne({ email });
    if (!user) {
      const emailLookup = buildEmailLookup(email);
      user = await User.findOne({ email: emailLookup });
    }

    if (!user || !user.is_active) {
      return res.json({ message: 'If that email exists, a password reset link has been sent.' });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await user.save();

    // The reset link must point at this tenant's own site. Origin/Referer are
    // caller-controlled, so they are used only when they name the host this
    // request was resolved on (or the tenant's configured domain).
    const allowedHosts = new Set([req.hostname, req.tenant && req.tenant.domain]
      .filter(Boolean).map(h => String(h).toLowerCase()));
    let origin = null;
    for (const candidate of [req.headers.origin, req.headers.referer]) {
      if (!candidate || origin) continue;
      try {
        const u = new URL(candidate);
        if (allowedHosts.has(u.hostname.toLowerCase())) origin = u.origin;
      } catch (_) { /* malformed header: ignore */ }
    }
    if (!origin) origin = (process.env.FRONTEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const resetUrl = `${origin}/reset-password/${rawToken}`;

    const Settings = require('../models/Settings');
    const settings = await Settings.findOne({ tenant_id: req.tenantId });
    let smtpConfig = settings?.smtp_config;

    // Fallback to Global SMTP Config from saga-super-admin database if tenant hasn't set one up
    if (!smtpConfig || !smtpConfig.host || !smtpConfig.username || !smtpConfig.password) {
      try {
        const mongoose = require('mongoose');
        const adminDb = mongoose.connection.useDb('saga-super-admin', { useCache: true });
        let SmtpConfig;
        try {
          SmtpConfig = adminDb.model('SmtpConfig');
        } catch {
          const SmtpSchema = new mongoose.Schema({
            mailDriver: String,
            host: String,
            port: Number,
            encryption: String,
            username: String,
            password: String,
            enabled: Boolean
          }, { collection: 'smtp_config' });
          SmtpConfig = adminDb.model('SmtpConfig', SmtpSchema);
        }
        
        const globalConfig = await SmtpConfig.findOne({ enabled: true });
        if (globalConfig) {
          const decryptGlobalPassword = (encryptedText) => {
            try {
              const crypto = require('crypto');
              // The superadmin encrypts the global SMTP password with SMTP_ENC_KEY. The key
              // used to be a literal here (the superadmin JWT secret); it now comes from env only.
              if (!process.env.SMTP_ENC_KEY) { console.warn('[forgotPassword] SMTP_ENC_KEY not set; cannot decrypt the global SMTP password.'); return null; }
              const key = process.env.SMTP_ENC_KEY.padEnd(32, '0').slice(0, 32);
              let parts = encryptedText.split(':');
              if (parts.length !== 2) return encryptedText;
              let iv = Buffer.from(parts.shift(), 'hex');
              let encrypted = Buffer.from(parts.join(':'), 'hex');
              let decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(key), iv);
              let decrypted = decipher.update(encrypted);
              decrypted = Buffer.concat([decrypted, decipher.final()]);
              return decrypted.toString();
            } catch (err) {
              // Never hand ciphertext to the SMTP login as if it were the password.
              return null;
            }
          };
          
          smtpConfig = {
            host: globalConfig.host,
            port: globalConfig.port,
            username: globalConfig.username,
            password: decryptGlobalPassword(globalConfig.password)
          };
        }
      } catch (err) {
        console.error('[forgotPassword] Global SMTP fallback error:', err.message);
      }
    }

    const { sendPasswordResetEmail } = require('../services/emailService');
    await sendPasswordResetEmail(smtpConfig, user.email, resetUrl, user.full_name);
    
    res.json({ message: 'If that email exists, a password reset link has been sent.' });
  } catch (error) {
    console.error('[forgotPassword] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

const verifyResetToken = async (req, res) => {
  try {
    const { token } = req.params;
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({ valid: false, message: 'Reset token is invalid or has expired' });
    }

    res.json({ valid: true, message: 'Token is valid' });
  } catch (error) {
    console.error('[verifyResetToken] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    if (!password || password.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long' });
    }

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
      return res.status(400).json({ message: 'Reset token is invalid or has expired' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    user.password = hashedPassword;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.passwordChangedAt = new Date();
    await user.save();

    try {
      const { createAuditLog } = require('../services/auditService');
      const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip;
      const userAgent = req.headers['user-agent'] || null;
      await createAuditLog(user, 'password_reset', 'user', user.id, { ip, user_agent: userAgent }, user.tenant_id);
    } catch (_) { /* ignore audit errors */ }

    res.json({ message: 'Password has been reset successfully. You can now log in.' });
  } catch (error) {
    console.error('[resetPassword] Error:', error.message);
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  register,
  login,
  logout,
  getMe,
  forgotPassword,
  verifyResetToken,
  resetPassword,
};
