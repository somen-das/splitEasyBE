const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    default: null,
  },
  groupTitle: {
    type: String,
    default: '',
    trim: true,
  },
  type: {
    type: String,
    enum: [
      'EXPENSE_ADDED',
      'EXPENSE_DELETED',
      'PAYMENT_CONFIRMED',
      'PAYMENT_UNDONE',
      'MEMBER_JOINED',
      'TRIP_CLOSED',
      'GROUP_INVITE',
      'SAVINGS_REMINDER',
      'SETTLEMENT_NUDGE',
      'DAILY_PULSE_REMINDER',
    ],
    required: true,
  },
  inviteId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'GroupInvite',
    default: null,
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 140,
  },
  body: {
    type: String,
    required: true,
    trim: true,
    maxlength: 300,
  },
  url: {
    type: String,
    required: true,
    trim: true,
  },
  actorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  isRead: {
    type: Boolean,
    default: false,
  },
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 60 * 24 * 60 * 60, // auto-prune after 60 days
  },
});

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, isRead: 1 });

notificationSchema.methods.toClientJSON = function toClientJSON() {
  return {
    _id: this._id.toString(),
    groupId: this.groupId ? this.groupId.toString() : '',
    groupTitle: this.groupTitle || '',
    type: this.type,
    title: this.title,
    body: this.body,
    url: this.url,
    inviteId: this.inviteId ? this.inviteId.toString() : null,
    isRead: Boolean(this.isRead),
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('Notification', notificationSchema);
