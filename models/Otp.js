const mongoose = require('mongoose');

const OTP_PURPOSES = ['REGISTER', 'LOGIN', 'FORGOT_PASSWORD', 'PROFILE_UPDATE'];

const otpSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    lowercase: true,
    trim: true,
  },
  otpHash: {
    type: String,
    required: true,
  },
  purpose: {
    type: String,
    enum: OTP_PURPOSES,
    required: true,
  },
  expiresAt: {
    type: Date,
    required: true,
    index: { expires: 0 },
  },
  attempts: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

otpSchema.index({ email: 1, purpose: 1, createdAt: -1 });

module.exports = mongoose.model('Otp', otpSchema);
module.exports.OTP_PURPOSES = OTP_PURPOSES;
