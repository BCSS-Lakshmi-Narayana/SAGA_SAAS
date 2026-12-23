const nodemailer = require('nodemailer');
const SmtpConfig = require('../models/SmtpConfig');
const crypto = require('crypto');
const path = require('path');
const logger = require('./logger');

// SMTP passwords have their own key, so JWT_SECRET can be rotated without breaking
// email. JWT_SECRET is the fallback only so an install without SMTP_ENC_KEY keeps working.
const ENCRYPTION_KEY = (process.env.SMTP_ENC_KEY || process.env.JWT_SECRET).padEnd(32, '0').slice(0, 32);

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

// ── Tenant welcome email ────────────────────────────────────────────────────

// Tenant names, politician names and department names are operator-entered free
// text that lands inside markup here. Escaping keeps an apostrophe or an angle
// bracket from breaking the layout of every mail that carries it.
const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * The three tenant types the platform onboards. `political` and `state` are the
 * two monitoring scopes of the ONE merged Political Saga product (see
 * superAdminController.createTenant), so they share a product name and differ
 * only in what they watch — the email has to say which, or a state-party client
 * reads a mail describing constituency monitoring they did not buy.
 */
const TENANT_PRODUCTS = {
  police: {
    product: 'Police Saga',
    scope: 'Department & District Monitoring',
    accent: '#1D4ED8',
    accentSoft: '#EFF4FF',
  },
  political: {
    product: 'Political Saga',
    scope: 'Constituency Monitoring',
    accent: '#EA580C',
    accentSoft: '#FFF4ED',
  },
  state: {
    product: 'Political Saga',
    scope: 'Statewide Party Monitoring',
    accent: '#7C3AED',
    accentSoft: '#F5F1FE',
  },
};

/** Rows describing what this tenant actually monitors, per product type. */
const monitoringRowsFor = (type, { politicalConfig, stateConfig, policeConfig }) => {
  if (type === 'police') {
    const c = policeConfig || {};
    const districts = (c.districts || []).filter(Boolean);
    // A department can carry 30+ districts; a wall of them buries the rest of
    // the mail, so name the first few and count the remainder.
    const shown = districts.slice(0, 6).join(', ');
    const extra = districts.length > 6 ? ` +${districts.length - 6} more` : '';
    return [
      ['Department', c.department_name],
      ['Head of Department', c.commandant_name],
      ['State', c.state],
      ['Districts', districts.length ? `${shown}${extra}` : ''],
    ];
  }
  if (type === 'state') {
    const c = stateConfig || {};
    return [
      ['Party', c.party_name],
      ['State', c.state],
    ];
  }
  const c = politicalConfig || {};
  return [
    ['Representative', c.politician_name],
    ['Party', c.party_name],
    ['Constituency', c.constituency],
    ['State', c.state],
  ];
};

/**
 * Welcome a newly onboarded tenant admin with their workspace address, the
 * configuration that was provisioned for them, and their first-time credentials.
 *
 * Takes an options object rather than positional arguments: the mail now varies
 * by tenant type and carries three different config shapes, which no readable
 * positional signature survives.
 */
const sendTenantWelcomeEmail = async (options = {}) => {
  const {
    toEmail,
    password,
    loginUrl: loginUrlIn,
    clientName,
    appName,
    type = 'political',
    slug,
    plan,
    politicalConfig,
    stateConfig,
    policeConfig,
  } = options;

  const transporter = await createTransporter();
  if (!transporter) {
    logger.error('SMTP', new Error('Not configured — cannot send welcome email'));
    return false;
  }
  if (!toEmail) {
    logger.error('SMTP', new Error('No recipient — cannot send welcome email'));
    return false;
  }

  const fromName = process.env.SMTP_FROM_NAME || 'SAGA-ADMIN';
  const fromEmail = transporter.options.auth.user;
  const brand = TENANT_PRODUCTS[type] || TENANT_PRODUCTS.political;

  // The old fallback interpolated the display name straight into a hostname, so
  // a workspace called "Hyderabad City Police" produced a URL with spaces in it.
  // Prefer the slug the saga actually assigned; only ever slugify as a last resort.
  const host = slug || String(appName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const loginUrl = loginUrlIn || (host ? `https://${host}.saga.in` : 'https://saga.in');
  const workspaceDomain = loginUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');

  const detailRow = (label, value) => (value
    ? `<tr>
         <td style="padding: 9px 0; border-bottom: 1px solid #EEF1F5; color: #6B7280; font-size: 13px; width: 42%; vertical-align: top;">${esc(label)}</td>
         <td style="padding: 9px 0; border-bottom: 1px solid #EEF1F5; color: #111827; font-size: 13px; font-weight: 600; text-align: right;">${esc(value)}</td>
       </tr>`
    : '');

  const planLabel = plan ? String(plan).charAt(0).toUpperCase() + String(plan).slice(1) : '';
  const workspaceRows = [
    ['Workspace', appName],
    ['Product', `${brand.product} — ${brand.scope}`],
    ['Plan', planLabel],
    ['Web address', workspaceDomain],
  ].map(([l, v]) => detailRow(l, v)).join('');

  const monitoring = monitoringRowsFor(type, { politicalConfig, stateConfig, policeConfig });
  const monitoringRows = monitoring.map(([l, v]) => detailRow(l, v)).join('');

  const card = (title, rows) => (rows
    ? `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%; border:1px solid #E5E7EB; border-radius:12px; margin:0 0 20px 0;">
         <tr>
           <td style="padding:16px 20px 4px 20px;">
             <p style="margin:0 0 6px 0; color:${brand.accent}; font-size:10px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase;">${esc(title)}</p>
             <table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;">${rows}</table>
           </td>
         </tr>
       </table>`
    : '');

  // Credentials are only shown when a password was actually issued. When one was
  // not, saying nothing would leave the admin with a URL and no way in, so the
  // mail says explicitly where the password is coming from instead.
  const credentialsBlock = password
    ? `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%; background:${brand.accentSoft}; border:1px solid ${brand.accent}22; border-radius:12px; margin:0 0 20px 0;">
         <tr>
           <td style="padding:18px 20px;">
             <p style="margin:0 0 12px 0; color:${brand.accent}; font-size:10px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase;">Your sign-in details</p>
             <p style="margin:0 0 4px 0; color:#6B7280; font-size:12px;">Email</p>
             <p style="margin:0 0 12px 0; color:#111827; font-size:14px; font-weight:600; font-family:'SFMono-Regular',Consolas,monospace;">${esc(toEmail)}</p>
             <p style="margin:0 0 4px 0; color:#6B7280; font-size:12px;">Temporary password</p>
             <p style="margin:0 0 14px 0; color:#111827; font-size:16px; font-weight:700; letter-spacing:0.06em; font-family:'SFMono-Regular',Consolas,monospace;">${esc(password)}</p>
             <p style="margin:0; color:#6B7280; font-size:12px; line-height:1.6;">
               Please change this password after your first sign-in. Treat it as confidential — anyone holding it can reach your workspace data.
             </p>
           </td>
         </tr>
       </table>`
    : `<p style="color:#4B5563; font-size:14px; line-height:1.7; margin:0 0 20px 0;">
         Your administrator password is being shared with you separately for security reasons.
       </p>`;

  const html = `
    <div style="background-color: #F3F4F6; padding: 40px 10px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align: left;">
      <table cellpadding="0" cellspacing="0" border="0" width="100%" style="width: 100%; max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 20px; overflow: hidden; box-shadow: 0 16px 40px rgba(30, 46, 90, 0.08); border: 1px solid #E5E7EB;">
        <!-- Header -->
        <tr>
          <td style="background-color: #ffffff; padding: 20px 30px 12px 30px; text-align: center; border-bottom: 1px solid #F3F4F6;">
            <img src="cid:sagasuperlogo" alt="SAGA" width="220" height="60" style="display: block; margin: 0 auto; border: 0; max-width: 100%; height: auto;" />
          </td>
        </tr>
        <!-- Product band -->
        <tr>
          <td style="padding: 0;">
            <div style="height: 3px; background-color: ${brand.accent};"></div>
          </td>
        </tr>
        <!-- Main content -->
        <tr>
          <td style="padding: 28px 30px 8px 30px;">
            <p style="margin: 0 0 10px 0; color: ${brand.accent}; font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase;">
              ${esc(brand.product)} · ${esc(brand.scope)}
            </p>
            <h1 style="color: #1E2D5A; font-size: 24px; font-weight: 800; margin: 0 0 18px 0; line-height: 1.3; letter-spacing: -0.02em;">
              Your workspace is ready
            </h1>
            <p style="color: #4B5563; font-size: 15px; line-height: 1.7; margin: 0 0 14px 0;">
              Hi <strong>${esc(clientName || 'there')}</strong>,
            </p>
            <p style="color: #4B5563; font-size: 15px; line-height: 1.7; margin: 0 0 24px 0;">
              <strong>${esc(appName)}</strong> has been provisioned on ${esc(brand.product)} and is ready to use.
              Everything below has already been configured for you — here is what was set up and how to sign in.
            </p>

            ${card('Workspace', workspaceRows)}
            ${card('What you are monitoring', monitoringRows)}
            ${credentialsBlock}

            <!-- CTA -->
            <table cellpadding="0" cellspacing="0" border="0" style="margin: 4px 0 26px 0;">
              <tr>
                <td style="background-color: ${brand.accent}; border-radius: 10px;">
                  <a href="${esc(loginUrl)}" target="_blank"
                     style="display: inline-block; padding: 13px 30px; color: #ffffff; font-size: 14px; font-weight: 700; text-decoration: none; letter-spacing: 0.01em;">
                    Sign in to your workspace
                  </a>
                </td>
              </tr>
            </table>
            <p style="color: #9CA3AF; font-size: 12px; line-height: 1.6; margin: 0 0 26px 0;">
              Or open <a href="${esc(loginUrl)}" style="color: ${brand.accent}; text-decoration: none; font-weight: 600;">${esc(workspaceDomain)}</a> in your browser.
            </p>

            <!-- Getting started -->
            <p style="margin: 0 0 10px 0; color: #1E2D5A; font-size: 13px; font-weight: 700;">Getting started</p>
            <table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%; margin: 0 0 8px 0;">
              <tr><td style="padding: 5px 0; color: #4B5563; font-size: 13px; line-height: 1.6;">1 &nbsp;Sign in and set a new password.</td></tr>
              <tr><td style="padding: 5px 0; color: #4B5563; font-size: 13px; line-height: 1.6;">2 &nbsp;Review your monitoring keywords and sources under Settings.</td></tr>
              <tr><td style="padding: 5px 0; color: #4B5563; font-size: 13px; line-height: 1.6;">3 &nbsp;Invite your team and set their access levels.</td></tr>
            </table>
          </td>
        </tr>
        <!-- Support -->
        <tr>
          <td style="padding: 14px 30px 26px 30px;">
            <p style="color: #6B7280; font-size: 13px; line-height: 1.7; margin: 0; padding-top: 18px; border-top: 1px solid #F3F4F6;">
              Need a hand getting started? Reply to this email and our team will help you.
            </p>
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td style="background-color: #F8FAFC; border-top: 1px solid #E2E8F0; padding: 24px 30px; text-align: center; color: #64748B; font-size: 11px; font-weight: 500; letter-spacing: 0.2px;">
            © ${new Date().getFullYear()} BLURA SAGA
          </td>
        </tr>
      </table>
    </div>
  `;

  // Plain-text alternative: some government and departmental mail clients strip
  // HTML outright, and an HTML-only mail also scores worse with spam filters.
  const textLines = [
    `${brand.product} — ${brand.scope}`,
    '',
    `Hi ${clientName || 'there'},`,
    '',
    `${appName} has been provisioned and is ready to use.`,
    '',
    'WORKSPACE',
    `  Workspace: ${appName}`,
    `  Product:   ${brand.product} — ${brand.scope}`,
    planLabel ? `  Plan:      ${planLabel}` : '',
    `  Address:   ${loginUrl}`,
    '',
    'WHAT YOU ARE MONITORING',
    ...monitoring.filter(([, v]) => v).map(([l, v]) => `  ${l}: ${v}`),
    '',
    ...(password
      ? ['SIGN-IN DETAILS', `  Email:    ${toEmail}`, `  Password: ${password}`, '',
         '  Please change this password after your first sign-in.']
      : ['Your administrator password is being shared with you separately.']),
    '',
    `Sign in: ${loginUrl}`,
    '',
    'Getting started:',
    '  1. Sign in and set a new password.',
    '  2. Review your monitoring keywords and sources under Settings.',
    '  3. Invite your team and set their access levels.',
    '',
    'Need a hand? Reply to this email and our team will help you.',
    '',
    `© ${new Date().getFullYear()} BLURA SAGA`,
  ].join('\n');

  try {
    const logoPath = path.join(__dirname, 'Logo.png');
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: toEmail,
      subject: `Welcome to ${appName} — your ${brand.product} workspace is ready`,
      html,
      text: textLines,
      attachments: [{
        filename: 'logo.png',
        path: logoPath,
        cid: 'sagasuperlogo'
      }]
    });
    console.log(`[SMTP] Tenant welcome email sent to ${toEmail} (${type}): ${info.messageId}`);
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
