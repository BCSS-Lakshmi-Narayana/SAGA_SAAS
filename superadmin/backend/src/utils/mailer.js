const nodemailer = require('nodemailer');

/**
 * Create a transporter dynamically based on Super Admin system env.
 */
const createTransporter = () => {
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = process.env.SMTP_SECURE === 'true';
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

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
  const transporter = createTransporter();
  if (!transporter) {
    console.error('[SMTP] Not configured — cannot send Super Admin OTP email');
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
    console.error(`[SMTP] Failed to send Super Admin OTP email: ${err.message}`);
    return false;
  }
};

/**
 * Send password-reset link.
 */
const sendSuperAdminPasswordResetEmail = async (toEmail, resetUrl, userName) => {
  const transporter = createTransporter();
  if (!transporter) {
    console.error('[SMTP] Not configured — cannot send Super Admin password reset email');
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
    console.error(`[SMTP] Failed to send Super Admin reset email: ${err.message}`);
    return false;
  }
};

module.exports = {
  sendSuperAdminOtpEmail,
  sendSuperAdminPasswordResetEmail,
};
