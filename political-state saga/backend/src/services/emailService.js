const nodemailer = require('nodemailer');

const sendAlertEmail = async (smtpConfig, toEmails, alertData) => {
  try {
    if (!smtpConfig.host || !smtpConfig.username || !smtpConfig.password) {
      console.warn("SMTP not configured, email not sent");
      return false;
    }

    const transporter = nodemailer.createTransport({
      host: smtpConfig.host,
      port: smtpConfig.port,
      secure: smtpConfig.port === 465, // true for 465, false for other ports
      auth: {
        user: smtpConfig.username,
        pass: smtpConfig.password,
      },
    });

    const riskColor = alertData.risk_level === 'high' ? '#dc2626' : '#f59e0b';

    const htmlBody = `
      <html>
          <head>
              <style>
                  body { font-family: Arial, sans-serif; }
                  .header { background: #dc2626; color: white; padding: 20px; }
                  .content { padding: 20px; }
                  .risk-high { color: #dc2626; font-weight: bold; }
                  .risk-medium { color: #f59e0b; font-weight: bold; }
                  .info { margin: 10px 0; }
                  .label { font-weight: bold; }
              </style>
          </head>
          <body>
              <div class="header">
                  <h1>BLURA HUB Security Alert</h1>
              </div>
              <div class="content">
                  <h2 style="color: ${riskColor}">${alertData.risk_level.toUpperCase()} RISK DETECTED</h2>
                  
                  <div class="info">
                      <span class="label">Platform:</span> ${alertData.platform.toUpperCase()}
                  </div>
                  
                  <div class="info">
                      <span class="label">Author:</span> ${alertData.author}
                  </div>
                  
                  <div class="info">
                      <span class="label">Content URL:</span> <a href="${alertData.content_url}">${alertData.content_url}</a>
                  </div>
                  
                  <div class="info">
                      <span class="label">Description:</span> ${alertData.description}
                  </div>
                  
                  <div class="info">
                      <span class="label">Triggered Keywords:</span> ${alertData.triggered_keywords.join(', ')}
                  </div>
                  
                  <div class="info">
                      <span class="label">Alert Time:</span> ${alertData.created_at}
                  </div>
                  
                  <p style="margin-top: 30px;">
                      <strong>Action Required:</strong> Please review this alert in the Blura Hub dashboard immediately.
                  </p>
              </div>
          </body>
      </html>
    `;

    const info = await transporter.sendMail({
      from: smtpConfig.username,
      to: toEmails.join(', '),
      subject: `[BLURA HUB] ${alertData.risk_level.toUpperCase()} Risk Alert`,
      html: htmlBody,
    });

    console.log(`Alert email sent to ${toEmails}: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`Failed to send alert email: ${error.message}`);
    return false;
  }
};

const sendPasswordResetEmail = async (smtpConfig, toEmail, resetUrl, userName) => {
  try {
    const host = smtpConfig?.host || process.env.SMTP_HOST;
    const port = smtpConfig?.port || parseInt(process.env.SMTP_PORT || '587', 10);
    const username = smtpConfig?.username || process.env.SMTP_USER;
    const password = smtpConfig?.password || process.env.SMTP_PASS;

    if (!host || !username || !password) {
      console.warn(`\n[DEV BYPASS] SMTP not configured. Password Reset URL for ${toEmail} is:\n${resetUrl}\n`);
      return false;
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: {
        user: username,
        pass: password,
      },
      tls: {
        rejectUnauthorized: false
      }
    });

    const htmlBody = `
      <html>
          <head>
              <style>
                  body { font-family: Arial, sans-serif; background-color: #f4f5f7; margin: 0; padding: 0; }
                  .wrap { max-width: 520px; margin: 40px auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 12px rgba(0,0,0,0.08); border: 1px solid #e2e8f0; }
                  .header { background: #1e3a5f; color: white; padding: 24px; text-align: center; }
                  .header h2 { margin: 0; font-size: 20px; letter-spacing: 1px; }
                  .content { padding: 30px; color: #334155; line-height: 1.6; font-size: 14px; }
                  .btn { display: inline-block; background: #1e3a5f; color: #ffffff !important; font-weight: bold; text-decoration: none; padding: 12px 32px; border-radius: 8px; font-size: 14px; margin: 20px 0; }
                  .footer { padding: 20px; background: #f8fafc; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
                  .code { background: #f1f5f9; padding: 4px 8px; border-radius: 4px; font-family: monospace; font-size: 12px; word-break: break-all; color: #0f172a; }
              </style>
          </head>
          <body>
              <div class="wrap">
                  <div class="header">
                      <h2>BLURA HUB</h2>
                  </div>
                  <div class="content">
                      <p>Hello <strong>${userName || 'User'}</strong>,</p>
                      <p>We received a request to reset the password for your account. Click the button below to set a new password:</p>
                      <p style="text-align: center;">
                          <a href="${resetUrl}" class="btn">Reset My Password</a>
                      </p>
                      <p style="font-size: 12px; color: #64748b;">
                          If the button doesn't work, copy and paste this link into your browser:<br/>
                          <span class="code">${resetUrl}</span>
                      </p>
                      <p style="font-size: 12px; color: #64748b; margin-top: 20px;">
                          This link expires in <strong>30 minutes</strong>. If you didn't request a password reset, you can safely ignore this email.
                      </p>
                  </div>
                  <div class="footer">
                      &copy; ${new Date().getFullYear()} Blura Hub &bull; Secure Connection
                  </div>
              </div>
          </body>
      </html>
    `;

    const info = await transporter.sendMail({
      from: `"${process.env.SMTP_FROM_NAME || 'BLURA HUB'}" <${username}>`,
      to: toEmail,
      subject: `[BLURA HUB] Password Reset Request`,
      html: htmlBody,
    });

    console.log(`Password reset email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`Failed to send password reset email: ${error.message}`);
    return false;
  }
};

module.exports = {
  sendAlertEmail,
  sendPasswordResetEmail
};
