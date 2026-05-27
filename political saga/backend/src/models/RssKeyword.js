const mongoose = require('mongoose');

const rssKeywordSchema = new mongoose.Schema({
  keyword:    { type: String, required: true, unique: true, trim: true, lowercase: true },
  is_active:  { type: Boolean, default: true },
  source:     { type: String, enum: ['user', 'config'], default: 'user' },
  added_by:   { type: String, default: '' },
  created_at: { type: Date, default: Date.now },
});

rssKeywordSchema.index({ is_active: 1 });

module.exports = mongoose.model('RssKeyword', rssKeywordSchema);
