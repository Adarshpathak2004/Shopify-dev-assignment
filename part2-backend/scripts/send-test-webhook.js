#!/usr/bin/env node
/**
 * Signs and POSTs a sample products/update webhook to the local server.
 *   node scripts/send-test-webhook.js [--url http://localhost:3001/api/webhooks/products-update]
 *        [--event-id abc] [--updated-at 2026-11-27T10:00:00Z] [--tamper]
 * Reads SHOPIFY_CLIENT_SECRET / SHOPIFY_SHOP_DOMAIN from env (.env). Never prints the secret.
 */
require('dotenv').config();
const crypto = require('node:crypto');

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const secret = process.env.SHOPIFY_CLIENT_SECRET;
const shop = process.env.SHOPIFY_SHOP_DOMAIN;
if (!secret || !shop) {
  console.error('Set SHOPIFY_CLIENT_SECRET and SHOPIFY_SHOP_DOMAIN in .env');
  process.exit(1);
}
const url = arg('url', `http://localhost:${process.env.PORT || 3001}/api/webhooks/products-update`);
const eventId = arg('event-id', crypto.randomUUID());
const body = JSON.stringify({
  admin_graphql_api_id: 'gid://shopify/Product/1234567890',
  id: 1234567890,
  title: arg('title', 'Sample product (test webhook)'),
  status: 'active',
  vendor: 'Demo Vendor',
  updated_at: arg('updated-at', new Date().toISOString()),
});
const hmac = crypto.createHmac('sha256', secret).update(body).digest('base64');

(async () => {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Topic': 'products/update',
      'X-Shopify-Shop-Domain': shop,
      'X-Shopify-Webhook-Id': crypto.randomUUID(),
      'X-Shopify-Event-Id': eventId,
      'X-Shopify-API-Version': process.env.SHOPIFY_API_VERSION || '2026-04',
      'X-Shopify-Hmac-Sha256': hmac,
    },
    body: process.argv.includes('--tamper') ? body.replace('Sample', 'Tampered') : body,
  });
  console.log(res.status, await res.text());
})();

