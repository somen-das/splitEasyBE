const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const backendRoot = path.resolve(__dirname, '..');

function collectJsFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectJsFiles(full));
    else if (entry.name.endsWith('.js')) results.push(full);
  }
  return results;
}

// 1. Syntax check every JS file in backend/
const jsFiles = collectJsFiles(backendRoot);
for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`Syntax check OK (${jsFiles.length} files)`);

// 2. Unit test equal-split rounding, payments, greedy debt simplification & invite codes
const {
  calculateEqualSplits,
  calculateSettlements,
  toPaise,
} = require('../utils/settlements');
const { generateInviteCode } = require('../utils/inviteCode');

const splits3 = calculateEqualSplits(100, ['u1', 'u2', 'u3']);
assert.equal(splits3.reduce((s, x) => s + toPaise(x.owedAmount), 0), 10000);
assert.deepEqual(splits3.map((x) => x.owedAmount), [33.34, 33.33, 33.33]);

const members = [
  { userId: 'A', name: 'Alice', upiId: 'alice@okicici' },
  { userId: 'B', name: 'Bob', upiId: 'bob@ybl' },
  { userId: 'C', name: 'Charlie', upiId: '' },
];
const expenses = [
  { amount: 900, paidBy: 'A', splitBetween: calculateEqualSplits(900, ['A', 'B', 'C']) },
  { amount: 300, paidBy: 'B', splitBetween: calculateEqualSplits(300, ['B', 'C']) },
];

const before = calculateSettlements(members, expenses, []);
assert.equal(before.totalSpent, 1200);
assert.equal(before.transactions.length, 2);
assert.equal(before.transactions[0].fromId, 'C');
assert.equal(before.transactions[0].amount, 450);

const after = calculateSettlements(members, expenses, [
  { fromId: 'C', fromName: 'Charlie', toId: 'A', toName: 'Alice', amount: 450 },
  { fromId: 'B', fromName: 'Bob', toId: 'A', toName: 'Alice', amount: 150 },
]);
assert.equal(after.transactions.length, 0);
assert.equal(after.totalSettled, 600);
for (const b of after.balances) {
  assert.equal(b.netBalance, 0);
}
assert.match(generateInviteCode(7), /^[A-HJ-NP-Z2-9]{7}$/);
console.log('Settlement & invite code tests OK');

// 2b. Unit test Daily Hub calculations (Safe-to-Spend, Streak, Mystery Save, Poll, Karma tier)
const {
  computePocketMetrics,
  getEffectiveStreakState,
  getDailyMysteryAmount,
  getDailyPollTemplate,
  toIstParts,
} = require('../utils/dailyStats');
const { getKarmaTier } = require('../utils/karma');

const fixedNow = new Date('2027-01-10T10:00:00Z'); // 10 Jan 2027 15:30 IST (31-day month, 22 days left)
const istNow = toIstParts(fixedNow);
assert.equal(istNow.dateKey, '2027-01-10');
assert.equal(istNow.daysInMonth, 31);
assert.equal(istNow.daysRemainingInMonth, 22);

const pocket = computePocketMetrics(
  {
    monthlyBudget: 9300, // base = 300/day
    personalExpenses: [
      { _id: 'e1', title: 'Chai', category: 'tea', amount: 100, dateKey: '2027-01-09', createdAt: fixedNow },
      { _id: 'e2', title: 'Lunch', category: 'food', amount: 150, dateKey: '2027-01-10', createdAt: fixedNow },
    ],
  },
  fixedNow
);
assert.equal(pocket.baseDailyAllowance, 300);
assert.equal(pocket.yesterdaySpent, 100);
assert.equal(pocket.todaySpent, 150);
assert.equal(pocket.monthSpent, 250);
assert.equal(pocket.dailyAllowanceToday, Math.round((9200 / 22) * 100) / 100);
assert.ok(pocket.rolloverBonus > 0, 'Rollover bonus should be positive when under-spent earlier');

const streakYesterday = getEffectiveStreakState(
  {
    currentStreak: 5,
    longestStreak: 7,
    lastCheckInDate: '2027-01-09',
    freezeMonth: '2027-01',
    freezesRemaining: 2,
    checkInHistory: [{ dateKey: '2027-01-09', mode: 'logged_all' }],
  },
  fixedNow
);
assert.equal(streakYesterday.currentStreak, 5);
assert.equal(streakYesterday.checkedInToday, false);
assert.equal(streakYesterday.canUseFreeze, false);

const streakFreezeReady = getEffectiveStreakState(
  {
    currentStreak: 6,
    longestStreak: 6,
    lastCheckInDate: '2027-01-08',
    freezeMonth: '2027-01',
    freezesRemaining: 1,
    checkInHistory: [],
  },
  fixedNow
);
assert.equal(streakFreezeReady.currentStreak, 0);
assert.equal(streakFreezeReady.canUseFreeze, true);

const m1 = getDailyMysteryAmount('user123', '2027-01-10');
assert.equal(m1, getDailyMysteryAmount('user123', '2027-01-10'));
assert.ok(m1 >= 10 && m1 <= 75);
assert.ok(getDailyPollTemplate('2027-01-10').options.length >= 2);
assert.equal(getKarmaTier(95).tier, 'Gold Settler');
console.log('Daily Hub & Karma tests OK');

// 3. HTTP smoke test (health, CORS allow/block, 401 guards, 404) without requiring live MongoDB
process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci-smoke-test-secret';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
const app = require('../server');

function httpGet(server, pathStr, headers = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: pathStr, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const health = await httpGet(server, '/api/health', { Origin: 'http://localhost:3000' });
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).status, 'ok');

    const blocked = await httpGet(server, '/api/health', { Origin: 'https://blocked.example.com' });
    assert.equal(blocked.status, 403);

    for (const protectedPath of [
      '/api/auth/me',
      '/api/groups',
      '/api/groups/past-friends',
      '/api/notifications',
      '/api/invites/pending',
      '/api/savings',
      '/api/daily',
      '/api/push/public-key',
    ]) {
      const res = await httpGet(server, protectedPath);
      assert.equal(res.status, 401, `${protectedPath} should require auth`);
    }

    const notFound = await httpGet(server, '/api/does-not-exist');
    assert.equal(notFound.status, 404);
    console.log('HTTP smoke tests OK');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error('Backend CI check failed:', err);
  process.exit(1);
});
