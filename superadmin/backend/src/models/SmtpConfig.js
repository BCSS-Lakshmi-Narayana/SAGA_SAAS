const mongoose = require('mongoose');

const smtpConfigSchema = new mongoose.Schema(
  {
    mailDriver: { type: String, default: 'SMTP' },
    host: { type: String, default: '' },
    port: { type: Number, default: 587 },
    encryption: { type: String, default: 'TLS' }, // TLS, SSL, None
    username: { type: String, default: '' },
    password: { type: String, default: '' },
    senderName: { type: String, default: '' },
    senderEmail: { type: String, default: '' },
    replyToEmail: { type: String, default: '' },
    timeout: { type: Number, default: 30 },
    enabled: { type: Boolean, default: false }
  },
  { collection: 'smtp_config', timestamps: true }
);

module.exports = mongoose.model('SmtpConfig', smtpConfigSchema);
