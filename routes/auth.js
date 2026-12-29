const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Group = require('../models/Group');
const Otp = require('../models/Otp');
const { OTP_PURPOSES } = require('../models/Otp');
const authMiddleware = require('../middleware/auth');
const { sendOtpEmail } = require('../utils/mailer');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UPI_REGEX = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/;
const OTP_REGEX = /^\d{6}$/;
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function signToken(userId) {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign({ userId: userId.toString() }, process.env.JWT_SECRET, {
    expiresIn: '7d',
  });
}

function signPasswordResetToken(userId) {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign(
    { userId: userId.toString(), tokenPurpose: 'PASSWORD_RESET' },
    process.env.JWT_SECRET,
    { expiresIn: '10m' }
  );
}

function makeHttpError(statusCode, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

async function verifyAndConsumeOtp(email, purpose, rawOtp) {
  const otp = typeof rawOtp === 'string' ? rawOtp.trim() : String(rawOtp || '').trim();
  if (!OTP_REGEX.test(otp)) {
    throw makeHttpError(400, 'Please enter a valid 6-digit OTP.');
  }

  const record = await Otp.findOne({ email, purpose }).sort({ createdAt: -1 });
  if (!record || record.expiresAt.getTime() <= Date.now()) {
    if (record) await Otp.deleteMany({ email, purpose });
    throw makeHttpError(400, 'OTP has expired or was not requested. Please request a new OTP.');
  }

  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    await Otp.deleteMany({ email, purpose });
    throw makeHttpError(429, 'Too many invalid OTP attempts. Please request a new OTP.');
  }

  const isMatch = await bcrypt.compare(otp, record.otpHash);
  if (!isMatch) {
    const nextAttempts = record.attempts + 1;
    if (nextAttempts >= OTP_MAX_ATTEMPTS) {
      await Otp.deleteMany({ email, purpose });
      throw makeHttpError(429, 'Too many invalid OTP attempts. Please request a new OTP.');
    }
    record.attempts = nextAttempts;
    await record.save();
    const remaining = OTP_MAX_ATTEMPTS - nextAttempts;
    throw makeHttpError(400, `Invalid OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`);
  }

  await Otp.deleteMany({ email, purpose });
}

function runAuthMiddleware(req, res) {
  return new Promise((resolve, reject) => {
    authMiddleware(req, res, (err) => {
      if (err) reject(err);
      else resolve(true);
    });
  });
}

// POST /api/auth/send-otp
router.post('/send-otp', async (req, res, next) => {
  try {
    const purpose = typeof req.body.purpose === 'string' ? req.body.purpose.trim().toUpperCase() : '';
    if (!OTP_PURPOSES.includes(purpose)) {
      return res.status(400).json({ message: 'Invalid OTP purpose' });
    }

    let targetEmail = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (purpose === 'PROFILE_UPDATE') {
      await runAuthMiddleware(req, res);
      if (res.headersSent) return undefined;
      targetEmail = req.user.email.toLowerCase();
    } else {
      if (!targetEmail || !EMAIL_REGEX.test(targetEmail)) {
        return res.status(400).json({ message: 'Please enter a valid email address' });
      }

      const existingUser = await User.findOne({ email: targetEmail }).select('_id');
      if (purpose === 'REGISTER' && existingUser) {
        return res.status(409).json({ message: 'An account with this email already exists' });
      }
      if ((purpose === 'LOGIN' || purpose === 'FORGOT_PASSWORD') && !existingUser) {
        return res.status(404).json({ message: 'No account found with this email address' });
      }
    }

    const latest = await Otp.findOne({ email: targetEmail, purpose }).sort({ createdAt: -1 });
    if (latest) {
      const elapsed = Date.now() - latest.createdAt.getTime();
      if (elapsed < OTP_COOLDOWN_MS) {
        const retryAfter = Math.ceil((OTP_COOLDOWN_MS - elapsed) / 1000);
        return res.status(429).json({
          message: `Please wait ${retryAfter}s before requesting another OTP.`,
          retryAfter,
        });
      }
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    await Otp.deleteMany({ email: targetEmail, purpose });
    const created = await Otp.create({
      email: targetEmail,
      otpHash,
      purpose,
      expiresAt,
      attempts: 0,
    });

    try {
      await sendOtpEmail({ to: targetEmail, otp, purpose });
    } catch (mailErr) {
      // Remove the saved OTP so the user isn't blocked by the 60s cooldown on SMTP failure.
      await Otp.deleteOne({ _id: created._id });
      throw mailErr;
    }

    return res.status(200).json({
      message: `OTP sent to ${targetEmail}`,
      cooldownSeconds: 60,
      expiresInSeconds: 300,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/register
router.post('/register', async (req, res, next) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const confirmPassword = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';
    const otp = req.body.otp;
    const upiId = typeof req.body.upiId === 'string' ? req.body.upiId.trim() : '';

    if (!name) {
      return res.status(400).json({ message: 'Name is required' });
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters long' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }
    if (upiId && !UPI_REGEX.test(upiId)) {
      return res.status(400).json({ message: 'Please enter a valid UPI ID (e.g. name@okicici)' });
    }

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists' });
    }

    await verifyAndConsumeOtp(email, 'REGISTER', otp);

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, passwordHash, upiId });
    const token = signToken(user._id);

    return res.status(201).json({
      token,
      user: user.toPublicJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/login (password login — kept intact)
router.post('/login', async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const token = signToken(user._id);
    return res.status(200).json({
      token,
      user: user.toPublicJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/login-otp (Email OTP login)
router.post('/login-otp', async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp = req.body.otp;

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email address' });
    }

    await verifyAndConsumeOtp(email, 'LOGIN', otp);

    const token = signToken(user._id);
    return res.status(200).json({
      token,
      user: user.toPublicJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/forgot-password/verify-otp
router.post('/forgot-password/verify-otp', async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp = req.body.otp;

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address' });
    }

    const user = await User.findOne({ email }).select('_id');
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email address' });
    }

    await verifyAndConsumeOtp(email, 'FORGOT_PASSWORD', otp);

    const resetToken = signPasswordResetToken(user._id);
    return res.status(200).json({
      message: 'OTP verified. You can now set a new password.',
      resetToken,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/forgot-password/reset
router.post('/forgot-password/reset', async (req, res, next) => {
  try {
    const resetToken = typeof req.body.resetToken === 'string' ? req.body.resetToken.trim() : '';
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
    const confirmPassword =
      typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!resetToken) {
      return res.status(400).json({ message: 'Reset token is missing. Please verify OTP again.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters long' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    let decoded;
    try {
      decoded = jwt.verify(resetToken, process.env.JWT_SECRET);
    } catch {
      return res.status(400).json({ message: 'Reset session expired. Please verify OTP again.' });
    }

    if (decoded.tokenPurpose !== 'PASSWORD_RESET' || !decoded.userId) {
      return res.status(400).json({ message: 'Invalid password reset token' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const updated = await User.findByIdAndUpdate(decoded.userId, { $set: { passwordHash } });
    if (!updated) {
      return res.status(404).json({ message: 'Account not found' });
    }

    return res.status(200).json({ message: 'Password reset successful. Please log in.' });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get('/me', authMiddleware, async (req, res) => {
  return res.status(200).json({ user: req.user.toPublicJSON() });
});

// PUT /api/auth/me (requires PROFILE_UPDATE OTP sent to registered email)
router.put('/me', authMiddleware, async (req, res, next) => {
  try {
    const updates = {};
    const groupMemberSet = {};

    if (typeof req.body.name === 'string') {
      const trimmedName = req.body.name.trim();
      if (!trimmedName) {
        return res.status(400).json({ message: 'Name cannot be empty' });
      }
      if (trimmedName.length > 80) {
        return res.status(400).json({ message: 'Name cannot exceed 80 characters' });
      }
      updates.name = trimmedName;
      groupMemberSet['members.$[elem].name'] = trimmedName;
    }

    if (typeof req.body.upiId === 'string') {
      const trimmedUpi = req.body.upiId.trim();
      if (trimmedUpi && !UPI_REGEX.test(trimmedUpi)) {
        return res.status(400).json({ message: 'Please enter a valid UPI ID (e.g. name@okicici)' });
      }
      updates.upiId = trimmedUpi;
      groupMemberSet['members.$[elem].upiId'] = trimmedUpi;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ message: 'Provide name or upiId to update' });
    }

    await verifyAndConsumeOtp(req.user.email.toLowerCase(), 'PROFILE_UPDATE', req.body.otp);

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { new: true, runValidators: true }
    ).select('-passwordHash');

    // Keep embedded member snapshots in sync across active groups only;
    // closed trips remain historically frozen.
    await Group.updateMany(
      { 'members.userId': req.user._id, status: { $ne: 'closed' } },
      { $set: groupMemberSet },
      { arrayFilters: [{ 'elem.userId': req.user._id }] }
    );

    return res.status(200).json({ user: updatedUser.toPublicJSON() });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
