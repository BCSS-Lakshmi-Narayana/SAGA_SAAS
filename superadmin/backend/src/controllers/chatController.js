const ChatMessage = require('../models/ChatMessage');
const Influencer = require('../models/Influencer');
const { notifyInfluencer } = require('../services/notificationService');

const chatController = {
  // Influencer side: list messages for the current influencer
  listPortalMessages: async (req, res) => {
    try {
      const influencerId = req.influencer._id;
      // Fetch messages
      const messages = await ChatMessage.find({ influencerId })
        .sort({ createdAt: 1 })
        .lean();
      
      // Mark admin messages as read since influencer loaded the portal chat
      await ChatMessage.updateMany(
        { influencerId, sender: 'admin', read: false },
        { $set: { read: true, readAt: new Date() } }
      );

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
      const { text, attachments } = req.body;

      if ((!text || !text.trim()) && (!attachments || attachments.length === 0)) {
        return res.status(400).json({ message: 'Message text or attachment is required' });
      }

      const message = await ChatMessage.create({
        influencerId,
        sender: 'influencer',
        text: (text || '').trim(),
        attachments: attachments || [],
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

      // Mark influencer messages as read since admin opened the chat
      await ChatMessage.updateMany(
        { influencerId, sender: 'influencer', read: false },
        { $set: { read: true, readAt: new Date() } }
      );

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
      const { text, attachments } = req.body;

      if ((!text || !text.trim()) && (!attachments || attachments.length === 0)) {
        return res.status(400).json({ message: 'Message text or attachment is required' });
      }

      const message = await ChatMessage.create({
        influencerId,
        sender: 'admin',
        text: (text || '').trim(),
        attachments: attachments || [],
        read: false
      });

      // Notify the influencer in-app
      await notifyInfluencer(influencerId, {
        type: 'chat',
        title: 'New message from Support',
        body: (text || '').trim() || 'Sent an attachment',
        link: ''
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
  },

  // Upload attachment file
  uploadAttachment: async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: 'No file provided' });
      }

      const fileUrl = await require('../services/uploadedFiles')
        .offload('chat_attachments', req.file, `/uploads/chat/${req.file.filename}`);
      res.json({
        ok: true,
        attachment: {
          name: req.file.originalname,
          url: fileUrl,
          fileType: req.file.mimetype,
          size: req.file.size
        }
      });
    } catch (error) {
      console.error('[chat:uploadAttachment]', error.message);
      res.status(500).json({ message: error.message });
    }
  }
};

module.exports = chatController;
