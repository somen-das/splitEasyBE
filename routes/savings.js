const express = require('express');
const SavingsChallenge = require('../models/SavingsChallenge');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

router.use(authMiddleware);

const ALLOWED_SAVINGS_EMAILS = new Set(
  (process.env.SAVINGS_ALLOWED_EMAIL || 'nssomen@gmail.com,baishalipandit123@gmail.com')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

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

    // Optional: re-sync completed day amounts to match updated schedule when explicitly requested
    if (req.body.recalculateSaved === true) {
      doc.completedDays = doc.completedDays.map((entry) => ({
        day: entry.day,
        amount: getDayAmount(entry.day, doc.startAmount, doc.dailyStep, doc.reverseOrder),
        savedAt: entry.savedAt,
      }));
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
