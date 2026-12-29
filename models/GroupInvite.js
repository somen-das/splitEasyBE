const mongoose = require('mongoose');

const groupInviteSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    required: true,
    index: true,
  },
  groupTitle: {
    type: String,
    required: true,
    trim: true,
  },
  invitedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  invitedByName: {
    type: String,
    required: true,
    trim: true,
  },
  invitedUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  status: {
    type: String,
    enum: ['PENDING', 'ACCEPTED', 'DECLINED'],
    default: 'PENDING',
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  respondedAt: {
    type: Date,
    default: null,
  },
});

// Prevent duplicate PENDING invites for the same user & group, while still
// allowing re-invites if an earlier invite was declined.
groupInviteSchema.index(
  { groupId: 1, invitedUserId: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING' } }
);

groupInviteSchema.methods.toClientJSON = function toClientJSON() {
  return {
    _id: this._id.toString(),
    groupId: this.groupId.toString(),
    groupTitle: this.groupTitle,
    invitedBy: this.invitedBy.toString(),
    invitedByName: this.invitedByName,
    invitedUserId: this.invitedUserId.toString(),
    status: this.status,
    createdAt: this.createdAt,
    respondedAt: this.respondedAt || null,
  };
};

module.exports = mongoose.model('GroupInvite', groupInviteSchema);
