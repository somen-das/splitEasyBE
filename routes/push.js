const express = require('express');
const PushSubscription = require('../models/PushSubscription');
const authMiddleware = require('../middleware/auth');
const { getPublicVapidKey, isPushConfigured } = require('../utils/push');

const router = express.Router();

router.use(authMiddleware);

// GET /api/push/public-key
router.get('/public-key', (_req, res) => {
  const enabled = isPushConfigured();
  return res.status(200).json({
    enabled,
    publicKey: enabled ? getPublicVapidKey() : '',
  });
});

// POST /api/push/subscribe
router.post('/subscribe', async (req, res, next) => {
  try {
    const endpoint = typeof req.body.endpoint === 'string' ? req.body.endpoint.trim() : '';
    const p256dh = typeof req.body.keys?.p256dh === 'string' ? req.body.keys.p256dh.trim() : '';
    const auth = typeof req.body.keys?.auth === 'string' ? req.body.keys.auth.trim() : '';

    if (!endpoint || !p256dh || !auth) {
      return res.status(400).json({ message: 'Invalid push subscription payload' });
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(endpoint);
    } catch {
      return res.status(400).json({ message: 'Invalid push subscription endpoint URL' });
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return res.status(400).json({ message: 'Unsupported push endpoint protocol' });
    }

    const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);

    await PushSubscription.findOneAndUpdate(
      { endpoint },
      {
        $set: {
          userId: req.user._id,
          endpoint,
          keys: { p256dh, auth },
          userAgent,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return res.status(201).json({ message: 'Push notifications enabled' });
  } catch (err) {
    return next(err);
  }
});

// POST /api/push/unsubscribe
router.post('/unsubscribe', async (req, res, next) => {
  try {
    const endpoint = typeof req.body.endpoint === 'string' ? req.body.endpoint.trim() : '';
    if (!endpoint) {
      return res.status(400).json({ message: 'Endpoint is required to unsubscribe' });
    }

    await PushSubscription.deleteOne({
      endpoint,
      userId: req.user._id,
    });

    return res.status(200).json({ message: 'Push notifications disabled' });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
