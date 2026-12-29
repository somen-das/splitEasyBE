const nodemailer = require('nodemailer');

const PURPOSE_LABELS = {
  REGISTER: 'verify your email and complete registration',
  LOGIN: 'log in to your SplitEasy account',
  FORGOT_PASSWORD: 'reset your SplitEasy password',
  PROFILE_UPDATE: 'confirm your profile update',
};

let cachedTransporter = null;
let cachedKey = '';

function getTransporter() {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = (process.env.SMTP_USER || '').trim();
  const rawPass = (process.env.SMTP_PASS || '').trim();
  const pass = host.toLowerCase() === 'smtp.gmail.com' ? rawPass.replace(/\s+/g, '') : rawPass;

  if (
    !host ||
    !user ||
    !pass ||
    user === 'your-smtp-username' ||
    rawPass === 'your-smtp-app-password'
  ) {
    const err = new Error(
      'Email service (SMTP) is not configured. Please set real SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS (Gmail App Password), and FROM_EMAIL in backend/.env.'
    );
    err.statusCode = 503;
    throw err;
  }

  const key = `${host}:${port}:${user}:${pass}`;
  if (!cachedTransporter || cachedKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
    cachedKey = key;
  }

  return cachedTransporter;
}

async function sendOtpEmail({ to, otp, purpose }) {
  const transporter = getTransporter();
  const from = process.env.FROM_EMAIL || process.env.SMTP_USER;
  const actionText = PURPOSE_LABELS[purpose] || 'verify your email address';

  const subject = `Your SplitEasy OTP: ${otp}`;
  const text = `Your SplitEasy verification code is ${otp}. Use this code to ${actionText}. It expires in 5 minutes. If you did not request this code, you can safely ignore this email.`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #d1fae5;border-radius:16px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;color:#059669;">SplitEasy</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;">
        Use the verification code below to ${actionText}:
      </p>
      <div style="margin:20px 0;padding:16px;text-align:center;border-radius:12px;background:#ecfdf5;border:1px solid #a7f3d0;">
        <span style="font-size:28px;font-weight:800;letter-spacing:8px;color:#065f46;">${otp}</span>
      </div>
      <p style="margin:0;font-size:12px;color:#64748b;">
        This code expires in <strong>5 minutes</strong>. Never share it with anyone.
      </p>
    </div>
  `;

  await transporter.sendMail({ from, to, subject, text, html });
}

module.exports = { sendOtpEmail };
