const nodemailer = require('nodemailer');
const { getTenantContext } = require('../config/tenantContext');

// Mail goes out under the tenant's own Application Name (Super Admin branding),
// never a vendor wordmark: one backend sends for every tenant.
const brandName = () => {
  const t = (getTenantContext() || {}).tenant || {};
  return String((t.branding && t.branding.app_name) || t.name || process.env.SMTP_FROM_NAME || 'Political Watch').trim();
};
// Alert fields are scraped text; escape them before they enter the HTML body.
const esc = (v) => String(v === null || v === undefined ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeHref = (u) => (/^https?:\/\//i.test(String(u || '')) ? esc(u) : '#');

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
    const brand = brandName();
    const risk = esc(String(alertData.risk_level || '').toUpperCase());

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
                  <h1>${esc(brand)} Alert</h1>
              </div>
              <div class="content">
                  <h2 style="color: ${riskColor}">${risk} RISK DETECTED</h2>
                  
                  <div class="info">
                      <span class="label">Platform:</span> ${esc(String(alertData.platform || '').toUpperCase())}
                  </div>
                  
                  <div class="info">
                      <span class="label">Author:</span> ${esc(alertData.author)}
                  </div>
                  
                  <div class="info">
                      <span class="label">Content URL:</span> <a href="${safeHref(alertData.content_url)}">${esc(alertData.content_url)}</a>
                  </div>
                  
                  <div class="info">
                      <span class="label">Description:</span> ${esc(alertData.description)}
                  </div>
                  
                  <div class="info">
                      <span class="label">Triggered Keywords:</span> ${esc((alertData.triggered_keywords || []).join(', '))}
                  </div>
                  
                  <div class="info">
                      <span class="label">Alert Time:</span> ${esc(alertData.created_at)}
                  </div>
                  
                  <p style="margin-top: 30px;">
                      <strong>Action Required:</strong> Please review this alert in the ${esc(brand)} dashboard immediately.
                  </p>
              </div>
          </body>
      </html>
    `;

    const info = await transporter.sendMail({
      from: `"${brand.replace(/"/g, '')}" <${smtpConfig.username}>`,
      to: toEmails.join(', '),
      subject: `[${brand}] ${risk} Risk Alert`,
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
      if (process.env.NODE_ENV === 'production') {
        console.warn(`[Email] SMTP not configured: password reset mail for ${toEmail} not sent.`);
      } else {
        console.warn(`\n[DEV BYPASS] SMTP not configured. Password Reset URL for ${toEmail} is:\n${resetUrl}\n`);
      }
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
                      <h2>${esc(brandName())}</h2>
                  </div>
                  <div class="content">
                      <p>Hello <strong>${esc(userName || 'User')}</strong>,</p>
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
                      &copy; ${new Date().getFullYear()} ${esc(brandName())} &bull; Secure Connection
                  </div>
              </div>
          </body>
      </html>
    `;

    const info = await transporter.sendMail({
      from: `"${brandName().replace(/"/g, '')}" <${username}>`,
      to: toEmail,
      subject: `[${brandName()}] Password Reset Request`,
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
