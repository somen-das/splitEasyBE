const express = require('express');
const mongoose = require('mongoose');
const Group = require('../models/Group');
const Expense = require('../models/Expense');
const SettlementPayment = require('../models/SettlementPayment');
const User = require('../models/User');
const authMiddleware = require('../middleware/auth');
const { generateInviteCode } = require('../utils/inviteCode');
const { calculateSettlements } = require('../utils/settlements');
const { notifyGroupUpdate } = require('../utils/notify');

const router = express.Router();

router.use(authMiddleware);

async function createUniqueInviteCode() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateInviteCode(7);
    const exists = await Group.exists({ inviteCode: candidate });
    if (!exists) return candidate;
  }
  return generateInviteCode(10);
}

function normalizeGroupBase(groupDoc) {
  const group = groupDoc.toObject ? groupDoc.toObject() : { ...groupDoc };
  group.createdBy = group.createdBy ? group.createdBy.toString() : '';
  group.status = group.status || 'active';
  group.closedAt = group.closedAt || null;
  group.closedBy = group.closedBy ? group.closedBy.toString() : null;
  group.closedByName = group.closedByName || '';
  return group;
}

async function hydrateGroupMembers(groupDoc) {
  const group = normalizeGroupBase(groupDoc);
  // Closed trips remain frozen with their exact member snapshot at close time.
  if (group.status === 'closed') {
    group.members = group.members.map((member) => ({
      userId: member.userId.toString(),
      name: member.name,
      upiId: member.upiId || '',
    }));
    return group;
  }

  const userIds = group.members.map((m) => m.userId);
  const users = await User.find({ _id: { $in: userIds } }).select('name upiId').lean();
  const userMap = new Map(users.map((u) => [u._id.toString(), u]));

  group.members = group.members.map((member) => {
    const fresh = userMap.get(member.userId.toString());
    return {
      userId: member.userId.toString(),
      name: fresh?.name || member.name,
      upiId: fresh !== undefined ? fresh.upiId || '' : member.upiId || '',
    };
  });
  return group;
}

// POST /api/groups
router.post('/', async (req, res, next) => {
  try {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      return res.status(400).json({ message: 'Group title is required' });
    }
    if (title.length > 100) {
      return res.status(400).json({ message: 'Group title cannot exceed 100 characters' });
    }

    const inviteCode = await createUniqueInviteCode();
    const group = await Group.create({
      title,
      inviteCode,
      createdBy: req.user._id,
      status: 'active',
      members: [
        {
          userId: req.user._id,
          name: req.user.name,
          upiId: req.user.upiId || '',
        },
      ],
    });

    return res.status(201).json({
      group: {
        ...normalizeGroupBase(group),
        members: group.members.map((m) => ({
          userId: m.userId.toString(),
          name: m.name,
          upiId: m.upiId || '',
        })),
        totalSpent: 0,
        expenseCount: 0,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/groups
router.get('/', async (req, res, next) => {
  try {
    const groups = await Group.find({ 'members.userId': req.user._id })
      .sort({ createdAt: -1 })
      .lean();

    const groupIds = groups.map((g) => g._id);
    const stats =
      groupIds.length > 0
        ? await Expense.aggregate([
            { $match: { groupId: { $in: groupIds } } },
            {
              $group: {
                _id: '$groupId',
                totalSpent: { $sum: '$amount' },
                expenseCount: { $sum: 1 },
              },
            },
          ])
        : [];

    const statsMap = new Map(
      stats.map((item) => [
        item._id.toString(),
        {
          totalSpent: Math.round(item.totalSpent * 100) / 100,
          expenseCount: item.expenseCount,
        },
      ])
    );

    const enriched = groups.map((group) => {
      const normalized = normalizeGroupBase(group);
      const groupStats = statsMap.get(group._id.toString()) || { totalSpent: 0, expenseCount: 0 };
      return {
        ...normalized,
        members: normalized.members.map((m) => ({
          userId: m.userId.toString(),
          name: m.name,
          upiId: m.upiId || '',
        })),
        totalSpent: groupStats.totalSpent,
        expenseCount: groupStats.expenseCount,
      };
    });

    return res.status(200).json({ groups: enriched });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/join/:inviteCode
router.post('/join/:inviteCode', async (req, res, next) => {
  try {
    const rawCode = typeof req.params.inviteCode === 'string' ? req.params.inviteCode : '';
    const inviteCode = rawCode.trim().toUpperCase();

    if (!inviteCode) {
      return res.status(400).json({ message: 'Invite code is required' });
    }

    const group = await Group.findOne({ inviteCode });
    if (!group) {
      return res.status(404).json({ message: 'No group found with that invite code' });
    }

    const userIdStr = req.user._id.toString();
    const existingMember = group.members.find((m) => m.userId.toString() === userIdStr);
    let alreadyMember = false;

    if (existingMember) {
      alreadyMember = true;
      // Only refresh member snapshot while the trip is still active.
      if (
        group.status !== 'closed' &&
        (existingMember.name !== req.user.name || existingMember.upiId !== (req.user.upiId || ''))
      ) {
        existingMember.name = req.user.name;
        existingMember.upiId = req.user.upiId || '';
        await group.save();
      }
    } else {
      if (group.status === 'closed') {
        return res
          .status(403)
          .json({ message: 'This trip is closed and no longer accepts new members.' });
      }
      group.members.push({
        userId: req.user._id,
        name: req.user.name,
        upiId: req.user.upiId || '',
      });
      await group.save();

      notifyGroupUpdate({
        group,
        actorId: req.user._id,
        type: 'MEMBER_JOINED',
        title: `${group.title}: New member`,
        body: `${req.user.name} joined the group.`,
      });
    }

    const hydrated = await hydrateGroupMembers(group);
    return res.status(200).json({ group: hydrated, alreadyMember });
  } catch (err) {
    return next(err);
  }
});

// POST /api/groups/:id/close
router.post('/:id/close', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid group ID' });
    }

    const group = await Group.findById(id);
    if (!group) {
      return res.status(404).json({ message: 'Group not found' });
    }

    const isMember = group.members.some(
      (member) => member.userId.toString() === req.user._id.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'You are not a member of this group' });
    }

    if (group.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        message: 'Only the trip creator can close this trip.',
      });
    }

    if (group.status === 'closed') {
      return res.status(409).json({ message: 'This trip is already closed.' });
    }

    const hydrated = await hydrateGroupMembers(group);
    const [expenses, payments] = await Promise.all([
      Expense.find({ groupId: group._id })
        .populate('paidBy', 'name upiId')
        .populate('splitBetween.userId', 'name upiId')
        .lean(),
      SettlementPayment.find({ groupId: group._id }).lean(),
    ]);

    const result = calculateSettlements(hydrated.members, expenses, payments);
    if (result.transactions.length > 0) {
      return res.status(400).json({
        message: `Complete all ${result.transactions.length} pending payment${
          result.transactions.length === 1 ? '' : 's'
        } before closing this trip.`,
        pendingCount: result.transactions.length,
      });
    }

    const closedGroup = await Group.findOneAndUpdate(
      { _id: group._id, status: { $ne: 'closed' } },
      {
        $set: {
          status: 'closed',
          closedAt: new Date(),
          closedBy: req.user._id,
          closedByName: req.user.name,
          members: hydrated.members.map((m) => ({
            userId: m.userId,
            name: m.name,
            upiId: m.upiId || '',
          })),
        },
      },
      { new: true }
    );

    if (!closedGroup) {
      return res.status(409).json({ message: 'This trip is already closed.' });
    }

    notifyGroupUpdate({
      group: closedGroup,
      actorId: req.user._id,
      type: 'TRIP_CLOSED',
      title: `${closedGroup.title}: Trip closed`,
      body: `${req.user.name} closed the trip and archived it into read-only history.`,
    });

    return res.status(200).json({
      message: 'Trip closed and saved to history.',
      group: await hydrateGroupMembers(closedGroup),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/groups/past-friends (must stay above GET /:id)
router.get('/past-friends', async (req, res, next) => {
  try {
    const meId = req.user._id.toString();
    const myGroups = await Group.find({ 'members.userId': req.user._id })
      .select('members')
      .lean();

    const counts = new Map();
    const fallbackMap = new Map();

    for (const grp of myGroups) {
      const seenInGroup = new Set();
      for (const member of grp.members || []) {
        const uid = member.userId.toString();
        if (uid === meId || seenInGroup.has(uid)) continue;
        seenInGroup.add(uid);
        counts.set(uid, (counts.get(uid) || 0) + 1);
        if (!fallbackMap.has(uid)) {
          fallbackMap.set(uid, { name: member.name, upiId: member.upiId || '' });
        }
      }
    }

    const friendIds = [...counts.keys()];
    if (friendIds.length === 0) {
      return res.status(200).json({ friends: [] });
    }

    const freshUsers = await User.find({ _id: { $in: friendIds } })
      .select('name upiId')
      .lean();
    const freshMap = new Map(freshUsers.map((u) => [u._id.toString(), u]));

    const friends = friendIds
      .map((uid) => {
        const fresh = freshMap.get(uid);
        const fallback = fallbackMap.get(uid);
        return {
          userId: uid,
          name: fresh?.name || fallback?.name || 'Member',
          upiId: fresh !== undefined ? fresh.upiId || '' : fallback?.upiId || '',
          sharedGroupCount: counts.get(uid) || 1,
        };
      })
      .sort((a, b) => b.sharedGroupCount - a.sharedGroupCount || a.name.localeCompare(b.name));

    return res.status(200).json({ friends });
  } catch (err) {
    return next(err);
  }
});

// GET /api/groups/:id
router.get('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid group ID' });
    }

    const group = await Group.findById(id);
    if (!group) {
      return res.status(404).json({ message: 'Group not found' });
    }

    const isMember = group.members.some(
      (member) => member.userId.toString() === req.user._id.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'You are not a member of this group' });
    }

    const hydrated = await hydrateGroupMembers(group);
    return res.status(200).json({ group: hydrated });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
