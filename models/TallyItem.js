const mongoose = require('mongoose');

const tallyLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    userName: {
      type: String,
      required: true,
      trim: true,
    },
    delta: {
      type: Number,
      enum: [1, -1],
      required: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const tallyItemSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    required: true,
    index: true,
  },
  title: {
    type: String,
    required: [true, 'Tally item title is required'],
    trim: true,
    maxlength: [80, 'Tally title cannot exceed 80 characters'],
  },
  unitPrice: {
    type: Number,
    default: 0,
    min: 0,
    max: 1000000,
  },
  count: {
    type: Number,
    default: 0,
    min: 0,
  },
  logs: {
    type: [tallyLogSchema],
    default: [],
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

tallyItemSchema.index({ groupId: 1, updatedAt: -1 });

module.exports = mongoose.model('TallyItem', tallyItemSchema);
