const crypto = require('node:crypto');

/** Shopify webhook HMAC: base64(HMAC-SHA256(rawBody, clientSecret)). Constant-time compare. */
function computeHmac(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

function verifyShopifyHmac(rawBody, headerValue, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof headerValue !== 'string' || !secret) return false;
  const expected = Buffer.from(computeHmac(rawBody, secret));
  const received = Buffer.from(headerValue);
  if (expected.length !== received.length) return false; // timingSafeEqual requires equal length
  return crypto.timingSafeEqual(expected, received);
}

module.exports = { computeHmac, verifyShopifyHmac };

