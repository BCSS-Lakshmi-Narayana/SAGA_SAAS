const mongoose = require('mongoose');

const policeRssKeywordSchema = new mongoose.Schema({
  keyword:    { type: String, required: true, unique: true, trim: true, lowercase: true },
  is_active:  { type: Boolean, default: true },
  source:     { type: String, enum: ['user', 'config'], default: 'user' },
  added_by:   { type: String, default: '' },
  created_at: { type: Date, default: Date.now },
}, { collection: 'police_rsskeywords' });

module.exports = mongoose.model('PoliceRssKeyword', policeRssKeywordSchema);
