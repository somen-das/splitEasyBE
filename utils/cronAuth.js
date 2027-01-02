const crypto = require('crypto');

function verifyCronSecret(req) {
  const configured = (process.env.CRON_SECRET || '').trim();
  if (!configured || configured.startsWith('replace-with-')) {
    return {
      ok: false,
      status: 503,
      message: 'CRON_SECRET is not configured on the server.',
    };
  }

  const headerVal =
    typeof req.headers['x-cron-secret'] === 'string'
      ? req.headers['x-cron-secret'].trim()
      : '';
  const authHeader =
    typeof req.headers.authorization === 'string'
      ? req.headers.authorization.trim()
      : '';
  const bearerVal = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const provided = headerVal || bearerVal;

  if (!provided) {
    return { ok: false, status: 401, message: 'Unauthorized cron request.' };
  }

  const expectedBuf = Buffer.from(configured, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { ok: false, status: 401, message: 'Unauthorized cron request.' };
  }

  return { ok: true };
}

module.exports = { verifyCronSecret };
