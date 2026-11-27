const { openDb } = require('../src/db');
const { buildContainer } = require('../src/container');
const { createLogger, hmacBase64, hmacHex, hashPassword } = require('../src/utils/security');
const { createApp } = require('../src/app');

const config = {
  port: 0, baseUrl: 'http://localhost:3002', apiVersion: '2026-04', clientId: 'cid', clientSecret: 'whsec_test_secret',
  encryptionKey: Buffer.alloc(32, 7), jwtSecret: 'j'.repeat(40), deploymentSecret: 'deploy_secret_value_123', internalAuditToken: 'internal_token_value_123',
  attributionWindowSeconds: 180, retentionMonths: 13, rawPayloadRetentionDays: 30, slackWebhookUrl: '', scopes: 'read_products',
  deployWindow: { enabled: true, days: '1-5', start: '10:00', end: '18:00' },
};

function setup({ graphqlFor, fetchImpl } = {}) {
  const db = openDb(':memory:');
  const logger = createLogger('error', () => {});
  const c = buildContainer({ config, db, logger, graphqlFor: graphqlFor || (async () => { throw new Error('no network in tests'); }), fetchImpl: fetchImpl || (async () => ({ ok: true })) });
  return c;
}

const addStore = (c, domain) => {
  const s = c.stores.upsertStore({ shop_domain: domain, store_name: domain.split('.')[0], secret: 'tok_not_real_000000', token_type: 'manual' });
  return s;
};
const addUser = (c, email, role, storeIds) => {
  const id = c.db.prepare('INSERT INTO dashboard_users (email,password_hash,role,created_at) VALUES (?,?,?,?)').run(email, hashPassword('pw-' + email), role, new Date().toISOString()).lastInsertRowid;
  for (const s of storeIds) c.db.prepare('INSERT INTO user_store_access (user_id,store_id) VALUES (?,?)').run(id, s);
  return Number(id);
};

let seq = 0;
function shopifyReq(shop, topic, payload, { eventId, triggeredAt, secret = config.clientSecret } = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  seq++;
  return { raw: body, headers: {
    'x-shopify-topic': topic, 'x-shopify-shop-domain': shop, 'x-shopify-webhook-id': `wh-${seq}`, 'x-shopify-event-id': eventId || `ev-${seq}`,
    'x-shopify-triggered-at': triggeredAt || new Date().toISOString(), 'x-shopify-hmac-sha256': hmacBase64(body, secret) } };
}
const signDeployment = (payload, secret = config.deploymentSecret) => { const raw = Buffer.from(JSON.stringify(payload)); return { raw, headers: { 'x-hub-signature-256': `sha256=${hmacHex(raw, secret)}`, 'x-github-delivery': `gh-${++seq}` } }; };

async function send(c, shop, topic, payload, opts) {
  const r = shopifyReq(shop, topic, payload, opts);
  const out = c.ingest.shopify(r.raw, r.headers);
  await c.queue.runDue();
  return out;
}

const product = (over = {}) => ({ id: 1, admin_graphql_api_id: 'gid://shopify/Product/1', title: 'Shirt', vendor: 'Acme', product_type: 'Apparel', handle: 'shirt', status: 'active', tags: 'a, b',
  published_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-27T09:00:00Z', body_html: '<p>x</p>', variants: [{ id: 11, price: '10.00', compare_at_price: null }], ...over });

const listen = (app) => new Promise((r) => { const s = app.listen(0, () => r(s)); });

module.exports = { setup, addStore, addUser, shopifyReq, signDeployment, send, product, config, createApp, listen };

