const crypto = require('crypto');
const express = require('express');
const User = require('../models/User');
const SavingsChallenge = require('../models/SavingsChallenge');
const authMiddleware = require('../middleware/auth');
const { notifySavingsReminder } = require('../utils/notify');

const router = express.Router();

const ALLOWED_SAVINGS_EMAILS = new Set(
  (process.env.SAVINGS_ALLOWED_EMAIL || 'nssomen@gmail.com,baishalipandit123@gmail.com')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const REMINDER_START_MINUTES = 18 * 60; // 6:00 PM IST
const REMINDER_END_MINUTES = 22 * 60 + 10; // 10:00 PM IST (10-min jitter buffer)
const REMINDER_COOLDOWN_MS = 25 * 60 * 1000; // prevents duplicate alerts within 30-min cadence

function verifyCronSecret(req) {
  const configured = (process.env.CRON_SECRET || '').trim();
  if (!configured || configured.startsWith('replace-with-')) {
    return {
      ok: false,
      status: 503,
      message: 'CRON_SECRET is not configured on the server.',
    };
  }

  const headerVal = typeof req.headers['x-cron-secret'] === 'string'
    ? req.headers['x-cron-secret'].trim()
    : '';
  const authHeader = typeof req.headers.authorization === 'string'
    ? req.headers.authorization.trim()
    : '';
  const bearerVal = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const provided = headerVal || bearerVal;

  if (!provided) {
    return { ok: false, status: 401, message: 'Unauthorized cron request.' };
  }

  const expectedBuf = Buffer.from(configured, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { ok: false, status: 401, message: 'Unauthorized cron request.' };
  }

  return { ok: true };
}

function getIstScheduleInfo(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const minutesOfDay = hour * 60 + minute;

  const istDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const istTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const inWindow =
    minutesOfDay >= REMINDER_START_MINUTES && minutesOfDay <= REMINDER_END_MINUTES;
  const todayMorningStartUtcMs = Date.UTC(year, month, day, 6, 0, 0) - IST_OFFSET_MS;

  return {
    istDate,
    istTime,
    inWindow,
    todayMorningStartUtcMs,
  };
}

function isSavedTodayIst(savedAt, now = new Date()) {
  if (!savedAt) return false;
  const savedDate = new Date(savedAt);
  if (Number.isNaN(savedDate.getTime())) return false;
  return getIstScheduleInfo(savedDate).istDate === getIstScheduleInfo(now).istDate;
}

// POST /api/savings/reminders/dispatch
// Triggered every 30 min (6:00 PM - 10:00 PM IST) by an external scheduler (e.g. cron-job.org).
router.post('/reminders/dispatch', async (req, res, next) => {
  try {
    const authCheck = verifyCronSecret(req);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ message: authCheck.message });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const schedule = getIstScheduleInfo(now);

    if (!schedule.inWindow) {
      return res.status(200).json({
        skipped: true,
        reason: 'outside_reminder_window',
        istDate: schedule.istDate,
        istTime: schedule.istTime,
        window: '18:00-22:00 IST',
        sentCount: 0,
      });
    }

    const users = await User.find({ email: { $in: [...ALLOWED_SAVINGS_EMAILS] } })
      .select('_id email name')
      .lean();

    let sentCount = 0;
    const results = [];

    for (const user of users) {
      const challenge = await SavingsChallenge.findOne({ userId: user._id })
        .select('goalName completedDays lastReminderSentAt')
        .lean();

      const hasSavedToday = (challenge?.completedDays || []).some((entry) => {
        if (!entry?.savedAt) return false;
        return new Date(entry.savedAt).getTime() >= schedule.todayMorningStartUtcMs;
      });

      if (hasSavedToday) {
        results.push({ userId: user._id.toString(), status: 'already_saved_today' });
        continue;
      }

      if (
        challenge?.lastReminderSentAt &&
        nowMs - new Date(challenge.lastReminderSentAt).getTime() < REMINDER_COOLDOWN_MS
      ) {
        results.push({ userId: user._id.toString(), status: 'cooldown' });
        continue;
      }

      await SavingsChallenge.findOneAndUpdate(
        { userId: user._id },
        { $set: { lastReminderSentAt: now } },
        { upsert: true, setDefaultsOnInsert: true }
      );

      const goalLabel = challenge?.goalName || '365-Day Savings Goal';
      const outcome = await notifySavingsReminder({
        userId: user._id,
        title: '365-Day Savings Reminder',
        body: `You haven't marked today's savings for "${goalLabel}" yet. Tap to save one day!`,
      });

      if (outcome.ok) {
        sentCount += 1;
        results.push({ userId: user._id.toString(), status: 'sent' });
      } else {
        results.push({ userId: user._id.toString(), status: 'error' });
      }
    }

    return res.status(200).json({
      skipped: false,
      istDate: schedule.istDate,
      istTime: schedule.istTime,
      window: '18:00-22:00 IST',
      checkedUsers: users.length,
      sentCount,
      results,
    });
  } catch (err) {
    return next(err);
  }
});

router.use(authMiddleware);

router.use((req, res, next) => {
  const email = (req.user?.email || '').trim().toLowerCase();
  if (!ALLOWED_SAVINGS_EMAILS.has(email)) {
    return res.status(403).json({ message: 'Access denied' });
  }
  return next();
});

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

function getDayAmount(day, startAmount, dailyStep, reverseOrder) {
  const index = reverseOrder ? 365 - day : day - 1;
  return roundMoney(Math.max(0, startAmount + index * dailyStep));
}

function buildDefaultChallenge(userId) {
  return {
    userId: userId.toString(),
    goalName: 'My 365-Day Savings Goal',
    startDate: new Date().toISOString().slice(0, 10),
    startAmount: 1,
    dailyStep: 1,
    reverseOrder: false,
    completedDays: [],
    updatedAt: null,
  };
}

function serializeChallenge(doc) {
  const sortedDays = [...(doc.completedDays || [])].sort((a, b) => a.day - b.day);
  const completedSet = new Set(sortedDays.map((d) => d.day));
  let totalGoal = 0;
  let savedSoFar = 0;

  for (let day = 1; day <= 365; day += 1) {
    const scheduledAmount = getDayAmount(day, doc.startAmount, doc.dailyStep, doc.reverseOrder);
    totalGoal += scheduledAmount;
  }

  for (const entry of sortedDays) {
    savedSoFar += Number(entry.amount) || 0;
  }

  // Compute current & longest streak of consecutive saved day numbers
  let currentStreak = 0;
  let longestStreak = 0;
  let running = 0;
  let highestSavedDay = 0;

  for (let day = 1; day <= 365; day += 1) {
    if (completedSet.has(day)) {
      running += 1;
      highestSavedDay = day;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }

  if (highestSavedDay > 0) {
    for (let day = highestSavedDay; day >= 1; day -= 1) {
      if (completedSet.has(day)) currentStreak += 1;
      else break;
    }
  }

  return {
    goalName: doc.goalName || 'My 365-Day Savings Goal',
    startDate: doc.startDate || new Date().toISOString().slice(0, 10),
    startAmount: doc.startAmount ?? 1,
    dailyStep: doc.dailyStep ?? 1,
    reverseOrder: Boolean(doc.reverseOrder),
    completedDays: sortedDays.map((entry) => ({
      day: entry.day,
      amount: roundMoney(entry.amount),
      savedAt: entry.savedAt,
    })),
    totalGoal: roundMoney(totalGoal),
    savedSoFar: roundMoney(savedSoFar),
    daysCompleted: sortedDays.length,
    currentStreak,
    longestStreak,
    updatedAt: doc.updatedAt || null,
  };
}

async function getOrCreateChallenge(userId) {
  let doc = await SavingsChallenge.findOne({ userId });
  if (!doc) {
    doc = await SavingsChallenge.create({
      userId,
      goalName: 'My 365-Day Savings Goal',
      startDate: new Date().toISOString().slice(0, 10),
      startAmount: 1,
      dailyStep: 1,
      reverseOrder: false,
      completedDays: [],
    });
  }
  return doc;
}

// GET /api/savings
router.get('/', async (req, res, next) => {
  try {
    const doc = await SavingsChallenge.findOne({ userId: req.user._id }).lean();
    if (!doc) {
      return res.status(200).json({
        challenge: serializeChallenge(buildDefaultChallenge(req.user._id)),
        isSaved: false,
      });
    }
    return res.status(200).json({
      challenge: serializeChallenge(doc),
      isSaved: true,
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/savings/settings
router.put('/settings', async (req, res, next) => {
  try {
    const doc = await getOrCreateChallenge(req.user._id);

    if (typeof req.body.goalName === 'string') {
      const trimmed = req.body.goalName.trim();
      if (!trimmed) {
        return res.status(400).json({ message: 'Goal name cannot be empty' });
      }
      if (trimmed.length > 80) {
        return res.status(400).json({ message: 'Goal name cannot exceed 80 characters' });
      }
      doc.goalName = trimmed;
    }

    if (typeof req.body.startDate === 'string') {
      const dateStr = req.body.startDate.trim();
      if (!DATE_REGEX.test(dateStr) || Number.isNaN(new Date(`${dateStr}T00:00:00Z`).getTime())) {
        return res.status(400).json({ message: 'Please select a valid start date (YYYY-MM-DD)' });
      }
      doc.startDate = dateStr;
    }

    if (req.body.startAmount !== undefined) {
      const val = Number(req.body.startAmount);
      if (!Number.isFinite(val) || val < 0 || val > 1000000) {
        return res.status(400).json({ message: 'Day 1 amount must be between 0 and 10,00,000' });
      }
      doc.startAmount = roundMoney(val);
    }

    if (req.body.dailyStep !== undefined) {
      const val = Number(req.body.dailyStep);
      if (!Number.isFinite(val) || val < 0 || val > 100000) {
        return res.status(400).json({ message: 'Daily increase must be between 0 and 1,00,000' });
      }
      doc.dailyStep = roundMoney(val);
    }

    if (typeof req.body.reverseOrder === 'boolean') {
      doc.reverseOrder = req.body.reverseOrder;
    }

    // Optional: re-sync completed day amounts for TODAY's entries only (past saved days stay locked)
    if (req.body.recalculateSaved === true) {
      doc.completedDays = doc.completedDays.map((entry) => {
        if (!isSavedTodayIst(entry.savedAt)) return entry;
        return {
          day: entry.day,
          amount: getDayAmount(entry.day, doc.startAmount, doc.dailyStep, doc.reverseOrder),
          savedAt: entry.savedAt,
        };
      });
    }

    doc.updatedAt = new Date();
    await doc.save();

    return res.status(200).json({ challenge: serializeChallenge(doc) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/savings/days/:day/toggle
router.post('/days/:day/toggle', async (req, res, next) => {
  try {
    const day = Number(req.params.day);
    if (!Number.isInteger(day) || day < 1 || day > 365) {
      return res.status(400).json({ message: 'Day must be an integer between 1 and 365' });
    }

    const doc = await getOrCreateChallenge(req.user._id);
    const existingIndex = doc.completedDays.findIndex((entry) => entry.day === day);
    let saved = false;

    if (existingIndex >= 0) {
      const existingEntry = doc.completedDays[existingIndex];
      if (!isSavedTodayIst(existingEntry.savedAt)) {
        return res.status(403).json({
          message: 'Past saved days are locked and can only be edited or removed on the same day (IST).',
        });
      }
      doc.completedDays.splice(existingIndex, 1);
      saved = false;
    } else {
      const amount = getDayAmount(day, doc.startAmount, doc.dailyStep, doc.reverseOrder);
      doc.completedDays.push({
        day,
        amount,
        savedAt: new Date(),
      });
      saved = true;
    }

    doc.updatedAt = new Date();
    await doc.save();

    return res.status(200).json({
      day,
      saved,
      challenge: serializeChallenge(doc),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/savings/import (bulk import guest localStorage checked days)
router.post('/import', async (req, res, next) => {
  try {
    const rawDays = Array.isArray(req.body.days) ? req.body.days : [];
    const validDays = [
      ...new Set(rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 1 && d <= 365)),
    ];

    if (validDays.length === 0) {
      return res.status(400).json({ message: 'No valid days provided to import' });
    }

    const doc = await getOrCreateChallenge(req.user._id);
    const existingSet = new Set(doc.completedDays.map((d) => d.day));
    let importedCount = 0;

    for (const day of validDays) {
      if (existingSet.has(day)) continue;
      doc.completedDays.push({
        day,
        amount: getDayAmount(day, doc.startAmount, doc.dailyStep, doc.reverseOrder),
        savedAt: new Date(),
      });
      existingSet.add(day);
      importedCount += 1;
    }

    doc.updatedAt = new Date();
    await doc.save();

    return res.status(200).json({
      importedCount,
      challenge: serializeChallenge(doc),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/savings/reset
router.post('/reset', async (req, res, next) => {
  try {
    const doc = await getOrCreateChallenge(req.user._id);
    const hasLockedPastDays = doc.completedDays.some((entry) => !isSavedTodayIst(entry.savedAt));
    if (hasLockedPastDays) {
      return res.status(403).json({
        message: 'Reset is disabled because past saved days are locked.',
      });
    }
    doc.completedDays = [];
    if (req.body.resetSettings === true) {
      doc.goalName = 'My 365-Day Savings Goal';
      doc.startDate = new Date().toISOString().slice(0, 10);
      doc.startAmount = 1;
      doc.dailyStep = 1;
      doc.reverseOrder = false;
    }
    doc.updatedAt = new Date();
    await doc.save();

    return res.status(200).json({ challenge: serializeChallenge(doc) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
