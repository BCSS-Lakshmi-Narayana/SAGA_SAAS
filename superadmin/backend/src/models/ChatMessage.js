const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema(
  {
    influencerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Influencer', required: true, index: true },
    sender: { type: String, enum: ['influencer', 'admin'], required: true },
    text: { type: String, required: true },
    read: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'chat_messages' }
);

module.exports = mongoose.model('ChatMessage', chatMessageSchema);
