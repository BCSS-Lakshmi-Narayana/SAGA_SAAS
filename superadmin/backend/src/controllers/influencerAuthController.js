const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const Influencer = require('../models/Influencer');
const { sendInfluencerOtpEmail, sendInfluencerVerifiedEmail, sendInfluencerPasswordResetEmail } = require('../utils/mailer');
const logger = require('../utils/logger');

const JWT_SECRET = () => process.env.JWT_SECRET || 'your-secret-key';

// Public shape — never leak the password hash to the client.
const publicInfluencer = (inf) => ({
  id: inf.id,
  _id: inf._id,
  email: inf.email,
  name: inf.name,
  phone: inf.phone,
  niche: inf.niche,
  location: inf.location,
  bio: inf.bio,
  socialHandles: inf.socialHandles,
  verificationDocuments: inf.verificationDocuments || [],
  preferences: inf.preferences || {},
  status: inf.status,
  rejectionReason: inf.rejectionReason,
  totalFollowers: inf.totalFollowers,
  isVerified: inf.isVerified,
});

const signToken = (inf) =>
  jwt.sign({ id: inf._id, role: 'influencer', email: inf.email }, JWT_SECRET(), { expiresIn: '7d' });

const influencerAuthController = {
  // POST /api/influencer-portal/auth/register
  register: async (req, res) => {
    try {
      const { email, password, name } = req.body;
      if (!email || !password) {
        return res.status(400).json({ message: 'Email and password required' });
      }
      const existing = await Influencer.findOne({ email: String(email).toLowerCase().trim() });
      if (existing) {
        return res.status(409).json({ message: 'An account with this email already exists' });
      }

      // Generate 6-digit numeric OTP
      const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
      const otpHash = crypto.createHash('sha256').update(otpCode).digest('hex');
      const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      const passwordHash = await bcrypt.hash(password, 10);
      const influencer = await Influencer.create({
        email: String(email).toLowerCase().trim(),
        passwordHash,
        name: name || '',
        status: 'incomplete',
        otp_hash: otpHash,
        otp_expires: otpExpires,
        isVerified: false,
      });

      const emailSent = await sendInfluencerOtpEmail(influencer.email, otpCode, influencer.name);

      if (!emailSent) {
        console.log(`\n==================================================`);
        console.log(`[DEV BYPASS] SMTP not configured. Influencer OTP for ${influencer.email} is: ${otpCode}`);
        console.log(`==================================================\n`);
      }

      res.status(201).json({
        ok: true,
        requireOtp: true,
        email: influencer.email,
        message: emailSent ? 'Verification code sent to email.' : 'Verification code logged to console.'
      });
    } catch (error) {
      logger.error('influencer:register', error);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/auth/verify-otp
  verifyOtp: async (req, res) => {
    try {
      const { email, otp } = req.body;
      if (!email || !otp) {
        return res.status(400).json({ message: 'Email and OTP code are required' });
      }

      const influencer = await Influencer.findOne({ email: String(email).toLowerCase().trim() });
      if (!influencer) {
        return res.status(404).json({ message: 'Account not found' });
      }

      if (!influencer.otp_hash || !influencer.otp_expires || influencer.otp_expires < new Date()) {
        return res.status(400).json({ message: 'Verification code is invalid or has expired' });
      }

      const hashedOtp = crypto.createHash('sha256').update(otp.trim()).digest('hex');
      if (influencer.otp_hash !== hashedOtp) {
        return res.status(400).json({ message: 'Invalid verification code' });
      }

      // Mark verified
      influencer.isVerified = true;
      influencer.otp_hash = undefined;
      influencer.otp_expires = undefined;
      await influencer.save();

      // Send verification success email
      await sendInfluencerVerifiedEmail(influencer.email, influencer.name);

      res.json({
        ok: true,
        token: signToken(influencer),
        influencer: publicInfluencer(influencer)
      });
    } catch (error) {
      console.error('[influencer:verifyOtp]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/auth/login
  login: async (req, res) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ message: 'Email and password required' });
      }
      const influencer = await Influencer.findOne({ email: String(email).toLowerCase().trim() });
      if (!influencer) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }
      const match = await bcrypt.compare(password, influencer.passwordHash);
      if (!match) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }
      influencer.last_login = new Date();
      await influencer.save();
      res.json({ ok: true, token: signToken(influencer), influencer: publicInfluencer(influencer) });
    } catch (error) {
      console.error('[influencer:login]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/me
  getMe: async (req, res) => {
    res.json({ ok: true, influencer: publicInfluencer(req.influencer) });
  },

  // PUT /api/influencer-portal/profile
  // Submitting a profile with at least one social handle moves the account from
  // `incomplete`/`rejected` into `pending` (awaiting admin approval). An already
  // approved influencer keeps their approved status when editing details.
  // Also accepts a partial `preferences` object (Settings screen).
  updateProfile: async (req, res) => {
    try {
      const inf = req.influencer;
      const { name, phone, niche, location, bio, socialHandles, preferences } = req.body;

      if (name !== undefined) inf.name = name;
      if (phone !== undefined) inf.phone = phone;
      if (niche !== undefined) inf.niche = niche;
      if (location !== undefined) inf.location = location;
      if (bio !== undefined) inf.bio = bio;
      if (Array.isArray(socialHandles)) {
        // Every field socialHandleSchema defines is mapped here. The list used to stop at
        // followerCount, so username / displayName / bio / postsCount / followingCount —
        // all of them read off the profile screenshot by the OCR service and all of them
        // shown on the super-admin roster — were silently dropped on every save, and the
        // creator watched their auto-filled values disappear.
        inf.socialHandles = socialHandles.map((h) => ({
          platform: h.platform || '',
          url: h.url || '',
          username: h.username || '',
          displayName: h.displayName || '',
          bio: h.bio || '',
          postsCount: Number(h.postsCount) || 0,
          followerCount: Number(h.followerCount) || 0,
          followingCount: Number(h.followingCount) || 0,
          screenshotUrl: h.screenshotUrl || '',
          engagementRate: Number(h.engagementRate) || 0,
          avgImpressions: Number(h.avgImpressions) || 0,
          lastSyncDate: h.lastSyncDate ? new Date(h.lastSyncDate) : new Date(),
        }));
      }

      if (preferences && typeof preferences === 'object' && !Array.isArray(preferences)) {
        // Merged field by field: each screen saves only the subset it renders, so a
        // blind assign would wipe preferences the influencer set somewhere else.
        const current = inf.preferences || {};
        const merged = {
          language: current.language,
          emailNotifications: current.emailNotifications,
          smsNotifications: current.smsNotifications,
          marketingEmails: current.marketingEmails,
        };
        if (typeof preferences.language === 'string' && preferences.language.trim()) {
          merged.language = preferences.language.trim();
        }
        if (preferences.emailNotifications !== undefined) merged.emailNotifications = Boolean(preferences.emailNotifications);
        if (preferences.smsNotifications !== undefined) merged.smsNotifications = Boolean(preferences.smsNotifications);
        if (preferences.marketingEmails !== undefined) merged.marketingEmails = Boolean(preferences.marketingEmails);
        inf.preferences = merged;
      }

      // Toggling a notification preference must never resubmit an account for
      // approval, so the promotion below only runs when the request actually
      // touched the onboarding profile itself.
      const touchedProfile =
        name !== undefined ||
        phone !== undefined ||
        niche !== undefined ||
        location !== undefined ||
        bio !== undefined ||
        Array.isArray(socialHandles);

      const hasHandles = (inf.socialHandles || []).length > 0;
      if (touchedProfile && hasHandles && (inf.status === 'incomplete' || inf.status === 'rejected')) {
        inf.status = 'pending';
        inf.rejectionReason = '';
      }

      await inf.save();
      res.json({ ok: true, influencer: publicInfluencer(inf) });
    } catch (error) {
      console.error('[influencer:updateProfile]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // PUT /api/influencer-portal/profile/password
  changePassword: async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;
      if (!currentPassword || !newPassword) {
        return res.status(400).json({ message: 'Current password and new password are required' });
      }

      // Check current password
      const match = await bcrypt.compare(currentPassword, req.influencer.passwordHash);
      if (!match) {
        return res.status(401).json({ message: 'Incorrect current password' });
      }

      // Hash new password
      const passwordHash = await bcrypt.hash(newPassword, 10);
      req.influencer.passwordHash = passwordHash;
      await req.influencer.save();

      res.json({ ok: true, message: 'Password updated successfully' });
    } catch (error) {
      console.error('[influencer:changePassword]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/auth/forgot-password
  forgotPassword: async (req, res) => {
    try {
      const email = String(req.body.email || '').toLowerCase().trim();
      if (!email) {
        return res.status(400).json({ message: 'Email is required' });
      }

      const influencer = await Influencer.findOne({ email });

      // Return generic success to prevent account enumeration attacks
      if (!influencer || !influencer.isVerified) {
        return res.json({ message: 'If that email exists, a password reset link has been sent.' });
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

      influencer.passwordResetToken = hashedToken;
      influencer.passwordResetExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
      await influencer.save();

      const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim();
      const resetUrl = `${frontendUrl}/influencer/reset-password/${rawToken}`;

      const sent = await sendInfluencerPasswordResetEmail(influencer.email, resetUrl, influencer.name);
      if (!sent) {
        console.log(`\n==================================================`);
        console.log(`[DEV BYPASS] SMTP not configured. Influencer Password Reset URL for ${influencer.email} is:\n${resetUrl}`);
        console.log(`==================================================\n`);
        return res.json({ message: 'If that email exists, a password reset link has been sent.' });
      }

      res.json({ message: 'If that email exists, a password reset link has been sent.' });
    } catch (error) {
      console.error('[influencer:forgotPassword]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // POST /api/influencer-portal/auth/reset-password/:token
  resetPassword: async (req, res) => {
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
      const influencer = await Influencer.findOne({
        passwordResetToken: hashedToken,
        passwordResetExpires: { $gt: new Date() }
      });

      if (!influencer) {
        return res.status(400).json({ message: 'Reset token is invalid or has expired' });
      }

      // Hash new password
      const passwordHash = await bcrypt.hash(password, 10);
      influencer.passwordHash = passwordHash;
      influencer.passwordResetToken = undefined;
      influencer.passwordResetExpires = undefined;
      influencer.passwordChangedAt = new Date();
      await influencer.save();

      res.json({ message: 'Password has been reset successfully. You can now log in.' });
    } catch (error) {
      console.error('[influencer:resetPassword]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // GET /api/influencer-portal/auth/reset-password/:token/verify
  verifyResetToken: async (req, res) => {
    try {
      const { token } = req.params;
      const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
      const influencer = await Influencer.findOne({
        passwordResetToken: hashedToken,
        passwordResetExpires: { $gt: new Date() }
      });

      if (!influencer) {
        return res.status(400).json({ valid: false, message: 'Token is invalid or has expired' });
      }

      res.json({ valid: true, message: 'Token is valid' });
    } catch (error) {
      console.error('[influencer:verifyResetToken]', error.message);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = { influencerAuthController, publicInfluencer };
