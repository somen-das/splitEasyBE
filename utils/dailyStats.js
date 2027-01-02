const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

const DAILY_POLL_BANK = [
  {
    question: 'What is your biggest daily money leak right now?',
    options: [
      { id: 'tea', label: 'Chai / Coffee / Snacks' },
      { id: 'delivery', label: 'Food Delivery Fees' },
      { id: 'rides', label: 'Auto / Cab Rides' },
      { id: 'impulse', label: 'Impulse Online Orders' },
    ],
    tipTitle: 'The 24-Hour Cart Rule',
    tipBody: 'Wait 24 hours before buying any non-essential item above ₹500 — over 60% of impulse urges vanish overnight.',
  },
  {
    question: 'How soon do you prefer settling group bills after a trip?',
    options: [
      { id: 'same_day', label: 'Same day via UPI' },
      { id: 'within_week', label: 'Within 2–3 days' },
      { id: 'payday', label: 'Next salary / pocket-money day' },
      { id: 'reminder', label: 'Whenever someone nudges' },
    ],
    tipTitle: 'Keep Group Balances Light',
    tipBody: 'Settling small ₹100–₹300 balances within 48 hours keeps friend trips drama-free and boosts your Settler Karma.',
  },
  {
    question: 'Which saving habit works best for your monthly cashflow?',
    options: [
      { id: 'pay_first', label: 'Save first on Day 1' },
      { id: 'daily_cap', label: 'Follow a daily spend cap' },
      { id: 'skip_save', label: 'Save what I skip buying' },
      { id: 'roundup', label: 'Round-up spare change' },
    ],
    tipTitle: 'Pay Yourself First',
    tipBody: 'Move even ₹500 into a separate Goal Jar on the 1st of the month instead of saving whatever is left at month-end.',
  },
  {
    question: 'For daily small spends under ₹200, what do you use most?',
    options: [
      { id: 'upi_lite', label: 'UPI Lite / Wallet' },
      { id: 'upi_pin', label: 'Standard UPI PIN' },
      { id: 'cash', label: 'Cash' },
      { id: 'card', label: 'Debit / Credit Card' },
    ],
    tipTitle: 'Declutter Your Bank Statement',
    tipBody: 'Using UPI Lite for ₹20 chai & ₹40 auto rides keeps your main bank passbook clean while SplitEasy tracks the daily total.',
  },
  {
    question: 'What motivates you most to check your expenses daily?',
    options: [
      { id: 'limit', label: "Knowing today's safe spend limit" },
      { id: 'streak', label: 'Protecting my daily streak' },
      { id: 'goal', label: 'Watching a Goal Jar grow' },
      { id: 'debt', label: 'Clearing friend dues fast' },
    ],
    tipTitle: '2-Minute Nightly Reset',
    tipBody: 'Logging today’s expenses before sleeping takes under 30 seconds and prevents the "where did ₹2,000 go?" shock on Sunday.',
  },
  {
    question: 'How do you handle shared flat/hostel small purchases (milk, water jars)?',
    options: [
      { id: 'tally', label: 'Daily tally & split at month-end' },
      { id: 'rotate', label: 'Take turns paying' },
      { id: 'kitty', label: 'Common pooled fund' },
      { id: 'instant', label: 'Split every single bill' },
    ],
    tipTitle: 'Batch Micro-Expenses',
    tipBody: 'Track daily ₹30 water jars and ₹60 milk in the group Daily Tally tab, then convert the whole month into one clean bill.',
  },
  {
    question: 'Weekend eating out: how do you keep it within budget?',
    options: [
      { id: 'cap', label: 'Set a per-person cap beforehand' },
      { id: 'home', label: 'Cook / pre-snack before going out' },
      { id: 'deals', label: 'Use dining / UPI cashback offers' },
      { id: 'no_cap', label: 'YOLO, adjust next week' },
    ],
    tipTitle: 'Use Rollover Cushioning',
    tipBody: 'Spending ₹100 under your daily limit on weekdays automatically creates a guilt-free weekend buffer in your Safe-to-Spend meter.',
  },
];

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function toIstParts(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const monthIndex = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

  const dateKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const monthKey = dateKey.slice(0, 7);

  const yesterdayShifted = new Date(Date.UTC(year, monthIndex, day - 1));
  const yesterdayKey = yesterdayShifted.toISOString().slice(0, 10);

  const twoDaysAgoShifted = new Date(Date.UTC(year, monthIndex, day - 2));
  const twoDaysAgoKey = twoDaysAgoShifted.toISOString().slice(0, 10);

  // Last 7 days & previous 7 days date keys
  const last7Keys = [];
  const prev7Keys = [];
  for (let i = 0; i < 7; i += 1) {
    last7Keys.push(new Date(Date.UTC(year, monthIndex, day - i)).toISOString().slice(0, 10));
    prev7Keys.push(new Date(Date.UTC(year, monthIndex, day - 7 - i)).toISOString().slice(0, 10));
  }

  return {
    year,
    monthIndex,
    day,
    hour,
    minute,
    daysInMonth,
    daysRemainingInMonth: Math.max(1, daysInMonth - day + 1),
    dateKey,
    monthKey,
    yesterdayKey,
    twoDaysAgoKey,
    last7Keys,
    prev7Keys,
  };
}

function getDailyMysteryAmount(userId, dateKey) {
  const seedStr = `${String(userId)}:${dateKey}:mystery`;
  let hash = 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const choices = [10, 15, 20, 25, 30, 35, 40, 50, 60, 75];
  return choices[hash % choices.length];
}

function getDailyPollTemplate(dateKey) {
  let hash = 0;
  for (let i = 0; i < dateKey.length; i += 1) {
    hash = (hash * 33 + dateKey.charCodeAt(i)) >>> 0;
  }
  return DAILY_POLL_BANK[hash % DAILY_POLL_BANK.length];
}

function computePocketMetrics(pulseDoc, now = new Date()) {
  const ist = toIstParts(now);
  const monthlyBudget = roundMoney(pulseDoc?.monthlyBudget || 0);
  const allExpenses = Array.isArray(pulseDoc?.personalExpenses) ? pulseDoc.personalExpenses : [];

  let monthSpent = 0;
  let monthSpentBeforeToday = 0;
  let todaySpent = 0;
  let yesterdaySpent = 0;
  let thisWeekSpent = 0;
  let lastWeekSpent = 0;

  const thisWeekSet = new Set(ist.last7Keys);
  const lastWeekSet = new Set(ist.prev7Keys);

  for (const exp of allExpenses) {
    const amt = Number(exp.amount) || 0;
    const dKey = String(exp.dateKey || '');
    if (dKey.startsWith(ist.monthKey)) {
      monthSpent += amt;
      if (dKey !== ist.dateKey) {
        monthSpentBeforeToday += amt;
      }
    }
    if (dKey === ist.dateKey) todaySpent += amt;
    if (dKey === ist.yesterdayKey) yesterdaySpent += amt;
    if (thisWeekSet.has(dKey)) thisWeekSpent += amt;
    if (lastWeekSet.has(dKey)) lastWeekSpent += amt;
  }

  monthSpent = roundMoney(monthSpent);
  todaySpent = roundMoney(todaySpent);
  yesterdaySpent = roundMoney(yesterdaySpent);
  thisWeekSpent = roundMoney(thisWeekSpent);
  lastWeekSpent = roundMoney(lastWeekSpent);

  const baseDailyAllowance =
    monthlyBudget > 0 ? roundMoney(monthlyBudget / ist.daysInMonth) : 0;

  // Daily starting allowance distributes remaining budget (before today's spend) over days left
  const startOfDayRemaining = Math.max(0, monthlyBudget - monthSpentBeforeToday);
  const dailyAllowanceToday =
    monthlyBudget > 0
      ? roundMoney(startOfDayRemaining / ist.daysRemainingInMonth)
      : 0;

  const remainingMonthBudget = roundMoney(monthlyBudget - monthSpent);
  const remainingToday = roundMoney(dailyAllowanceToday - todaySpent);
  const rolloverBonus = roundMoney(dailyAllowanceToday - baseDailyAllowance);

  const todayExpenses = allExpenses
    .filter((e) => e.dateKey === ist.dateKey)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((e) => ({
      _id: e._id.toString(),
      title: e.title,
      category: e.category || 'other',
      amount: roundMoney(e.amount),
      dateKey: e.dateKey,
      createdAt: e.createdAt,
    }));

  const recentExpenses = [...allExpenses]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 20)
    .map((e) => ({
      _id: e._id.toString(),
      title: e.title,
      category: e.category || 'other',
      amount: roundMoney(e.amount),
      dateKey: e.dateKey,
      createdAt: e.createdAt,
    }));

  return {
    dateKey: ist.dateKey,
    monthKey: ist.monthKey,
    daysInMonth: ist.daysInMonth,
    daysRemainingInMonth: ist.daysRemainingInMonth,
    monthlyBudget,
    monthSpent,
    remainingMonthBudget,
    baseDailyAllowance,
    dailyAllowanceToday,
    rolloverBonus,
    todaySpent,
    remainingToday,
    yesterdaySpent,
    thisWeekSpent,
    lastWeekSpent,
    todayExpenses,
    recentExpenses,
  };
}

function getEffectiveStreakState(pulseDoc, now = new Date()) {
  const ist = toIstParts(now);
  const lastCheckInDate = pulseDoc?.lastCheckInDate || '';
  const storedStreak = Number(pulseDoc?.currentStreak) || 0;
  const longestStreak = Number(pulseDoc?.longestStreak) || 0;
  const freezesRemaining =
    pulseDoc?.freezeMonth === ist.monthKey
      ? Number(pulseDoc?.freezesRemaining ?? 2)
      : 2;

  const checkedInToday = lastCheckInDate === ist.dateKey;
  const isBrokenYesterday =
    storedStreak > 0 &&
    lastCheckInDate !== ist.dateKey &&
    lastCheckInDate !== ist.yesterdayKey;
  const canUseFreeze =
    storedStreak > 0 &&
    lastCheckInDate === ist.twoDaysAgoKey &&
    freezesRemaining > 0;

  const effectiveStreak =
    lastCheckInDate === ist.dateKey || lastCheckInDate === ist.yesterdayKey
      ? storedStreak
      : 0;

  const historyMap = new Map(
    (pulseDoc?.checkInHistory || []).map((entry) => [entry.dateKey, entry.mode])
  );
  const last7Days = [...ist.last7Keys].reverse().map((dKey) => ({
    dateKey: dKey,
    mode: historyMap.get(dKey) || null,
    isToday: dKey === ist.dateKey,
  }));

  return {
    currentStreak: effectiveStreak,
    storedStreak,
    longestStreak,
    lastCheckInDate,
    checkedInToday,
    canUseFreeze,
    isBrokenYesterday,
    freezesRemaining,
    last7Days,
  };
}

module.exports = {
  toIstParts,
  roundMoney,
  getDailyMysteryAmount,
  getDailyPollTemplate,
  computePocketMetrics,
  getEffectiveStreakState,
};
