const mongoose = require('mongoose');

const pollOptionSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
      trim: true,
    },
    label: {
      type: String,
      required: true,
      trim: true,
    },
    votes: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { _id: false }
);

const pollVoteSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    optionId: {
      type: String,
      required: true,
      trim: true,
    },
    votedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const dailyPollSchema = new mongoose.Schema({
  dateKey: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true,
  },
  question: {
    type: String,
    required: true,
    trim: true,
  },
  options: {
    type: [pollOptionSchema],
    default: [],
  },
  votes: {
    type: [pollVoteSchema],
    default: [],
  },
  tipTitle: {
    type: String,
    required: true,
    trim: true,
  },
  tipBody: {
    type: String,
    required: true,
    trim: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

module.exports = mongoose.model('DailyPoll', dailyPollSchema);
