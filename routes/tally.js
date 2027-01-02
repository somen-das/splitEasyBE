const express = require('express');
const mongoose = require('mongoose');
const TallyItem = require('../models/TallyItem');
const Expense = require('../models/Expense');
const authMiddleware = require('../middleware/auth');
const { ensureGroupMember, assertGroupActive } = require('../utils/groupAccess');
const { calculateEqualSplits, toPaise, fromPaise } = require('../utils/settlements');
const { notifyGroupUpdate } = require('../utils/notify');
const { getIO } = require('../utils/realtime');

const router = express.Router({ mergeParams: true });

router.use(authMiddleware);

function serializeTallyItem(doc) {
  const breakdownMap = new Map();
  for (const log of doc.logs || []) {
    const uid = log.userId.toString();
    const existing = breakdownMap.get(uid) || {
      userId: uid,
      userName: log.userName || 'Member',
      netCount: 0,
    };
    existing.netCount += Number(log.delta) || 0;
    breakdownMap.set(uid, existing);
  }

  const memberCounts = [...breakdownMap.values()]
    .filter((m) => m.netCount > 0)
    .sort((a, b) => b.netCount - a.netCount);

  const count = Math.max(0, Number(doc.count) || 0);
  const unitPrice = Number(doc.unitPrice) || 0;

  return {
    _id: doc._id.toString(),
    groupId: doc.groupId.toString(),
    title: doc.title,
    unitPrice,
    count,
    estimatedTotal: fromPaise(toPaise(count * unitPrice)),
    memberCounts,
    recentLogs: [...(doc.logs || [])]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 6)
      .map((l) => ({
        _id: l._id.toString(),
        userId: l.userId.toString(),
        userName: l.userName,
        delta: l.delta,
        createdAt: l.createdAt,
      })),
    updatedAt: doc.updatedAt,
  };
}

function broadcastGroupRefresh(group, actorId, type = 'TALLY_UPDATED') {
  const io = getIO();
  if (!io) return;
  const groupId = group._id.toString();
  const memberIds = [...new Set((group.members || []).map((m) => m.userId.toString()))];
  const rooms = [`group:${groupId}`, ...memberIds.map((id) => `user:${id}`)];
  io.to(rooms).emit('group:updated', {
    groupId,
    groupTitle: group.title,
    type,
    actorId: actorId.toString(),
    timestamp: new Date().toISOString(),
  });
}

// GET /api/groups/:groupId/tally
router.get('/', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    const items = await TallyItem.find({ groupId: group._id }).sort({ updatedAt: -1 }).lean();
    return res.status(200).json({
      items: items.map(serializeTallyItem),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/:groupId/tally
router.post('/', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'add tally trackers');

    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const rawPrice = req.body.unitPrice !== undefined ? Number(req.body.unitPrice) : 0;
    const unitPrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? fromPaise(toPaise(rawPrice)) : 0;

    if (!title) {
      return res.status(400).json({ message: 'Tally item title is required' });
    }
    if (title.length > 80) {
      return res.status(400).json({ message: 'Tally item title cannot exceed 80 characters' });
    }
    if (unitPrice > 1000000) {
      return res.status(400).json({ message: 'Unit price is too large' });
    }

    const existingCount = await TallyItem.countDocuments({ groupId: group._id });
    if (existingCount >= 20) {
      return res.status(400).json({ message: 'Maximum 20 tally trackers per group' });
    }

    const created = await TallyItem.create({
      groupId: group._id,
      title,
      unitPrice,
      count: 0,
      logs: [],
      createdBy: req.user._id,
      updatedAt: new Date(),
    });

    broadcastGroupRefresh(group, req.user._id);
    return res.status(201).json({ item: serializeTallyItem(created) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/:groupId/tally/:itemId/tap
router.post('/:itemId/tap', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'update daily tallies');

    const { itemId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid tally item ID' });
    }

    const delta = Number(req.body.delta) === -1 ? -1 : 1;
    const item = await TallyItem.findOne({ _id: itemId, groupId: group._id });
    if (!item) {
      return res.status(404).json({ message: 'Tally item not found' });
    }

    if (delta === -1 && item.count <= 0) {
      return res.status(400).json({ message: 'Count cannot go below 0' });
    }

    item.count = Math.max(0, item.count + delta);
    item.logs.push({
      userId: req.user._id,
      userName: req.user.name,
      delta,
      createdAt: new Date(),
    });
    if (item.logs.length > 200) {
      item.logs = item.logs.slice(-200);
    }
    item.updatedAt = new Date();
    await item.save();

    broadcastGroupRefresh(group, req.user._id);
    return res.status(200).json({ item: serializeTallyItem(item) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/:groupId/tally/:itemId/convert
router.post('/:itemId/convert', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'convert tally into an expense');

    const { itemId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid tally item ID' });
    }

    const item = await TallyItem.findOne({ _id: itemId, groupId: group._id });
    if (!item) {
      return res.status(404).json({ message: 'Tally item not found' });
    }
    if (item.count <= 0) {
      return res.status(400).json({ message: 'Tap +1 at least once before converting to a bill' });
    }

    const rawAmount =
      req.body.amount !== undefined ? Number(req.body.amount) : item.count * (item.unitPrice || 0);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return res.status(400).json({ message: 'Enter a valid bill amount greater than zero' });
    }
    const normalizedAmount = fromPaise(toPaise(rawAmount));
    if (normalizedAmount <= 0) {
      return res.status(400).json({ message: 'Amount must be at least ₹0.01' });
    }

    const memberIds = group.members.map((m) => m.userId.toString());
    const memberSet = new Set(memberIds);

    const paidById = req.body.paidBy ? String(req.body.paidBy) : req.user._id.toString();
    if (!memberSet.has(paidById)) {
      return res.status(400).json({ message: 'Payer must be a member of this group' });
    }

    const rawSplit = Array.isArray(req.body.splitBetween) ? req.body.splitBetween : memberIds;
    const uniqueSplitIds = [...new Set(rawSplit.map((id) => String(id)).filter((id) => memberSet.has(id)))];
    if (uniqueSplitIds.length === 0) {
      return res.status(400).json({ message: 'Select at least one member to split the bill' });
    }

    const splitBetween = calculateEqualSplits(normalizedAmount, uniqueSplitIds);
    const expenseTitle = `${item.title} (${item.count}x tally)`;

    const createdExpense = await Expense.create({
      groupId: group._id,
      title: expenseTitle.slice(0, 120),
      amount: normalizedAmount,
      paidBy: paidById,
      splitBetween,
    });

    // Reset tally counter for the next cycle
    item.count = 0;
    item.logs = [];
    item.updatedAt = new Date();
    await item.save();

    notifyGroupUpdate({
      group,
      actorId: req.user._id,
      type: 'EXPENSE_ADDED',
      title: `${group.title}: Tally converted`,
      body: `${req.user.name} converted "${expenseTitle}" (₹${normalizedAmount.toFixed(2).replace(/\.00$/, '')}) into a bill.`,
    });

    const populated = await Expense.findById(createdExpense._id)
      .populate('paidBy', 'name upiId')
      .lean();

    return res.status(201).json({
      expense: populated,
      item: serializeTallyItem(item),
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/groups/:groupId/tally/:itemId
router.delete('/:itemId', async (req, res, next) => {
  try {
    const group = await ensureGroupMember(req.params.groupId, req.user._id);
    assertGroupActive(group, 'delete tally trackers');

    const { itemId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid tally item ID' });
    }

    const deleted = await TallyItem.findOneAndDelete({ _id: itemId, groupId: group._id });
    if (!deleted) {
      return res.status(404).json({ message: 'Tally item not found' });
    }

    broadcastGroupRefresh(group, req.user._id);
    return res.status(200).json({ message: 'Tally tracker deleted', itemId });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
