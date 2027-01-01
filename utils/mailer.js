const nodemailer = require('nodemailer');

const PURPOSE_LABELS = {
  REGISTER: 'verify your email and complete registration',
  LOGIN: 'log in to your SplitEasy account',
  FORGOT_PASSWORD: 'reset your SplitEasy password',
  PROFILE_UPDATE: 'confirm your profile update',
};

let cachedTransporter = null;
let cachedKey = '';

function parseSender(rawFrom) {
  const cleaned = (rawFrom || '').trim().replace(/^["']|["']$/g, '');
  const match = cleaned.match(/^(.*?)<([^>]+)>$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^["']|["']$/g, '') || 'SplitEasy',
      email: match[2].trim(),
    };
  }
  return { name: 'SplitEasy', email: cleaned };
}

function buildOtpContent({ otp, purpose }) {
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
  return { subject, text, html };
}

async function fetchWithTimeout(url, options, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaBrevo({ apiKey, from, to, subject, text, html }) {
  const sender = parseSender(from);
  if (!sender.email || sender.email.includes('yourdomain.com')) {
    const err = new Error('FROM_EMAIL must be set to your verified Brevo sender email.');
    err.statusCode = 503;
    throw err;
  }

  const res = await fetchWithTimeout('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify({
      sender,
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const err = new Error(`Brevo API error (${res.status}): ${detail.slice(0, 200)}`);
    err.statusCode = 502;
    throw err;
  }
}

async function sendViaResend({ apiKey, from, to, subject, text, html }) {
  const sender = from && !from.includes('yourdomain.com') ? from : 'SplitEasy <onboarding@resend.dev>';

  const res = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: sender,
      to: [to],
      subject,
      text,
      html,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const err = new Error(`Resend API error (${res.status}): ${detail.slice(0, 200)}`);
    err.statusCode = 502;
    throw err;
  }
}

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
      'Email service is not configured. Set BREVO_API_KEY (recommended on Render), RESEND_API_KEY, or valid SMTP_* variables in .env.'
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
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
    cachedKey = key;
  }

  return cachedTransporter;
}

async function sendOtpEmail({ to, otp, purpose }) {
  const { subject, text, html } = buildOtpContent({ otp, purpose });
  const from = (process.env.FROM_EMAIL || process.env.SMTP_USER || '').trim();

  // 1. Prefer HTTPS API (Brevo) — works on Render Free where SMTP ports are blocked
  const brevoKey = (process.env.BREVO_API_KEY || '').trim();
  if (brevoKey) {
    await sendViaBrevo({ apiKey: brevoKey, from, to, subject, text, html });
    return;
  }

  // 2. HTTPS API fallback (Resend)
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    await sendViaResend({ apiKey: resendKey, from, to, subject, text, html });
    return;
  }

  // 3. SMTP fallback (works locally; often blocked on free cloud tiers like Render)
  const transporter = getTransporter();
  await transporter.sendMail({ from, to, subject, text, html });
}

module.exports = { sendOtpEmail };
