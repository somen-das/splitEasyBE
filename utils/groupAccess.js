const mongoose = require('mongoose');
const Group = require('../models/Group');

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

module.exports = { ensureGroupMember, assertGroupActive };
