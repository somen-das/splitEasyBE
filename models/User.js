const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true,
    maxlength: [80, 'Name cannot exceed 80 characters'],
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: true,
    lowercase: true,
    trim: true,
    maxlength: [160, 'Email cannot exceed 160 characters'],
  },
  passwordHash: {
    type: String,
    required: true,
  },
  upiId: {
    type: String,
    default: '',
    trim: true,
    maxlength: [100, 'UPI ID cannot exceed 100 characters'],
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

userSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    _id: this._id.toString(),
    name: this.name,
    email: this.email,
    upiId: this.upiId || '',
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('User', userSchema);
