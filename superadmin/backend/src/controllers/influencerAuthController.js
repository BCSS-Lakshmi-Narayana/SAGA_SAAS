const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Influencer = require('../models/Influencer');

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
      const passwordHash = await bcrypt.hash(password, 10);
      const influencer = await Influencer.create({
        email: String(email).toLowerCase().trim(),
        passwordHash,
        name: name || '',
        status: 'incomplete',
      });
      res.status(201).json({ ok: true, token: signToken(influencer), influencer: publicInfluencer(influencer) });
    } catch (error) {
      console.error('[influencer:register]', error.message);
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
};

module.exports = { influencerAuthController, publicInfluencer };
