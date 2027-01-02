const Group = require('../models/Group');
const Expense = require('../models/Expense');
const SettlementPayment = require('../models/SettlementPayment');
const { calculateSettlements, toPaise, fromPaise } = require('./settlements');

function getKarmaTier(score) {
  if (score >= 90) return { tier: 'Gold Settler', badge: 'Instant Pay Legend' };
  if (score >= 75) return { tier: 'Trusted Member', badge: 'Reliable Payer' };
  if (score >= 55) return { tier: 'Pending Dues', badge: 'Settle Soon' };
  return { tier: 'Needs Settlement', badge: 'High Pending Dues' };
}

/**
 * Computes a user's Settler Karma Score (0-100) and real-time pending dues summary
 * across all groups they belong to.
 */
async function computeUserKarma(userId) {
  const uid = userId.toString();
  const groups = await Group.find({ 'members.userId': userId }).lean();

  if (groups.length === 0) {
    return {
      score: 90,
      ...getKarmaTier(90),
      youOweTotal: 0,
      youGetBackTotal: 0,
      pendingOweTransactions: [],
      pendingReceiveTransactions: [],
      settledPaymentsCount: 0,
      closedTripsCount: 0,
      activeTripsCount: 0,
    };
  }

  const groupIds = groups.map((g) => g._id);
  const [allExpenses, allPayments] = await Promise.all([
    Expense.find({ groupId: { $in: groupIds } })
      .populate('paidBy', 'name upiId')
      .populate('splitBetween.userId', 'name upiId')
      .lean(),
    SettlementPayment.find({ groupId: { $in: groupIds } }).lean(),
  ]);

  const expensesByGroup = new Map();
  for (const exp of allExpenses) {
    const gid = exp.groupId.toString();
    if (!expensesByGroup.has(gid)) expensesByGroup.set(gid, []);
    expensesByGroup.get(gid).push(exp);
  }

  const paymentsByGroup = new Map();
  for (const pay of allPayments) {
    const gid = pay.groupId.toString();
    if (!paymentsByGroup.has(gid)) paymentsByGroup.set(gid, []);
    paymentsByGroup.get(gid).push(pay);
  }

  let youOwePaise = 0;
  let youGetBackPaise = 0;
  let settledPaymentsCount = 0;
  let closedTripsCount = 0;
  let activeTripsCount = 0;
  const pendingOweTransactions = [];
  const pendingReceiveTransactions = [];

  for (const grp of groups) {
    const gid = grp._id.toString();
    if (grp.status === 'closed') {
      closedTripsCount += 1;
      continue;
    }
    activeTripsCount += 1;

    const members = (grp.members || []).map((m) => ({
      userId: m.userId.toString(),
      name: m.name,
      upiId: m.upiId || '',
    }));
    const grpExpenses = expensesByGroup.get(gid) || [];
    const grpPayments = paymentsByGroup.get(gid) || [];

    for (const pay of grpPayments) {
      if (pay.fromId.toString() === uid || pay.toId.toString() === uid) {
        settledPaymentsCount += 1;
      }
    }

    const result = calculateSettlements(members, grpExpenses, grpPayments);
    for (const tx of result.transactions) {
      if (tx.fromId === uid) {
        youOwePaise += toPaise(tx.amount);
        pendingOweTransactions.push({
          groupId: gid,
          groupTitle: grp.title,
          toId: tx.toId,
          toName: tx.toName,
          toUpi: tx.toUpi || '',
          amount: tx.amount,
        });
      } else if (tx.toId === uid) {
        youGetBackPaise += toPaise(tx.amount);
        pendingReceiveTransactions.push({
          groupId: gid,
          groupTitle: grp.title,
          fromId: tx.fromId,
          fromName: tx.fromName,
          amount: tx.amount,
        });
      }
    }
  }

  // Also count settled payments inside closed trips
  for (const pay of allPayments) {
    const grp = groups.find((g) => g._id.toString() === pay.groupId.toString());
    if (grp?.status === 'closed' && (pay.fromId.toString() === uid || pay.toId.toString() === uid)) {
      settledPaymentsCount += 1;
    }
  }

  const youOweTotal = fromPaise(youOwePaise);
  const youGetBackTotal = fromPaise(youGetBackPaise);

  // Score calculation: starts at 85, rewards settled payments & closed trips, penalizes pending owed tx/amount
  let score = 85;
  score += Math.min(12, settledPaymentsCount * 3);
  score += Math.min(8, closedTripsCount * 4);
  score -= Math.min(24, pendingOweTransactions.length * 8);
  score -= Math.min(16, Math.floor(youOweTotal / 500) * 2);
  if (pendingOweTransactions.length === 0 && (settledPaymentsCount > 0 || closedTripsCount > 0)) {
    score = Math.max(score, 95);
  }
  score = Math.max(30, Math.min(100, Math.round(score)));

  return {
    score,
    ...getKarmaTier(score),
    youOweTotal,
    youGetBackTotal,
    pendingOweTransactions,
    pendingReceiveTransactions,
    settledPaymentsCount,
    closedTripsCount,
    activeTripsCount,
  };
}

module.exports = {
  computeUserKarma,
  getKarmaTier,
};
