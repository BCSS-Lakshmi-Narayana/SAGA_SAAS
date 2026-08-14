const nodemailer = require('nodemailer');
const SmtpConfig = require('../models/SmtpConfig');
const crypto = require('crypto');
const path = require('path');
const logger = require('./logger');

const ENCRYPTION_KEY = (process.env.JWT_SECRET || 'your-secret-key').padEnd(32, '0').slice(0, 32);

function decrypt(text) {
  if (!text) return '';
  let textParts = text.split(':');
  if (textParts.length !== 2) return text;
  let iv = Buffer.from(textParts.shift(), 'hex');
  let encryptedText = Buffer.from(textParts.join(':'), 'hex');
  let decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(ENCRYPTION_KEY), iv);
  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);
  return decrypted.toString();
}

/**
 * Create a transporter dynamically based on Super Admin database config or env fallback.
 */
const createTransporter = async () => {
  try {
    const config = await SmtpConfig.findOne({ enabled: true });
    if (config) {
      const host = config.host;
      const port = config.port;
      const secure = config.encryption === 'SSL';
      const user = config.username;
      const pass = decrypt(config.password);

      if (host && user && pass) {
        return nodemailer.createTransport({
          host,
          port,
          secure,
          auth: { user, pass },
          tls: {
            rejectUnauthorized: false
          }
        });
      }
    }
  } catch (err) {
    logger.error('SMTP', err);
  }

  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = process.env.SMTP_SECURE === 'true';
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  console.log('[SMTP DEBUG] createTransporter variables:', { host, user, pass: pass ? '***' : undefined });

  if (!host || !user || !pass) {
    console.warn('[SMTP] Configuration details missing; cannot instantiate nodemailer transporter.');
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    tls: {
      rejectUnauthorized: false
    }
  });
};

/**
 * Send one-time OTP verification code.
 */
const sendSuperAdminOtpEmail = async (toEmail, otpCode, userName) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send Super Admin OTP email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-SUPER-ADMIN';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#1e3a5f 0%,#1e40af 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:#93c5fd; margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .otp-box { background:#f8fafc; border:2px dashed #1e40af; padding:20px; text-align:center; font-size:32px; font-weight:bold; letter-spacing:6px; color:#1e293b; border-radius:8px; margin:20px 0; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA SUPER ADMIN</h1>
      <p>Verification Required</p>
    </div>
    <div class="body">
      <p>Hello <strong>${userName || 'Super Admin'}</strong>,</p>
      <p>Your one-time verification code (OTP) for the Super Admin panel is:</p>
      <div class="otp-box">${otpCode}</div>
      <p style="font-size:12px; color:#64748b;">This code is valid for <strong>10 minutes</strong>. If you did not request this code, please secure your account immediately.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Super Admin Panel
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: 'SAGA SUPER ADMIN — Verification Code (OTP)',
      html,
    });
    console.log(`[SMTP] Super Admin OTP email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

/**
 * Send password-reset link.
 */
const sendSuperAdminPasswordResetEmail = async (toEmail, resetUrl, userName) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send Super Admin password reset email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-SUPER-ADMIN';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#1e3a5f 0%,#1e40af 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:#93c5fd; margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .btn { display:inline-block; background:linear-gradient(135deg,#1e3a5f,#1e40af); color:#ffffff; font-weight:bold; text-decoration:none; padding:12px 32px; border-radius:8px; font-size:14px; margin:20px 0; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
    .code { background:#f1f5f9; padding:2px 8px; border-radius:4px; font-family:monospace; font-size:13px; word-break: break-all; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA SUPER ADMIN</h1>
      <p>Password Reset Request</p>
    </div>
    <div class="body">
      <p>Hello <strong>${userName || 'Super Admin'}</strong>,</p>
      <p>We received a request to reset the password for your Super Admin account. Click the button below to set a new password:</p>
      <p style="text-align:center;">
        <a href="${resetUrl}" class="btn" style="color: #ffffff;">Reset My Password</a>
      </p>
      <p style="font-size:12px; color:#64748b;">
        If the button doesn't work, copy and paste this link into your browser:<br/>
        <span class="code">${resetUrl}</span>
      </p>
      <p style="font-size:12px; color:#64748b;">This link expires in <strong>30 minutes</strong>. If you didn't request a password reset, you can safely ignore this email.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Super Admin Panel
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: 'SAGA SUPER ADMIN — Password Reset Request',
      html,
    });
    console.log(`[SMTP] Super Admin password reset email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

/**
 * Send one-time OTP verification code to influencer.
 */
const sendInfluencerOtpEmail = async (toEmail, otpCode, name) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send Influencer OTP email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-INFLUENCER-PORTAL';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#FF7A18 0%,#FF5E00 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:rgba(255,255,255,0.8); margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .otp-box { background:#f8fafc; border:2px dashed #FF7A18; padding:20px; text-align:center; font-size:32px; font-weight:bold; letter-spacing:6px; color:#1e293b; border-radius:8px; margin:20px 0; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA INFLUENCER PORTAL</h1>
      <p>Verify Your Email</p>
    </div>
    <div class="body">
      <p>Hello <strong>${name || 'Creator'}</strong>,</p>
      <p>Thank you for registering at the SAGA Influencer Portal. Please verify your email using the following one-time verification code (OTP):</p>
      <div class="otp-box">${otpCode}</div>
      <p style="font-size:12px; color:#64748b;">This code is valid for <strong>10 minutes</strong>. If you did not register for an account, you can safely ignore this email.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Influencer Portal
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: 'SAGA INFLUENCER PORTAL — Verification Code (OTP)',
      html,
    });
    console.log(`[SMTP] Influencer OTP email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

/**
 * Send campaign registration email to influencer.
 */
const sendCampaignRegistrationEmail = async (toEmail, userName, campaignTitle, offerType, amount) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send campaign registration email'));
    return false;
  }
  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-INFLUENCER-PORTAL';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#FF7A18 0%,#FF5E00 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:rgba(255,255,255,0.8); margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA INFLUENCER PORTAL</h1>
      <p>Campaign Application Received</p>
    </div>
    <div class="body">
      <p>Hello <strong>${userName || 'Creator'}</strong>,</p>
      <p>Your application for the campaign <strong>"${campaignTitle}"</strong> has been successfully received.</p>
      <p><strong>Application Details:</strong></p>
      <ul>
        <li><strong>Campaign:</strong> ${campaignTitle}</li>
        <li><strong>Type:</strong> ${offerType === 'fixed' ? 'Fixed Offer' : 'Bidding Auction'}</li>
        <li><strong>Amount:</strong> ₹${amount}</li>
      </ul>
      <p style="font-size:12px; color:#64748b;">The super administrator will review your submission and notify you if your application is approved or awarded.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Influencer Portal
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: `SAGA INFLUENCER PORTAL — Campaign Applied: ${campaignTitle}`,
      html,
    });
    console.log(`[SMTP] Campaign registration email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};


/**
 * Send email verification success notification to influencer.
 */
const sendInfluencerVerifiedEmail = async (toEmail, userName) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send Influencer verified email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-INFLUENCER-PORTAL';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#FF7A18 0%,#FF5E00 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:rgba(255,255,255,0.8); margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA INFLUENCER PORTAL</h1>
      <p>Account Verified Successfully</p>
    </div>
    <div class="body">
      <p>Hello <strong>${userName || 'Creator'}</strong>,</p>
      <p>Congratulations! Your email address has been successfully verified.</p>
      <p>You can now proceed to complete your profile inside the portal, submit your social media channels, and bid on brand and government campaigns.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Influencer Portal
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: 'SAGA INFLUENCER PORTAL — Email Verified Successfully',
      html,
    });
    console.log(`[SMTP] Influencer verified email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

/**
 * Send password-reset link to influencer.
 */
const sendInfluencerPasswordResetEmail = async (toEmail, resetUrl, userName) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send Influencer password reset email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-INFLUENCER-PORTAL';
  const fromEmail = transporter.options.auth.user;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { margin:0; padding:0; font-family: Arial, Helvetica, sans-serif; background:#f4f5f7; }
    .wrap { max-width:520px; margin:40px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.08); }
    .header { background:linear-gradient(135deg,#FF7A18 0%,#FF5E00 100%); padding:28px 32px; text-align:center; }
    .header h1 { color:#ffffff; margin:0; font-size:22px; letter-spacing:1px; }
    .header p { color:rgba(255,255,255,0.8); margin:6px 0 0; font-size:11px; text-transform:uppercase; letter-spacing:2px; }
    .body { padding:32px; color:#334155; line-height:1.7; font-size:14px; }
    .btn { display:inline-block; background:linear-gradient(135deg,#FF7A18,#FF5E00); color:#ffffff; font-weight:bold; text-decoration:none; padding:12px 32px; border-radius:8px; font-size:14px; margin:20px 0; }
    .footer { padding:20px 32px; background:#f8fafc; text-align:center; font-size:11px; color:#94a3b8; }
    .code { background:#f1f5f9; padding:2px 8px; border-radius:4px; font-family:monospace; font-size:13px; word-break: break-all; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>SAGA INFLUENCER PORTAL</h1>
      <p>Password Reset Request</p>
    </div>
    <div class="body">
      <p>Hello <strong>${userName || 'Creator'}</strong>,</p>
      <p>We received a request to reset the password for your SAGA Influencer Portal account. Click the button below to set a new password:</p>
      <p style="text-align:center;">
        <a href="${resetUrl}" class="btn" style="color: #ffffff;">Reset My Password</a>
      </p>
      <p style="font-size:12px; color:#64748b;">
        If the button doesn't work, copy and paste this link into your browser:<br/>
        <span class="code">${resetUrl}</span>
      </p>
      <p style="font-size:12px; color:#64748b;">This link expires in <strong>30 minutes</strong>. If you didn't request a password reset, you can safely ignore this email.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} SAGA &bull; Influencer Portal
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: 'SAGA INFLUENCER PORTAL — Password Reset Request',
      html,
    });
    console.log(`[SMTP] Influencer password reset email sent to ${toEmail}: ${info.messageId}`);
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

/**
 * Send welcome email to a new tenant admin with login credentials.
 */
const sendTenantWelcomeEmail = async (toEmail, password, subdomainUrl, clientName, appName) => {
  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send welcome email'));
    return false;
  }
  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-ADMIN';
  const fromEmail = transporter.options.auth.user;
  const loginUrl = subdomainUrl || `https://${appName}.saga.in`;
  
  const html = `
    <div style="background-color: #F3F4F6; padding: 40px 10px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align: left;">
      <table cellpadding="0" cellspacing="0" border="0" width="100%" style="width: 100%; max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 20px; overflow: hidden; box-shadow: 0 16px 40px rgba(30, 46, 90, 0.08); border: 1px solid #E5E7EB;">
        <!-- Premium Header containing Logo -->
        <tr>
          <td style="background-color: #ffffff; padding: 20px 30px 12px 30px; text-align: center; border-bottom: 1px solid #F3F4F6;">
            <div style="display: inline-block;">
              <img src="cid:sagasuperlogo" alt="SAGA Logo" width="220" height="60" style="display: block; margin: 0 auto; border: 0; max-width: 100%; height: auto;" />
            </div>
          </td>
        </tr>
        <!-- Main Content -->
        <tr>
          <td style="padding: 16px 30px 40px 30px;">
            <h1 style="color: #1E2D5A; font-size: 24px; font-weight: 800; margin: 0 0 16px 0; line-height: 1.3; letter-spacing: -0.02em;">
              Welcome to Your Blura Saga Workspace
            </h1>
            <p style="color: #4B5563; font-size: 15px; line-height: 1.6; margin: 0 0 28px 0;">
              Hi <strong>${clientName}</strong>,
            </p>
            <p style="color: #4B5563; font-size: 15px; line-height: 1.6; margin: 0 0 28px 0;">
              We are pleased to inform you that your workspace has been successfully created and configured.
            </p>
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td style="background-color: #F8FAFC; border-top: 1px solid #E2E8F0; padding: 24px 30px; text-align: center; color: #64748B; font-size: 11px; font-weight: 500; letter-spacing: 0.2px;">
            © ${new Date().getFullYear()} BLURA SAGA · Secure Multitenant SaaS Orchestration
          </td>
        </tr>
      </table>
    </div>
  `;

  try {
    const logoPath = path.join(__dirname, 'Logo.png');
    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: `BLURA SAGA — ${appName} Registration Successful`,
      html,
      attachments: [{
        filename: 'logo.png',
        path: logoPath,
        cid: 'sagasuperlogo'
      }]
    });
    return true;
  } catch (err) {
    logger.error('SMTP', err);
    return false;
  }
};

module.exports = {
  sendSuperAdminOtpEmail,
  sendSuperAdminPasswordResetEmail,
  sendInfluencerOtpEmail,
  sendCampaignRegistrationEmail,
  sendInfluencerVerifiedEmail,
  sendInfluencerPasswordResetEmail,
  sendTenantWelcomeEmail,
};
