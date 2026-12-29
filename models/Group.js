const mongoose = require('mongoose');

const memberSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    upiId: {
      type: String,
      default: '',
      trim: true,
    },
  },
  { _id: false }
);

const groupSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Group title is required'],
    trim: true,
    maxlength: [100, 'Group title cannot exceed 100 characters'],
  },
  inviteCode: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  members: {
    type: [memberSchema],
    default: [],
  },
  status: {
    type: String,
    enum: ['active', 'closed'],
    default: 'active',
  },
  closedAt: {
    type: Date,
    default: null,
  },
  closedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  closedByName: {
    type: String,
    default: '',
    trim: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

groupSchema.index({ 'members.userId': 1, status: 1 });

module.exports = mongoose.model('Group', groupSchema);
