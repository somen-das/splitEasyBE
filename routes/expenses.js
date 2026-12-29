const express = require('express');
const mongoose = require('mongoose');
const Group = require('../models/Group');
const Expense = require('../models/Expense');
const SettlementPayment = require('../models/SettlementPayment');
const User = require('../models/User');
const authMiddleware = require('../middleware/auth');
const { notifyGroupUpdate } = require('../utils/notify');
const {
  calculateEqualSplits,
  calculateSettlements,
  toPaise,
  fromPaise,
} = require('../utils/settlements');

const router = express.Router({ mergeParams: true });

router.use(authMiddleware);

async function ensureGroupMember(groupId, userId) {
  if (!mongoose.Types.ObjectId.isValid(groupId)) {
    const error = new Error('Invalid group ID');
    error.statusCode = 400;
    throw error;
  }

  const group = await Group.findById(groupId);
  if (!group) {
    const error = new Error('Group not found');
    error.statusCode = 404;
    throw error;
  }

  const isMember = group.members.some(
    (member) => member.userId.toString() === userId.toString()
  );
  if (!isMember) {
    const error = new Error('You are not a member of this group');
    error.statusCode = 403;
    throw error;
  }

  return group;
}

function assertGroupActive(group, action = 'modify this trip') {
  if (group.status === 'closed') {
    const error = new Error(`This trip is closed and read-only. You cannot ${action}.`);
    error.statusCode = 403;
    throw error;
  }
}

async function getMembersForSettlement(group) {
  if (group.status === 'closed') {
    return group.members.map((m) => ({
      userId: m.userId.toString(),
      name: m.name,
      upiId: m.upiId || '',
    }));
  }

  const memberUserIds = group.members.map((m) => m.userId);
  const freshUsers = await User.find({ _id: { $in: memberUserIds } })
    .select('name upiId')
    .lean();
  const userMap = new Map(freshUsers.map((u) => [u._id.toString(), u]));

  return group.members.map((m) => {
    const fresh = userMap.get(m.userId.toString());
    return {
      userId: m.userId.toString(),
      name: fresh?.name || m.name,
      upiId: fresh !== undefined ? fresh.upiId || '' : m.upiId || '',
    };
  });
}

function formatPayment(payment) {
  return {
    _id: payment._id.toString(),
    groupId: payment.groupId.toString(),
    fromId: payment.fromId.toString(),
    fromName: payment.fromName,
    toId: payment.toId.toString(),
    toName: payment.toName,
    toUpi: payment.toUpi || '',
    amount: payment.amount,
    recordedBy: payment.recordedBy ? payment.recordedBy.toString() : '',
    recordedByName: payment.recordedByName || '',
    paidAt: payment.paidAt,
  };
}

// POST /api/groups/:groupId/expenses
router.post('/expenses', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'add expenses');

    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const rawAmount = Number(req.body.amount);
    const paidById = req.body.paidBy ? String(req.body.paidBy) : req.user._id.toString();
    const rawSplitBetween = Array.isArray(req.body.splitBetween) ? req.body.splitBetween : [];

    if (!title) {
      return res.status(400).json({ message: 'Expense title is required' });
    }
    if (title.length > 120) {
      return res.status(400).json({ message: 'Expense title cannot exceed 120 characters' });
    }
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return res.status(400).json({ message: 'Amount must be a positive number' });
    }

    const normalizedAmount = fromPaise(toPaise(rawAmount));
    if (normalizedAmount <= 0) {
      return res.status(400).json({ message: 'Amount must be at least 0.01' });
    }

    const memberIds = new Set(group.members.map((m) => m.userId.toString()));
    if (!memberIds.has(paidById)) {
      return res.status(400).json({ message: 'Payer must be a member of this group' });
    }

    const uniqueSplitIds = [
      ...new Set(
        rawSplitBetween
          .map((item) => (typeof item === 'object' && item !== null ? item.userId : item))
          .filter(Boolean)
          .map((id) => String(id))
      ),
    ];

    if (uniqueSplitIds.length === 0) {
      return res.status(400).json({ message: 'Select at least one member to split the expense' });
    }

    const invalidSplit = uniqueSplitIds.find((id) => !memberIds.has(id));
    if (invalidSplit) {
      return res.status(400).json({ message: 'All split participants must belong to this group' });
    }

    const splitBetween = calculateEqualSplits(normalizedAmount, uniqueSplitIds);

    const created = await Expense.create({
      groupId: group._id,
      title,
      amount: normalizedAmount,
      paidBy: paidById,
      splitBetween,
    });

    const populated = await Expense.findById(created._id)
      .populate('paidBy', 'name upiId')
      .lean();

    notifyGroupUpdate({
      group,
      actorId: req.user._id,
      type: 'EXPENSE_ADDED',
      title: `${group.title}: New expense`,
      body: `${req.user.name} added "${title}" (₹${normalizedAmount.toFixed(2).replace(/\.00$/, '')})`,
    });

    return res.status(201).json({ expense: populated });
  } catch (err) {
    return next(err);
  }
});

// GET /api/groups/:groupId/expenses
router.get('/expenses', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);

    const expenses = await Expense.find({ groupId: group._id })
      .sort({ createdAt: -1 })
      .populate('paidBy', 'name upiId')
      .lean();

    const totalSpentPaise = expenses.reduce((sum, exp) => sum + toPaise(exp.amount), 0);

    return res.status(200).json({
      expenses,
      totalSpent: fromPaise(totalSpentPaise),
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/groups/:groupId/expenses/:expenseId
router.delete('/expenses/:expenseId', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'delete expenses');

    const { expenseId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      return res.status(400).json({ message: 'Invalid expense ID' });
    }

    const deleted = await Expense.findOneAndDelete({
      _id: expenseId,
      groupId: group._id,
    });

    if (!deleted) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    notifyGroupUpdate({
      group,
      actorId: req.user._id,
      type: 'EXPENSE_DELETED',
      title: `${group.title}: Expense removed`,
      body: `${req.user.name} deleted "${deleted.title}"`,
    });

    return res.status(200).json({
      message: 'Expense deleted',
      expenseId: deleted._id.toString(),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/groups/:groupId/settlements
router.get('/settlements', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);

    const [members, expenses, payments] = await Promise.all([
      getMembersForSettlement(group),
      Expense.find({ groupId: group._id })
        .populate('paidBy', 'name upiId')
        .populate('splitBetween.userId', 'name upiId')
        .lean(),
      SettlementPayment.find({ groupId: group._id }).sort({ paidAt: -1 }).lean(),
    ]);

    const result = calculateSettlements(members, expenses, payments);

    return res.status(200).json({
      groupId: group._id.toString(),
      groupTitle: group.title,
      status: group.status || 'active',
      closedAt: group.closedAt || null,
      closedByName: group.closedByName || '',
      totalSpent: result.totalSpent,
      totalSettled: result.totalSettled,
      balances: result.balances,
      transactions: result.transactions,
      payments: payments.map(formatPayment),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/:groupId/settlements/pay
router.post('/settlements/pay', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'record payments');

    const fromId = req.body.fromId ? String(req.body.fromId) : '';
    const toId = req.body.toId ? String(req.body.toId) : '';
    const rawAmount = Number(req.body.amount);
    const autoClose = Boolean(req.body.autoClose);

    if (!mongoose.Types.ObjectId.isValid(fromId) || !mongoose.Types.ObjectId.isValid(toId)) {
      return res.status(400).json({ message: 'Valid payer and receiver IDs are required' });
    }
    if (fromId === toId) {
      return res.status(400).json({ message: 'Payer and receiver must be different members' });
    }
    if (req.user._id.toString() !== toId) {
      return res.status(403).json({
        message: 'Only the receiver can mark this payment as paid after confirming receipt.',
      });
    }
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return res.status(400).json({ message: 'Payment amount must be greater than zero' });
    }

    const amountPaise = toPaise(rawAmount);
    const normalizedAmount = fromPaise(amountPaise);

    const [members, expenses, existingPayments] = await Promise.all([
      getMembersForSettlement(group),
      Expense.find({ groupId: group._id })
        .populate('paidBy', 'name upiId')
        .populate('splitBetween.userId', 'name upiId')
        .lean(),
      SettlementPayment.find({ groupId: group._id }).sort({ paidAt: -1 }).lean(),
    ]);

    const memberMap = new Map(members.map((m) => [m.userId, m]));
    const fromMember = memberMap.get(fromId);
    const toMember = memberMap.get(toId);
    if (!fromMember || !toMember) {
      return res.status(400).json({ message: 'Both users must be members of this group' });
    }

    const beforeResult = calculateSettlements(members, expenses, existingPayments);
    const matchingTx = beforeResult.transactions.find(
      (tx) =>
        tx.fromId === fromId &&
        tx.toId === toId &&
        Math.abs(toPaise(tx.amount) - amountPaise) <= 1
    );

    if (!matchingTx) {
      return res.status(409).json({
        message: 'This payment has already been settled or the balance changed. Please refresh.',
      });
    }

    const created = await SettlementPayment.create({
      groupId: group._id,
      fromId: fromMember.userId,
      fromName: fromMember.name,
      toId: toMember.userId,
      toName: toMember.name,
      toUpi: toMember.upiId || '',
      amount: normalizedAmount,
      recordedBy: req.user._id,
      recordedByName: req.user.name,
    });

    const allPayments = [created.toObject(), ...existingPayments];
    const afterResult = calculateSettlements(members, expenses, allPayments);

    let groupClosed = false;
    let closedAt = group.closedAt || null;
    let closedByName = group.closedByName || '';

    const isCreator = group.createdBy.toString() === req.user._id.toString();
    if (autoClose && isCreator && afterResult.transactions.length === 0) {
      const closedGroup = await Group.findOneAndUpdate(
        { _id: group._id, status: { $ne: 'closed' } },
        {
          $set: {
            status: 'closed',
            closedAt: new Date(),
            closedBy: req.user._id,
            closedByName: req.user.name,
            members: members.map((m) => ({
              userId: m.userId,
              name: m.name,
              upiId: m.upiId || '',
            })),
          },
        },
        { new: true }
      );
      if (closedGroup) {
        groupClosed = true;
        closedAt = closedGroup.closedAt;
        closedByName = closedGroup.closedByName;
      }
    }

    const formattedAmount = normalizedAmount.toFixed(2).replace(/\.00$/, '');
    notifyGroupUpdate({
      group,
      actorId: req.user._id,
      type: groupClosed ? 'TRIP_CLOSED' : 'PAYMENT_CONFIRMED',
      title: groupClosed
        ? `${group.title}: Settled & closed`
        : `${group.title}: Payment confirmed`,
      body: groupClosed
        ? `${req.user.name} confirmed ₹${formattedAmount} from ${fromMember.name} and closed the trip.`
        : `${toMember.name} confirmed receiving ₹${formattedAmount} from ${fromMember.name}.`,
    });

    return res.status(201).json({
      payment: formatPayment(created),
      groupClosed,
      settlements: {
        groupId: group._id.toString(),
        groupTitle: group.title,
        status: groupClosed ? 'closed' : group.status || 'active',
        closedAt,
        closedByName,
        totalSpent: afterResult.totalSpent,
        totalSettled: afterResult.totalSettled,
        balances: afterResult.balances,
        transactions: afterResult.transactions,
        payments: allPayments.map(formatPayment),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/groups/:groupId/settlements/:paymentId
router.delete('/settlements/:paymentId', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'undo payments');

    const { paymentId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(paymentId)) {
      return res.status(400).json({ message: 'Invalid payment ID' });
    }

    const existing = await SettlementPayment.findOne({
      _id: paymentId,
      groupId: group._id,
    });

    if (!existing) {
      return res.status(404).json({ message: 'Payment record not found' });
    }

    if (existing.toId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        message: 'Only the receiver can undo this payment confirmation.',
      });
    }

    await existing.deleteOne();

    notifyGroupUpdate({
      group,
      actorId: req.user._id,
      type: 'PAYMENT_UNDONE',
      title: `${group.title}: Payment undone`,
      body: `${req.user.name} undid the ₹${Number(existing.amount).toFixed(2).replace(/\.00$/, '')} payment from ${existing.fromName}.`,
    });

    return res.status(200).json({
      message: 'Payment undone',
      paymentId: existing._id.toString(),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
