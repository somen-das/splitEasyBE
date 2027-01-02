const express = require('express');
const mongoose = require('mongoose');
const DailyPulse = require('../models/DailyPulse');
const DailyPoll = require('../models/DailyPoll');
const Group = require('../models/Group');
const User = require('../models/User');
const PushSubscription = require('../models/PushSubscription');
const authMiddleware = require('../middleware/auth');
const { verifyCronSecret } = require('../utils/cronAuth');
const { notifyDailyReminder } = require('../utils/notify');
const { computeUserKarma } = require('../utils/karma');
const {
  toIstParts,
  roundMoney,
  getDailyMysteryAmount,
  getDailyPollTemplate,
  computePocketMetrics,
  getEffectiveStreakState,
} = require('../utils/dailyStats');

const router = express.Router();

const ALLOWED_CATEGORIES = new Set(['tea', 'food', 'travel', 'groceries', 'shopping', 'other']);
const ALLOWED_CHECKIN_MODES = new Set(['logged_all', 'no_spend', 'freeze']);
const ALLOWED_DEPOSIT_TYPES = new Set(['skip', 'roundup', 'mystery', 'custom']);
const REMINDER_COOLDOWN_MS = 20 * 60 * 60 * 1000; // at most once per day

async function getOrCreateDailyPulse(userId) {
  let doc = await DailyPulse.findOne({ userId });
  if (!doc) {
    doc = await DailyPulse.create({
      userId,
      monthlyBudget: 0,
      personalExpenses: [],
      goalJars: [
        {
          title: 'Emergency / Rainy Day',
          targetAmount: 5000,
          savedAmount: 0,
          skipPresetTitle: 'Skipped Junk / Coffee',
          skipPresetAmount: 50,
          deposits: [],
        },
      ],
    });
  }
  return doc;
}

async function getOrCreateTodayPoll(dateKey) {
  let poll = await DailyPoll.findOne({ dateKey });
  if (!poll) {
    const template = getDailyPollTemplate(dateKey);
    poll = await DailyPoll.findOneAndUpdate(
      { dateKey },
      {
        $setOnInsert: {
          dateKey,
          question: template.question,
          options: template.options.map((o) => ({ id: o.id, label: o.label, votes: 0 })),
          votes: [],
          tipTitle: template.tipTitle,
          tipBody: template.tipBody,
        },
      },
      { upsert: true, new: true }
    );
  }
  return poll;
}

function serializePoll(pollDoc, userId) {
  const uid = userId.toString();
  const userVote = (pollDoc.votes || []).find((v) => v.userId.toString() === uid);
  const totalVotes = (pollDoc.options || []).reduce((sum, opt) => sum + (opt.votes || 0), 0);

  return {
    dateKey: pollDoc.dateKey,
    question: pollDoc.question,
    tipTitle: pollDoc.tipTitle,
    tipBody: pollDoc.tipBody,
    totalVotes,
    userSelectedOptionId: userVote ? userVote.optionId : null,
    options: (pollDoc.options || []).map((opt) => ({
      id: opt.id,
      label: opt.label,
      votes: opt.votes || 0,
      percent: totalVotes > 0 ? Math.round(((opt.votes || 0) / totalVotes) * 100) : 0,
    })),
  };
}

function serializeGoalJars(pulseDoc, userId, dateKey) {
  const mysteryAmount = getDailyMysteryAmount(userId, dateKey);
  const mysteryClaimed = (pulseDoc.claimedMysteryDates || []).includes(dateKey);
  const jars = (pulseDoc.goalJars || []).map((jar) => {
    const recentDeposits = [...(jar.deposits || [])]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 6)
      .map((d) => ({
        _id: d._id.toString(),
        type: d.type,
        label: d.label,
        amount: roundMoney(d.amount),
        createdAt: d.createdAt,
      }));

    return {
      _id: jar._id.toString(),
      title: jar.title,
      targetAmount: roundMoney(jar.targetAmount),
      savedAmount: roundMoney(jar.savedAmount),
      skipPresetTitle: jar.skipPresetTitle || 'Skip Coffee / Snack',
      skipPresetAmount: roundMoney(jar.skipPresetAmount || 50),
      recentDeposits,
    };
  });

  return {
    jars,
    dailyMystery: {
      dateKey,
      amount: mysteryAmount,
      claimed: mysteryClaimed,
    },
  };
}

async function buildSquadLeaderboard(user, now = new Date()) {
  const myId = user._id.toString();
  const groups = await Group.find({ 'members.userId': user._id }).select('members').lean();

  const squadIds = new Set([myId]);
  const fallbackNames = new Map([[myId, user.name]]);

  for (const grp of groups) {
    for (const member of grp.members || []) {
      const uid = member.userId.toString();
      squadIds.add(uid);
      if (!fallbackNames.has(uid)) {
        fallbackNames.set(uid, member.name);
      }
    }
  }

  const idList = [...squadIds];
  const [users, pulses] = await Promise.all([
    User.find({ _id: { $in: idList } }).select('name').lean(),
    DailyPulse.find({ userId: { $in: idList } })
      .select('userId currentStreak longestStreak lastCheckInDate freezeMonth freezesRemaining checkInHistory')
      .lean(),
  ]);

  const nameMap = new Map(users.map((u) => [u._id.toString(), u.name]));
  const pulseMap = new Map(pulses.map((p) => [p.userId.toString(), p]));

  return idList
    .map((uid) => {
      const pulse = pulseMap.get(uid) || null;
      const streakState = getEffectiveStreakState(pulse, now);
      return {
        userId: uid,
        name: nameMap.get(uid) || fallbackNames.get(uid) || 'Member',
        isMe: uid === myId,
        currentStreak: streakState.currentStreak,
        longestStreak: streakState.longestStreak,
        checkedInToday: streakState.checkedInToday,
      };
    })
    .sort(
      (a, b) =>
        b.currentStreak - a.currentStreak ||
        b.longestStreak - a.longestStreak ||
        (a.isMe ? -1 : b.isMe ? 1 : a.name.localeCompare(b.name))
    )
    .slice(0, 12);
}

// Helper to ensure check-in also activates when user logs an expense if not yet checked in today
function applyCheckIn(pulseDoc, mode, ist) {
  if (pulseDoc.freezeMonth !== ist.monthKey) {
    pulseDoc.freezeMonth = ist.monthKey;
    pulseDoc.freezesRemaining = 2;
  }

  const alreadyToday = pulseDoc.lastCheckInDate === ist.dateKey;
  if (alreadyToday) {
    return { alreadyCheckedIn: true };
  }

  const streakState = getEffectiveStreakState(pulseDoc);

  if (mode === 'freeze') {
    if (!streakState.canUseFreeze) {
      const err = new Error('Streak freeze is only available if you missed just yesterday and have freezes left.');
      err.statusCode = 400;
      throw err;
    }
    pulseDoc.freezesRemaining = Math.max(0, (pulseDoc.freezesRemaining ?? 2) - 1);
    pulseDoc.currentStreak = (pulseDoc.currentStreak || 0) + 1;
    pulseDoc.lastCheckInDate = ist.dateKey;
    pulseDoc.checkInHistory.push({ dateKey: ist.yesterdayKey, mode: 'freeze', checkedAt: new Date() });
    pulseDoc.checkInHistory.push({ dateKey: ist.dateKey, mode: 'logged_all', checkedAt: new Date() });
  } else {
    if (pulseDoc.lastCheckInDate === ist.yesterdayKey) {
      pulseDoc.currentStreak = (pulseDoc.currentStreak || 0) + 1;
    } else {
      pulseDoc.currentStreak = 1;
    }
    pulseDoc.lastCheckInDate = ist.dateKey;
    pulseDoc.checkInHistory.push({ dateKey: ist.dateKey, mode, checkedAt: new Date() });
  }

  if (pulseDoc.checkInHistory.length > 90) {
    pulseDoc.checkInHistory = pulseDoc.checkInHistory.slice(-90);
  }
  pulseDoc.longestStreak = Math.max(pulseDoc.longestStreak || 0, pulseDoc.currentStreak);

  return { alreadyCheckedIn: false };
}

// POST /api/daily/reminders/dispatch
// Triggered by cron-job.org around 8:30-9:30 PM IST to bring users back daily.
router.post('/reminders/dispatch', async (req, res, next) => {
  try {
    const authCheck = verifyCronSecret(req);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ message: authCheck.message });
    }

    const now = new Date();
    const ist = toIstParts(now);

    // Target all users who have an active push subscription or DailyPulse record
    const [subUserIds, pulseDocs] = await Promise.all([
      PushSubscription.distinct('userId'),
      DailyPulse.find({}).select('userId monthlyBudget personalExpenses lastCheckInDate lastDailyReminderAt currentStreak').lean(),
    ]);

    const pulseMap = new Map(pulseDocs.map((p) => [p.userId.toString(), p]));
    const targetIds = [
      ...new Set([
        ...subUserIds.map((id) => id.toString()),
        ...pulseDocs.map((p) => p.userId.toString()),
      ]),
    ];

    let sentCount = 0;
    const results = [];

    for (const uid of targetIds) {
      const pulse = pulseMap.get(uid);
      if (pulse?.lastCheckInDate === ist.dateKey) {
        results.push({ userId: uid, status: 'already_checked_in' });
        continue;
      }
      if (
        pulse?.lastDailyReminderAt &&
        now.getTime() - new Date(pulse.lastDailyReminderAt).getTime() < REMINDER_COOLDOWN_MS
      ) {
        results.push({ userId: uid, status: 'cooldown' });
        continue;
      }

      const pocket = computePocketMetrics(pulse, now);
      const streak = getEffectiveStreakState(pulse, now);

      const title =
        streak.currentStreak > 0
          ? `Save your ${streak.currentStreak}-day Money Streak!`
          : 'Daily Check-in · SplitEasy';

      const body =
        pocket.monthlyBudget > 0
          ? `Today's Safe-to-Spend left: ₹${Math.round(pocket.remainingToday)}. Tap to log spends or check in!`
          : '1-tap daily check-in + today’s Money Poll & Mystery Save are ready!';

      await DailyPulse.findOneAndUpdate(
        { userId: uid },
        { $set: { lastDailyReminderAt: now } },
        { upsert: true, setDefaultsOnInsert: true }
      );

      const outcome = await notifyDailyReminder({ userId: uid, title, body });
      if (outcome.ok) {
        sentCount += 1;
        results.push({ userId: uid, status: 'sent' });
      } else {
        results.push({ userId: uid, status: 'error' });
      }
    }

    return res.status(200).json({
      istDate: ist.dateKey,
      istTime: `${String(ist.hour).padStart(2, '0')}:${String(ist.minute).padStart(2, '0')}`,
      checkedUsers: targetIds.length,
      sentCount,
      results,
    });
  } catch (err) {
    return next(err);
  }
});

router.use(authMiddleware);

async function buildFullHubPayload(user, pulseDoc) {
  const now = new Date();
  const ist = toIstParts(now);

  const [pollDoc, squadLeaderboard, karma] = await Promise.all([
    getOrCreateTodayPoll(ist.dateKey),
    buildSquadLeaderboard(user, now),
    computeUserKarma(user._id),
  ]);

  const pocket = computePocketMetrics(pulseDoc, now);
  const streak = getEffectiveStreakState(pulseDoc, now);
  const { jars, dailyMystery } = serializeGoalJars(pulseDoc, user._id, ist.dateKey);

  return {
    istDate: ist.dateKey,
    pocket,
    streak,
    squadLeaderboard,
    goalJars: jars,
    dailyMystery,
    poll: serializePoll(pollDoc, user._id),
    karma,
  };
}

// GET /api/daily
router.get('/', async (req, res, next) => {
  try {
    const pulse = await getOrCreateDailyPulse(req.user._id);
    const payload = await buildFullHubPayload(req.user, pulse);
    return res.status(200).json(payload);
  } catch (err) {
    return next(err);
  }
});

// PUT /api/daily/budget
router.put('/budget', async (req, res, next) => {
  try {
    const rawBudget = Number(req.body.monthlyBudget);
    if (!Number.isFinite(rawBudget) || rawBudget < 0 || rawBudget > 10000000) {
      return res.status(400).json({ message: 'Monthly budget must be between ₹0 and ₹1,00,00,000' });
    }

    const pulse = await getOrCreateDailyPulse(req.user._id);
    pulse.monthlyBudget = roundMoney(rawBudget);
    pulse.updatedAt = new Date();
    await pulse.save();

    return res.status(200).json({
      pocket: computePocketMetrics(pulse),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/daily/expenses
router.post('/expenses', async (req, res, next) => {
  try {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const rawAmount = Number(req.body.amount);
    const rawCategory =
      typeof req.body.category === 'string' ? req.body.category.trim().toLowerCase() : 'other';
    const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'other';

    if (!title) {
      return res.status(400).json({ message: 'Expense title is required' });
    }
    if (title.length > 80) {
      return res.status(400).json({ message: 'Expense title cannot exceed 80 characters' });
    }
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 10000000) {
      return res.status(400).json({ message: 'Amount must be greater than zero' });
    }

    const ist = toIstParts();
    const pulse = await getOrCreateDailyPulse(req.user._id);
    pulse.personalExpenses.push({
      title,
      category,
      amount: roundMoney(rawAmount),
      dateKey: ist.dateKey,
      createdAt: new Date(),
    });

    // Keep expense list bounded to the most recent 400 personal items
    if (pulse.personalExpenses.length > 400) {
      pulse.personalExpenses = pulse.personalExpenses.slice(-400);
    }

    // Logging a personal spend automatically counts as today's check-in if not already checked in
    if (pulse.lastCheckInDate !== ist.dateKey) {
      applyCheckIn(pulse, 'logged_all', ist);
    }

    pulse.updatedAt = new Date();
    await pulse.save();

    return res.status(201).json({
      pocket: computePocketMetrics(pulse),
      streak: getEffectiveStreakState(pulse),
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/daily/expenses/:expenseId
router.delete('/expenses/:expenseId', async (req, res, next) => {
  try {
    const { expenseId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      return res.status(400).json({ message: 'Invalid expense ID' });
    }

    const pulse = await getOrCreateDailyPulse(req.user._id);
    const beforeLen = pulse.personalExpenses.length;
    pulse.personalExpenses = pulse.personalExpenses.filter(
      (item) => item._id.toString() !== expenseId
    );
    if (pulse.personalExpenses.length === beforeLen) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    pulse.updatedAt = new Date();
    await pulse.save();

    return res.status(200).json({
      pocket: computePocketMetrics(pulse),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/daily/checkin
router.post('/checkin', async (req, res, next) => {
  try {
    const rawMode = typeof req.body.mode === 'string' ? req.body.mode.trim().toLowerCase() : 'logged_all';
    if (!ALLOWED_CHECKIN_MODES.has(rawMode)) {
      return res.status(400).json({ message: 'Invalid check-in mode' });
    }

    const ist = toIstParts();
    const pulse = await getOrCreateDailyPulse(req.user._id);
    const result = applyCheckIn(pulse, rawMode, ist);

    pulse.updatedAt = new Date();
    await pulse.save();

    const squadLeaderboard = await buildSquadLeaderboard(req.user);

    return res.status(200).json({
      alreadyCheckedIn: result.alreadyCheckedIn,
      streak: getEffectiveStreakState(pulse),
      squadLeaderboard,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/daily/jars
router.post('/jars', async (req, res, next) => {
  try {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const targetAmount = Number(req.body.targetAmount);
    const skipPresetTitle =
      typeof req.body.skipPresetTitle === 'string' && req.body.skipPresetTitle.trim()
        ? req.body.skipPresetTitle.trim().slice(0, 60)
        : 'Skip Coffee / Snack';
    const rawSkipAmt = Number(req.body.skipPresetAmount);
    const skipPresetAmount = Number.isFinite(rawSkipAmt) && rawSkipAmt >= 1 ? roundMoney(rawSkipAmt) : 50;

    if (!title) {
      return res.status(400).json({ message: 'Goal jar title is required' });
    }
    if (title.length > 60) {
      return res.status(400).json({ message: 'Goal jar title cannot exceed 60 characters' });
    }
    if (!Number.isFinite(targetAmount) || targetAmount < 10 || targetAmount > 10000000) {
      return res.status(400).json({ message: 'Target amount must be at least ₹10' });
    }

    const pulse = await getOrCreateDailyPulse(req.user._id);
    if (pulse.goalJars.length >= 12) {
      return res.status(400).json({ message: 'You can create up to 12 Goal Jars' });
    }

    pulse.goalJars.push({
      title,
      targetAmount: roundMoney(targetAmount),
      savedAmount: 0,
      skipPresetTitle,
      skipPresetAmount,
      deposits: [],
    });

    pulse.updatedAt = new Date();
    await pulse.save();

    const ist = toIstParts();
    return res.status(201).json(serializeGoalJars(pulse, req.user._id, ist.dateKey));
  } catch (err) {
    return next(err);
  }
});

// POST /api/daily/jars/:jarId/deposit
router.post('/jars/:jarId/deposit', async (req, res, next) => {
  try {
    const { jarId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(jarId)) {
      return res.status(400).json({ message: 'Invalid goal jar ID' });
    }

    const rawType = typeof req.body.type === 'string' ? req.body.type.trim().toLowerCase() : 'custom';
    const type = ALLOWED_DEPOSIT_TYPES.has(rawType) ? rawType : 'custom';

    const ist = toIstParts();
    const pulse = await getOrCreateDailyPulse(req.user._id);
    const jar = pulse.goalJars.id(jarId);
    if (!jar) {
      return res.status(404).json({ message: 'Goal jar not found' });
    }

    let amount = Number(req.body.amount);
    let label = typeof req.body.label === 'string' ? req.body.label.trim().slice(0, 80) : '';

    if (type === 'mystery') {
      if ((pulse.claimedMysteryDates || []).includes(ist.dateKey)) {
        return res.status(409).json({ message: "Today's Mystery Save is already claimed!" });
      }
      amount = getDailyMysteryAmount(req.user._id, ist.dateKey);
      label = label || 'Daily Mystery Save';
      pulse.claimedMysteryDates.push(ist.dateKey);
      if (pulse.claimedMysteryDates.length > 60) {
        pulse.claimedMysteryDates = pulse.claimedMysteryDates.slice(-60);
      }
    } else if (type === 'skip') {
      amount = Number.isFinite(amount) && amount >= 1 ? amount : jar.skipPresetAmount || 50;
      label = label || jar.skipPresetTitle || 'Skipped Impulse Spend';
    } else if (type === 'roundup') {
      label = label || 'Spare Change Round-Up';
    } else {
      label = label || 'Manual Deposit';
    }

    if (!Number.isFinite(amount) || amount < 1 || amount > 1000000) {
      return res.status(400).json({ message: 'Deposit amount must be at least ₹1' });
    }

    const cleanAmount = roundMoney(amount);
    jar.savedAmount = roundMoney((jar.savedAmount || 0) + cleanAmount);
    jar.deposits.push({
      type,
      label,
      amount: cleanAmount,
      createdAt: new Date(),
    });
    if (jar.deposits.length > 50) {
      jar.deposits = jar.deposits.slice(-50);
    }

    pulse.updatedAt = new Date();
    await pulse.save();

    const { jars, dailyMystery } = serializeGoalJars(pulse, req.user._id, ist.dateKey);
    return res.status(200).json({
      depositedAmount: cleanAmount,
      goalJars: jars,
      dailyMystery,
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/daily/jars/:jarId
router.delete('/jars/:jarId', async (req, res, next) => {
  try {
    const { jarId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(jarId)) {
      return res.status(400).json({ message: 'Invalid goal jar ID' });
    }

    const pulse = await getOrCreateDailyPulse(req.user._id);
    const beforeLen = pulse.goalJars.length;
    pulse.goalJars = pulse.goalJars.filter((j) => j._id.toString() !== jarId);
    if (pulse.goalJars.length === beforeLen) {
      return res.status(404).json({ message: 'Goal jar not found' });
    }

    pulse.updatedAt = new Date();
    await pulse.save();

    const ist = toIstParts();
    const { jars, dailyMystery } = serializeGoalJars(pulse, req.user._id, ist.dateKey);
    return res.status(200).json({ goalJars: jars, dailyMystery });
  } catch (err) {
    return next(err);
  }
});

// POST /api/daily/poll/vote
router.post('/poll/vote', async (req, res, next) => {
  try {
    const optionId = typeof req.body.optionId === 'string' ? req.body.optionId.trim() : '';
    if (!optionId) {
      return res.status(400).json({ message: 'Please select an option to vote' });
    }

    const ist = toIstParts();
    const poll = await getOrCreateTodayPoll(ist.dateKey);
    const targetOption = poll.options.find((o) => o.id === optionId);
    if (!targetOption) {
      return res.status(400).json({ message: 'Invalid poll option' });
    }

    const uid = req.user._id.toString();
    const existingVote = poll.votes.find((v) => v.userId.toString() === uid);
    if (existingVote) {
      if (existingVote.optionId !== optionId) {
        const prevOption = poll.options.find((o) => o.id === existingVote.optionId);
        if (prevOption && prevOption.votes > 0) prevOption.votes -= 1;
        targetOption.votes += 1;
        existingVote.optionId = optionId;
        existingVote.votedAt = new Date();
      }
    } else {
      targetOption.votes += 1;
      poll.votes.push({ userId: req.user._id, optionId, votedAt: new Date() });
    }

    await poll.save();
    return res.status(200).json({ poll: serializePoll(poll, req.user._id) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
