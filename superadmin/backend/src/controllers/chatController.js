const ChatMessage = require('../models/ChatMessage');
const Influencer = require('../models/Influencer');

const chatController = {
  // Influencer side: list messages for the current influencer
  listPortalMessages: async (req, res) => {
    try {
      const influencerId = req.influencer._id;
      // Fetch messages
      const messages = await ChatMessage.find({ influencerId })
        .sort({ createdAt: 1 })
        .lean();
      
      // Mark admin-sent messages as read only if requested
      if (req.query.markRead === 'true') {
        await ChatMessage.updateMany(
          { influencerId, sender: 'admin', read: false },
          { $set: { read: true } }
        );
      }

      res.json({ ok: true, messages });
    } catch (error) {
      console.error('[chat:listPortalMessages]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // Influencer side: send message
  sendPortalMessage: async (req, res) => {
    try {
      const influencerId = req.influencer._id;
      const { text } = req.body;

      if (!text || !text.trim()) {
        return res.status(400).json({ message: 'Message text is required' });
      }

      const message = await ChatMessage.create({
        influencerId,
        sender: 'influencer',
        text: text.trim(),
        read: false
      });

      res.status(201).json({ ok: true, message });
    } catch (error) {
      console.error('[chat:sendPortalMessage]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // Admin side: list messages for a specific influencer
  listAdminMessages: async (req, res) => {
    try {
      const { influencerId } = req.params;
      const messages = await ChatMessage.find({ influencerId })
        .sort({ createdAt: 1 })
        .lean();

      // Mark influencer-sent messages as read only if requested
      if (req.query.markRead === 'true') {
        await ChatMessage.updateMany(
          { influencerId, sender: 'influencer', read: false },
          { $set: { read: true } }
        );
      }

      res.json({ ok: true, messages });
    } catch (error) {
      console.error('[chat:listAdminMessages]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // Admin side: send message to a specific influencer
  sendAdminMessage: async (req, res) => {
    try {
      const { influencerId } = req.params;
      const { text } = req.body;

      if (!text || !text.trim()) {
        return res.status(400).json({ message: 'Message text is required' });
      }

      const message = await ChatMessage.create({
        influencerId,
        sender: 'admin',
        text: text.trim(),
        read: false
      });

      res.status(201).json({ ok: true, message });
    } catch (error) {
      console.error('[chat:sendAdminMessage]', error.message);
      res.status(500).json({ message: error.message });
    }
  },

  // Admin side: get unread message counts for all influencers
  getUnreadCounts: async (req, res) => {
    try {
      const unread = await ChatMessage.aggregate([
        { $match: { sender: 'influencer', read: false } },
        { $group: { _id: '$influencerId', count: { $sum: 1 } } }
      ]);
      
      const counts = {};
      unread.forEach(item => {
        counts[item._id] = item.count;
      });

      res.json({ ok: true, counts });
    } catch (error) {
      console.error('[chat:getUnreadCounts]', error.message);
      res.status(500).json({ message: error.message });
    }
  }
};

module.exports = chatController;
