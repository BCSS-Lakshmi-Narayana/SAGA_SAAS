const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const Influencer = require('../models/Influencer');
const { sendInfluencerOtpEmail, sendInfluencerVerifiedEmail } = require('../utils/mailer');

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

      console.log('[REGISTER INFLUENCER] Sending OTP to:', influencer.email);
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
      console.error('[influencer:register]', error.message);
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
  updateProfile: async (req, res) => {
    try {
      const inf = req.influencer;
      const { name, phone, niche, location, bio, socialHandles } = req.body;

      if (name !== undefined) inf.name = name;
      if (phone !== undefined) inf.phone = phone;
      if (niche !== undefined) inf.niche = niche;
      if (location !== undefined) inf.location = location;
      if (bio !== undefined) inf.bio = bio;
      if (Array.isArray(socialHandles)) {
        inf.socialHandles = socialHandles.map((h) => ({
          platform: h.platform || '',
          url: h.url || '',
          followerCount: Number(h.followerCount) || 0,
          screenshotUrl: h.screenshotUrl || '',
          engagementRate: Number(h.engagementRate) || 0,
          avgImpressions: Number(h.avgImpressions) || 0,
          lastSyncDate: h.lastSyncDate ? new Date(h.lastSyncDate) : new Date(),
        }));
      }

      const hasHandles = (inf.socialHandles || []).length > 0;
      if (hasHandles && (inf.status === 'incomplete' || inf.status === 'rejected')) {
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
};

module.exports = { influencerAuthController, publicInfluencer };
