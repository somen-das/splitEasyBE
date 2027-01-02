const mongoose = require('mongoose');

const nudgeLogSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    required: true,
  },
  fromUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  toUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  lastNudgedAt: {
    type: Date,
    default: Date.now,
  },
});

nudgeLogSchema.index({ groupId: 1, fromUserId: 1, toUserId: 1 }, { unique: true });

module.exports = mongoose.model('NudgeLog', nudgeLogSchema);
