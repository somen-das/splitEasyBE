function toPaise(amount) {
  return Math.round(Number(amount) * 100);
}

function fromPaise(paise) {
  return Math.round(paise) / 100;
}

/**
 * Splits an amount equally in integer paise so the individual owed amounts
 * always sum strictly to the original expense amount.
 */
function calculateEqualSplits(amount, userIds) {
  const totalPaise = toPaise(amount);
  const count = userIds.length;
  const baseShare = Math.floor(totalPaise / count);
  const remainder = totalPaise - baseShare * count;

  return userIds.map((userId, index) => ({
    userId,
    owedAmount: fromPaise(baseShare + (index < remainder ? 1 : 0)),
  }));
}

function ensureMemberEntry(memberMap, id, name, upiId) {
  if (!memberMap.has(id)) {
    memberMap.set(id, {
      userId: id,
      name: name || 'Former member',
      upiId: upiId || '',
      totalPaidPaise: 0,
      totalOwedPaise: 0,
      settlementPaidPaise: 0,
      settlementReceivedPaise: 0,
    });
  }
  return memberMap.get(id);
}

/**
 * Computes per-member totals, net balances
 *   netBalance = (totalPaid - totalOwed) + (settlementPaid - settlementReceived)
 * and the minimum number of remaining settlement transfers via Greedy Debt Simplification.
 */
function calculateSettlements(members, expenses, payments = []) {
  const memberMap = new Map();

  for (const member of members) {
    const id = member.userId.toString();
    memberMap.set(id, {
      userId: id,
      name: member.name || 'Member',
      upiId: member.upiId || '',
      totalPaidPaise: 0,
      totalOwedPaise: 0,
      settlementPaidPaise: 0,
      settlementReceivedPaise: 0,
    });
  }

  let totalSpentPaise = 0;

  for (const expense of expenses) {
    const amountPaise = toPaise(expense.amount);
    totalSpentPaise += amountPaise;

    const payerId = (expense.paidBy?._id || expense.paidBy).toString();
    ensureMemberEntry(
      memberMap,
      payerId,
      expense.paidBy?.name,
      expense.paidBy?.upiId
    ).totalPaidPaise += amountPaise;

    for (const split of expense.splitBetween || []) {
      const splitUserId = (split.userId?._id || split.userId).toString();
      ensureMemberEntry(
        memberMap,
        splitUserId,
        split.userId?.name,
        split.userId?.upiId
      ).totalOwedPaise += toPaise(split.owedAmount);
    }
  }

  let totalSettledPaise = 0;

  for (const payment of payments) {
    const amountPaise = toPaise(payment.amount);
    if (amountPaise <= 0) continue;
    totalSettledPaise += amountPaise;

    const fromId = (payment.fromId?._id || payment.fromId).toString();
    const toId = (payment.toId?._id || payment.toId).toString();

    ensureMemberEntry(memberMap, fromId, payment.fromName, '').settlementPaidPaise += amountPaise;
    ensureMemberEntry(memberMap, toId, payment.toName, payment.toUpi).settlementReceivedPaise +=
      amountPaise;
  }

  const balances = [];
  const creditors = [];
  const debtors = [];

  for (const entry of memberMap.values()) {
    const netPaise =
      entry.totalPaidPaise -
      entry.totalOwedPaise +
      entry.settlementPaidPaise -
      entry.settlementReceivedPaise;

    balances.push({
      userId: entry.userId,
      name: entry.name,
      upiId: entry.upiId,
      totalPaid: fromPaise(entry.totalPaidPaise),
      totalOwed: fromPaise(entry.totalOwedPaise),
      settlementPaid: fromPaise(entry.settlementPaidPaise),
      settlementReceived: fromPaise(entry.settlementReceivedPaise),
      netBalance: fromPaise(netPaise),
    });

    if (netPaise > 0) {
      creditors.push({
        userId: entry.userId,
        name: entry.name,
        upiId: entry.upiId,
        amountPaise: netPaise,
      });
    } else if (netPaise < 0) {
      debtors.push({
        userId: entry.userId,
        name: entry.name,
        upiId: entry.upiId,
        amountPaise: -netPaise,
      });
    }
  }

  balances.sort((a, b) => b.netBalance - a.netBalance);

  // Greedy Debt Simplification: always settle the largest remaining debtor with
  // the largest remaining creditor to minimize total transaction count.
  const transactions = [];
  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort((a, b) => b.amountPaise - a.amountPaise);
    debtors.sort((a, b) => b.amountPaise - a.amountPaise);

    const creditor = creditors[0];
    const debtor = debtors[0];
    const settledPaise = Math.min(creditor.amountPaise, debtor.amountPaise);

    if (settledPaise > 0) {
      transactions.push({
        fromId: debtor.userId,
        fromName: debtor.name,
        toId: creditor.userId,
        toName: creditor.name,
        toUpi: creditor.upiId || '',
        amount: fromPaise(settledPaise),
      });
    }

    creditor.amountPaise -= settledPaise;
    debtor.amountPaise -= settledPaise;

    if (creditor.amountPaise === 0) creditors.shift();
    if (debtor.amountPaise === 0) debtors.shift();
  }

  return {
    totalSpent: fromPaise(totalSpentPaise),
    totalSettled: fromPaise(totalSettledPaise),
    balances,
    transactions,
  };
}

module.exports = {
  toPaise,
  fromPaise,
  calculateEqualSplits,
  calculateSettlements,
};
