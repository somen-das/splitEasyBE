const mongoose = require('mongoose');

const completedDaySchema = new mongoose.Schema(
  {
    day: {
      type: Number,
      required: true,
      min: 1,
      max: 365,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    savedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const savingsChallengeSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true,
  },
  goalName: {
    type: String,
    default: 'My 365-Day Savings Goal',
    trim: true,
    maxlength: [80, 'Goal name cannot exceed 80 characters'],
  },
  startDate: {
    type: String,
    default: () => new Date().toISOString().slice(0, 10),
    trim: true,
  },
  startAmount: {
    type: Number,
    default: 1,
    min: 0,
    max: 1000000,
  },
  dailyStep: {
    type: Number,
    default: 1,
    min: 0,
    max: 100000,
  },
  reverseOrder: {
    type: Boolean,
    default: false,
  },
  completedDays: {
    type: [completedDaySchema],
    default: [],
  },
  lastReminderSentAt: {
    type: Date,
    default: null,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

module.exports = mongoose.model('SavingsChallenge', savingsChallengeSchema);
