const Notification = require('../models/Notification');
const { getIO } = require('./realtime');
const { sendPushToUsers } = require('./push');

/**
 * Broadcasts live group refresh events via Socket.io, persists in-app
 * notifications for all other members, and triggers non-blocking Web Push alerts.
 */
async function notifyGroupUpdate({ group, actorId, type, title, body }) {
  try {
    const groupId = group._id.toString();
    const actorIdStr = actorId ? actorId.toString() : '';
    const memberIds = [...new Set((group.members || []).map((m) => m.userId.toString()))];
    const recipientIds = memberIds.filter((id) => id !== actorIdStr);
    const url = `/group/${groupId}`;

    const io = getIO();

    // 1. Live refresh event for ALL group members currently open (including actor's other tabs)
    if (io) {
      const rooms = [`group:${groupId}`, ...memberIds.map((id) => `user:${id}`)];
      io.to(rooms).emit('group:updated', {
        groupId,
        groupTitle: group.title,
        type,
        actorId: actorIdStr,
        timestamp: new Date().toISOString(),
      });
    }

    if (recipientIds.length === 0) return;

    // 2. Persist in-app notification docs for every recipient member
    const docs = recipientIds.map((userId) => ({
      userId,
      groupId: group._id,
      groupTitle: group.title,
      type,
      title,
      body,
      url,
      actorId: actorId || null,
      isRead: false,
    }));

    const inserted = await Notification.insertMany(docs);

    // 3. Real-time bell alert via Socket.io
    if (io) {
      for (const notif of inserted) {
        io.to(`user:${notif.userId.toString()}`).emit(
          'notification:new',
          notif.toClientJSON()
        );
      }
    }

    // 4. Web Push notification for closed/backgrounded devices
    sendPushToUsers(recipientIds, {
      title,
      body,
      url,
      groupId,
      tag: `${groupId}-${type}`,
    }).catch((err) => {
      console.error('Background push dispatch failed:', err?.message);
    });
  } catch (err) {
    // Notifications must never fail the primary database write.
    console.error('notifyGroupUpdate error:', err?.message);
  }
}

/**
 * Dispatches targeted in-app + Socket.io + Web Push alerts for pending group
 * invites to users who are not yet members of the group.
 */
async function notifyGroupInvites({ invites, group, actorId, actorName }) {
  try {
    if (!Array.isArray(invites) || invites.length === 0) return;

    const groupId = group._id.toString();
    const title = `Group invite: ${group.title}`;
    const body = `${actorName} invited you to join "${group.title}".`;
    const url = '/dashboard';
    const recipientIds = invites.map((inv) => inv.invitedUserId.toString());

    const docs = invites.map((inv) => ({
      userId: inv.invitedUserId,
      groupId: group._id,
      groupTitle: group.title,
      type: 'GROUP_INVITE',
      inviteId: inv._id,
      title,
      body,
      url,
      actorId: actorId || null,
      isRead: false,
    }));

    const inserted = await Notification.insertMany(docs);
    const io = getIO();

    if (io) {
      for (const notif of inserted) {
        const uid = notif.userId.toString();
        io.to(`user:${uid}`).emit('notification:new', notif.toClientJSON());
        io.to(`user:${uid}`).emit('invite:updated', { groupId });
      }
      io.to(`group:${groupId}`).emit('invite:updated', { groupId });
    }

    sendPushToUsers(recipientIds, {
      title,
      body,
      url,
      groupId,
      tag: `invite-${groupId}`,
    }).catch((err) => {
      console.error('Invite push dispatch failed:', err?.message);
    });
  } catch (err) {
    console.error('notifyGroupInvites error:', err?.message);
  }
}

/**
 * Dispatches a direct in-app notification + Socket.io event + Web Push alert
 * to a single user.
 */
async function dispatchDirectNotification({
  userId,
  groupId = null,
  groupTitle = '',
  type,
  title,
  body,
  url,
  actorId = null,
  tag,
}) {
  try {
    const uid = userId.toString();
    const notif = await Notification.create({
      userId,
      groupId,
      groupTitle,
      type,
      title,
      body,
      url,
      actorId,
      isRead: false,
    });

    const io = getIO();
    if (io) {
      io.to(`user:${uid}`).emit('notification:new', notif.toClientJSON());
    }

    await sendPushToUsers([uid], {
      title,
      body,
      url,
      groupId: groupId ? groupId.toString() : undefined,
      tag,
    });

    return { ok: true, notificationId: notif._id.toString() };
  } catch (err) {
    console.error(`dispatchDirectNotification (${type}) error:`, err?.message);
    return { ok: false, error: err?.message || 'Failed to dispatch notification' };
  }
}

/**
 * Sends a daily 365-day savings reminder to both the in-app notification bell
 * (Socket.io + MongoDB) and device Web Push subscriptions.
 */
async function notifySavingsReminder({ userId, title, body }) {
  return dispatchDirectNotification({
    userId,
    groupId: null,
    groupTitle: '365-Day Savings',
    type: 'SAVINGS_REMINDER',
    title,
    body,
    url: '/calculators/365-day-savings-challenge',
    tag: 'savings-daily-reminder',
  });
}

/**
 * Sends a daily check-in / Safe-to-Spend reminder to bring users back daily.
 */
async function notifyDailyReminder({ userId, title, body }) {
  return dispatchDirectNotification({
    userId,
    groupId: null,
    groupTitle: 'Daily Hub',
    type: 'DAILY_PULSE_REMINDER',
    title,
    body,
    url: '/daily',
    tag: 'daily-hub-reminder',
  });
}

/**
 * Sends a friendly payment reminder nudge from creditor to debtor inside a group.
 */
async function notifySettlementNudge({ group, actorId, recipientId, title, body }) {
  const gid = group._id.toString();
  return dispatchDirectNotification({
    userId: recipientId,
    groupId: group._id,
    groupTitle: group.title,
    type: 'SETTLEMENT_NUDGE',
    title,
    body,
    url: `/group/${gid}`,
    actorId,
    tag: `nudge-${gid}-${actorId.toString()}`,
  });
}

module.exports = {
  notifyGroupUpdate,
  notifyGroupInvites,
  notifySavingsReminder,
  notifyDailyReminder,
  notifySettlementNudge,
};
