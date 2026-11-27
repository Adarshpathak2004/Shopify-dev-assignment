#!/usr/bin/env node
/**
 * Signs and posts sample payloads so the whole flow can be tested WITHOUT Shopify.
 *   node scripts/send-test-webhook.js <sample> [--shop x.myshopify.com] [--url http://localhost:3002] [--event-id id] [--tamper]
 * samples: product-create | product-update | product-delete | collection-update | discount-update | theme-publish | app-uninstalled | deployment
 * Uses SHOPIFY_CLIENT_SECRET / DEPLOYMENT_WEBHOOK_SECRET from .env; never prints them. The target shop must be connected.
 */
require('dotenv').config();
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sample = process.argv[2];
const dir = path.join(__dirname, '..', 'docs', 'sample-payloads');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'events-api-response').map((f) => f.replace('.json', ''));
if (!sample || !files.includes(sample)) { console.error(`usage: send-test-webhook.js <${files.join('|')}>`); process.exit(1); }
const shop = arg('shop', process.env.DEMO_SHOP || 'demo-store.myshopify.com');
const base = arg('url', `http://localhost:${process.env.PORT || 3002}`);
const spec = JSON.parse(fs.readFileSync(path.join(dir, `${sample}.json`), 'utf8'));
const now = new Date();
let payload = JSON.parse(JSON.stringify(spec.payload).replaceAll('__NOW__', now.toISOString()).replaceAll('__SHOP__', shop));
if (arg('title')) payload.title = arg('title');
let body = JSON.stringify(payload);

(async () => {
  let res;
  if (spec.kind === 'deployment') {
    const sig = `sha256=${crypto.createHmac('sha256', process.env.DEPLOYMENT_WEBHOOK_SECRET).update(body).digest('hex')}`;
    res = await fetch(`${base}/api/webhooks/deployments`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig, 'X-GitHub-Delivery': arg('event-id', crypto.randomUUID()) }, body });
  } else {
    const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_CLIENT_SECRET).update(body).digest('base64');
    if (process.argv.includes('--tamper')) body = body.replace(/"id"/, '"id" ');
    res = await fetch(`${base}/api/webhooks/shopify`, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Shopify-Topic': spec.topic, 'X-Shopify-Shop-Domain': shop,
      'X-Shopify-Webhook-Id': crypto.randomUUID(), 'X-Shopify-Event-Id': arg('event-id', crypto.randomUUID()),
      'X-Shopify-Triggered-At': arg('triggered-at', now.toISOString()), 'X-Shopify-API-Version': process.env.SHOPIFY_API_VERSION || '2026-04', 'X-Shopify-Hmac-Sha256': hmac }, body });
  }
  console.log(res.status, await res.text());
})();
