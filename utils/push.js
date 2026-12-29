const webpush = require('web-push');
const PushSubscription = require('../models/PushSubscription');

let configured = false;
let warnedMissing = false;

function ensureConfigured() {
  if (configured) return true;

  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:support@spliteasy.app').trim();

  if (!publicKey || !privateKey || publicKey.includes('your-') || privateKey.includes('your-')) {
    if (!warnedMissing) {
      console.warn('Web Push disabled: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not configured.');
      warnedMissing = true;
    }
    return false;
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
  return true;
}

function getPublicVapidKey() {
  if (!ensureConfigured()) return '';
  return (process.env.VAPID_PUBLIC_KEY || '').trim();
}

function isPushConfigured() {
  return ensureConfigured();
}

async function sendPushToUsers(userIds, payload) {
  if (!ensureConfigured() || !Array.isArray(userIds) || userIds.length === 0) {
    return;
  }

  const subscriptions = await PushSubscription.find({
    userId: { $in: userIds },
  }).lean();

  if (subscriptions.length === 0) return;

  const serializedPayload = JSON.stringify(payload);
  const expiredIds = [];

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.keys.p256dh,
              auth: sub.keys.auth,
            },
          },
          serializedPayload
        );
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          expiredIds.push(sub._id);
        } else {
          console.error('Push send error:', err?.statusCode || err?.message);
        }
      }
    })
  );

  if (expiredIds.length > 0) {
    await PushSubscription.deleteMany({ _id: { $in: expiredIds } }).catch(() => {});
  }
}

module.exports = {
  isPushConfigured,
  getPublicVapidKey,
  sendPushToUsers,
};
