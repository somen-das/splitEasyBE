const express = require('express');
const mongoose = require('mongoose');
const Group = require('../models/Group');
const GroupInvite = require('../models/GroupInvite');
const Notification = require('../models/Notification');
const authMiddleware = require('../middleware/auth');
const { getIO } = require('../utils/realtime');
const { notifyGroupInvites, notifyGroupUpdate } = require('../utils/notify');

const router = express.Router();

router.use(authMiddleware);

async function getPastFriendIdSet(userId) {
  const meId = userId.toString();
  const groups = await Group.find({ 'members.userId': userId })
    .select('members.userId')
    .lean();
  const set = new Set();
  for (const grp of groups) {
    for (const member of grp.members || []) {
      const uid = member.userId.toString();
      if (uid !== meId) set.add(uid);
    }
  }
  return set;
}

async function markInviteNotificationsRead(inviteId, userId) {
  await Notification.updateMany(
    { inviteId, userId, isRead: false },
    { $set: { isRead: true } }
  ).catch(() => {});
}

// GET /api/invites/pending (current user's incoming pending invites)
router.get('/pending', async (req, res, next) => {
  try {
    const invites = await GroupInvite.find({
      invitedUserId: req.user._id,
      status: 'PENDING',
    })
      .sort({ createdAt: -1 })
      .lean();

    if (invites.length === 0) {
      return res.status(200).json({ invites: [] });
    }

    const groupIds = invites.map((i) => i.groupId);
    const activeGroups = await Group.find({
      _id: { $in: groupIds },
      status: { $ne: 'closed' },
    })
      .select('_id title')
      .lean();
    const activeMap = new Map(activeGroups.map((g) => [g._id.toString(), g.title]));

    const visible = invites
      .filter((i) => activeMap.has(i.groupId.toString()))
      .map((i) => ({
        _id: i._id.toString(),
        groupId: i.groupId.toString(),
        groupTitle: activeMap.get(i.groupId.toString()) || i.groupTitle,
        invitedBy: i.invitedBy.toString(),
        invitedByName: i.invitedByName,
        invitedUserId: i.invitedUserId.toString(),
        status: i.status,
        createdAt: i.createdAt,
        respondedAt: i.respondedAt || null,
      }));

    return res.status(200).json({ invites: visible });
  } catch (err) {
    return next(err);
  }
});

// GET /api/invites/group/:groupId (pending invites sent for a group — member only)
router.get('/group/:groupId', async (req, res, next) => {
  try {
    const { groupId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ message: 'Invalid group ID' });
    }

    const group = await Group.findById(groupId).select('members.userId').lean();
    if (!group) {
      return res.status(404).json({ message: 'Group not found' });
    }
    const isMember = group.members.some((m) => m.userId.toString() === req.user._id.toString());
    if (!isMember) {
      return res.status(403).json({ message: 'You are not a member of this group' });
    }

    const pending = await GroupInvite.find({
      groupId,
      status: 'PENDING',
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      invites: pending.map((i) => ({
        _id: i._id.toString(),
        groupId: i.groupId.toString(),
        groupTitle: i.groupTitle,
        invitedBy: i.invitedBy.toString(),
        invitedByName: i.invitedByName,
        invitedUserId: i.invitedUserId.toString(),
        status: i.status,
        createdAt: i.createdAt,
        respondedAt: i.respondedAt || null,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/invites ({ groupId, userIds: string[] })
router.post('/', async (req, res, next) => {
  try {
    const groupId = typeof req.body.groupId === 'string' ? req.body.groupId.trim() : '';
    const rawUserIds = Array.isArray(req.body.userIds) ? req.body.userIds : [];

    if (!mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ message: 'Valid group ID is required' });
    }

    const uniqueUserIds = [
      ...new Set(
        rawUserIds
          .map((id) => (id ? String(id).trim() : ''))
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
      ),
    ];

    if (uniqueUserIds.length === 0) {
      return res.status(400).json({ message: 'Select at least one past friend to invite' });
    }

    const group = await Group.findById(groupId);
    if (!group) {
      return res.status(404).json({ message: 'Group not found' });
    }

    const meId = req.user._id.toString();
    const memberIds = new Set(group.members.map((m) => m.userId.toString()));
    if (!memberIds.has(meId)) {
      return res.status(403).json({ message: 'You are not a member of this group' });
    }
    if (group.status === 'closed') {
      return res.status(403).json({ message: 'This trip is closed and cannot send new invites.' });
    }

    // Only allow inviting users who actually share at least one past group with caller
    const pastFriends = await getPastFriendIdSet(req.user._id);
    const invalidRecipient = uniqueUserIds.find((uid) => uid !== meId && !pastFriends.has(uid));
    if (invalidRecipient) {
      return res.status(403).json({
        message: 'You can only send direct invites to friends from your past groups. Use the invite link for new people.',
      });
    }

    const existingPending = await GroupInvite.find({
      groupId: group._id,
      invitedUserId: { $in: uniqueUserIds },
      status: 'PENDING',
    })
      .select('invitedUserId')
      .lean();
    const pendingSet = new Set(existingPending.map((i) => i.invitedUserId.toString()));

    const targetIds = uniqueUserIds.filter(
      (uid) => uid !== meId && !memberIds.has(uid) && !pendingSet.has(uid)
    );

    if (targetIds.length === 0) {
      return res.status(200).json({
        message: 'Selected friends are already members or have a pending invite.',
        invites: [],
        skippedCount: uniqueUserIds.length,
      });
    }

    const docs = targetIds.map((uid) => ({
      groupId: group._id,
      groupTitle: group.title,
      invitedBy: req.user._id,
      invitedByName: req.user.name,
      invitedUserId: uid,
      status: 'PENDING',
    }));

    const created = await GroupInvite.insertMany(docs);

    await notifyGroupInvites({
      invites: created,
      group,
      actorId: req.user._id,
      actorName: req.user.name,
    });

    return res.status(201).json({
      message: `Sent ${created.length} group invite${created.length === 1 ? '' : 's'}!`,
      invites: created.map((inv) => inv.toClientJSON()),
      skippedCount: uniqueUserIds.length - targetIds.length,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/invites/:inviteId/accept
router.post('/:inviteId/accept', async (req, res, next) => {
  try {
    const { inviteId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(inviteId)) {
      return res.status(400).json({ message: 'Invalid invite ID' });
    }

    const invite = await GroupInvite.findById(inviteId);
    if (!invite) {
      return res.status(404).json({ message: 'Invite not found' });
    }

    if (invite.invitedUserId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Only the invited friend can accept this invite.' });
    }

    if (invite.status !== 'PENDING') {
      return res.status(409).json({ message: `Invite already ${invite.status.toLowerCase()}.` });
    }

    const group = await Group.findById(invite.groupId);
    if (!group || group.status === 'closed') {
      invite.status = 'DECLINED';
      invite.respondedAt = new Date();
      await invite.save();
      await markInviteNotificationsRead(invite._id, req.user._id);
      return res.status(403).json({
        message: 'This trip is closed or no longer exists.',
      });
    }

    const userIdStr = req.user._id.toString();
    const alreadyMember = group.members.some((m) => m.userId.toString() === userIdStr);
    if (!alreadyMember) {
      group.members.push({
        userId: req.user._id,
        name: req.user.name,
        upiId: req.user.upiId || '',
      });
      await group.save();
    }

    invite.status = 'ACCEPTED';
    invite.respondedAt = new Date();
    await invite.save();

    await markInviteNotificationsRead(invite._id, req.user._id);

    const io = getIO();
    const groupIdStr = group._id.toString();
    if (io) {
      io.to([`user:${userIdStr}`, `group:${groupIdStr}`]).emit('invite:updated', {
        inviteId: invite._id.toString(),
        groupId: groupIdStr,
        status: 'ACCEPTED',
      });
    }

    if (!alreadyMember) {
      notifyGroupUpdate({
        group,
        actorId: req.user._id,
        type: 'MEMBER_JOINED',
        title: `${group.title}: Invite accepted`,
        body: `${req.user.name} accepted the invite and joined the group.`,
      });
    }

    return res.status(200).json({
      message: `Joined "${group.title}"!`,
      invite: invite.toClientJSON(),
      groupId: groupIdStr,
      groupTitle: group.title,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/invites/:inviteId/decline
router.post('/:inviteId/decline', async (req, res, next) => {
  try {
    const { inviteId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(inviteId)) {
      return res.status(400).json({ message: 'Invalid invite ID' });
    }

    const invite = await GroupInvite.findById(inviteId);
    if (!invite) {
      return res.status(404).json({ message: 'Invite not found' });
    }

    if (invite.invitedUserId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Only the invited friend can decline this invite.' });
    }

    if (invite.status !== 'PENDING') {
      return res.status(409).json({ message: `Invite already ${invite.status.toLowerCase()}.` });
    }

    invite.status = 'DECLINED';
    invite.respondedAt = new Date();
    await invite.save();

    await markInviteNotificationsRead(invite._id, req.user._id);

    const io = getIO();
    const userIdStr = req.user._id.toString();
    const groupIdStr = invite.groupId.toString();
    if (io) {
      io.to([`user:${userIdStr}`, `group:${groupIdStr}`]).emit('invite:updated', {
        inviteId: invite._id.toString(),
        groupId: groupIdStr,
        status: 'DECLINED',
      });
    }

    return res.status(200).json({
      message: 'Invite declined.',
      invite: invite.toClientJSON(),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
