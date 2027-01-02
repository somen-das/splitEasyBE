const mongoose = require('mongoose');

const personalExpenseSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: [80, 'Expense title cannot exceed 80 characters'],
    },
    category: {
      type: String,
      enum: ['tea', 'food', 'travel', 'groceries', 'shopping', 'other'],
      default: 'other',
    },
    amount: {
      type: Number,
      required: true,
      min: [0.01, 'Amount must be greater than zero'],
    },
    dateKey: {
      type: String,
      required: true,
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const checkInEntrySchema = new mongoose.Schema(
  {
    dateKey: {
      type: String,
      required: true,
      trim: true,
    },
    mode: {
      type: String,
      enum: ['logged_all', 'no_spend', 'freeze'],
      required: true,
    },
    checkedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const jarDepositSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['skip', 'roundup', 'mystery', 'custom'],
      default: 'custom',
    },
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    amount: {
      type: Number,
      required: true,
      min: [1, 'Deposit amount must be at least ₹1'],
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const goalJarSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: [60, 'Goal title cannot exceed 60 characters'],
    },
    targetAmount: {
      type: Number,
      required: true,
      min: [10, 'Target amount must be at least ₹10'],
      max: 10000000,
    },
    savedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    skipPresetTitle: {
      type: String,
      default: 'Skip Coffee / Snack',
      trim: true,
      maxlength: 60,
    },
    skipPresetAmount: {
      type: Number,
      default: 50,
      min: 1,
      max: 100000,
    },
    deposits: {
      type: [jarDepositSchema],
      default: [],
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const dailyPulseSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true,
  },
  monthlyBudget: {
    type: Number,
    default: 0,
    min: 0,
    max: 10000000,
  },
  personalExpenses: {
    type: [personalExpenseSchema],
    default: [],
  },
  currentStreak: {
    type: Number,
    default: 0,
    min: 0,
  },
  longestStreak: {
    type: Number,
    default: 0,
    min: 0,
  },
  lastCheckInDate: {
    type: String,
    default: '',
    trim: true,
  },
  freezeMonth: {
    type: String,
    default: '',
    trim: true,
  },
  freezesRemaining: {
    type: Number,
    default: 2,
    min: 0,
  },
  checkInHistory: {
    type: [checkInEntrySchema],
    default: [],
  },
  goalJars: {
    type: [goalJarSchema],
    default: [],
  },
  claimedMysteryDates: {
    type: [String],
    default: [],
  },
  lastDailyReminderAt: {
    type: Date,
    default: null,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

dailyPulseSchema.index({ currentStreak: -1 });

module.exports = mongoose.model('DailyPulse', dailyPulseSchema);
