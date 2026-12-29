const mongoose = require('mongoose');

const settlementPaymentSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    required: true,
    index: true,
  },
  fromId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  fromName: {
    type: String,
    required: true,
    trim: true,
  },
  toId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  toName: {
    type: String,
    required: true,
    trim: true,
  },
  toUpi: {
    type: String,
    default: '',
    trim: true,
  },
  amount: {
    type: Number,
    required: true,
    min: [0.01, 'Settlement amount must be greater than zero'],
  },
  recordedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  recordedByName: {
    type: String,
    default: '',
    trim: true,
  },
  paidAt: {
    type: Date,
    default: Date.now,
  },
});

settlementPaymentSchema.index({ groupId: 1, paidAt: -1 });

module.exports = mongoose.model('SettlementPayment', settlementPaymentSchema);
