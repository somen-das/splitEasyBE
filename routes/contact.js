const express = require('express');
const ContactMessage = require('../models/ContactMessage');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_TOPICS = new Set(['general', 'support', 'privacy', 'feedback', 'bug']);

// POST /api/contact (public)
router.post('/', async (req, res, next) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const rawTopic = typeof req.body.topic === 'string' ? req.body.topic.trim().toLowerCase() : 'general';
    const message = typeof req.body.message === 'string' ? req.body.message.trim() : '';

    if (!name) {
      return res.status(400).json({ message: 'Please enter your name.' });
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }
    if (message.length < 10) {
      return res.status(400).json({ message: 'Message must be at least 10 characters long.' });
    }
    if (message.length > 2000) {
      return res.status(400).json({ message: 'Message cannot exceed 2000 characters.' });
    }

    const topic = ALLOWED_TOPICS.has(rawTopic) ? rawTopic : 'general';

    const saved = await ContactMessage.create({ name, email, topic, message });
    return res.status(201).json({
      message: 'Thanks for reaching out! We have received your message.',
      id: saved._id.toString(),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
