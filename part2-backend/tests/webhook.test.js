const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { WebhookService, MAX_ATTEMPTS } = require('../src/services/webhookService');
const { computeHmac } = require('../src/utils/hmac');
const { createApp } = require('../src/app');
const { createLogger } = require('../src/utils/logger');
const { TtlCache } = require('../src/utils/cache');

const config = { shop: 's.myshopify.com', clientSecret: 'whsec_test', apiBearerToken: 'x'.repeat(24), corsOrigins: [], rateLimitPerMinute: 100, apiVersion: '2026-04' };
const logger = createLogger('error', () => {});

function setup() {
  const db = openDb(':memory:');
  let t = Date.parse('2026-11-27T10:00:00Z');
  const svc = new WebhookService({ db, config, cache: new TtlCache(30), logger, now: () => new Date(t) });
  const app = createApp({ config, logger, productService: {}, webhookService: svc });
  return { db, svc, app, advance: (ms) => (t += ms) };
}
const mkReq = (payload, { eventId = 'evt-1', secret = config.clientSecret, topic = 'products/update', shop = config.shop } = {}) => {
  const body = JSON.stringify(payload);
  return { body, headers: { 'Content-Type': 'application/json', 'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': shop, 'X-Shopify-Webhook-Id': `wh-${eventId}`, 'X-Shopify-Event-Id': eventId, 'X-Shopify-API-Version': '2026-04', 'X-Shopify-Hmac-Sha256': computeHmac(Buffer.from(body), secret) } };
};
const listen = (app) => new Promise((r) => { const s = app.listen(0, () => r(s)); });
const post = async (server, req) => fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/products-update`, { method: 'POST', headers: req.headers, body: req.body });

test('webhook endpoint: 401 on bad HMAC, 400 on bad payload, 200 on valid, duplicate -> 200 without new record', async () => {
  const { app, db } = setup();
  const server = await listen(app);
  try {
    const p = { id: 1, admin_graphql_api_id: 'gid://shopify/Product/1', title: 'A', updated_at: '2026-11-27T09:00:00Z' };
    assert.equal((await post(server, mkReq(p, { secret: 'wrong' }))).status, 401);
    const tampered = mkReq(p); tampered.body = tampered.body.replace('"A"', '"B"');
    assert.equal((await post(server, tampered)).status, 401);
    assert.equal((await post(server, mkReq({ id: 1 }))).status, 400);
    assert.equal((await post(server, mkReq(p, { topic: 'orders/create' }))).status, 400);
    assert.equal((await post(server, mkReq(p, { shop: 'evil.myshopify.com' }))).status, 403);
    const ok = await post(server, mkReq(p)); assert.equal(ok.status, 200);
    assert.equal((await ok.json()).duplicate, false);
    const dup = await post(server, mkReq(p)); assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM webhook_events').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM jobs').get().c, 1);
  } finally { server.close(); }
});

test('idempotent processing: stale / out-of-order event does not overwrite newer state', () => {
  const { svc, db } = setup();
  const newer = mkReq({ id: 7, admin_graphql_api_id: 'gid://shopify/Product/7', title: 'New', updated_at: '2026-11-27T09:30:00Z' }, { eventId: 'e-new' });
  const older = mkReq({ id: 7, admin_graphql_api_id: 'gid://shopify/Product/7', title: 'Old', updated_at: '2026-11-27T09:00:00Z' }, { eventId: 'e-old' });
  const h = (r) => Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
  svc.ingest(Buffer.from(newer.body), h(newer));
  svc.ingest(Buffer.from(older.body), h(older));
  svc.runDueJobs();
  assert.equal(db.prepare('SELECT title FROM product_state').get().title, 'New');
  assert.equal(db.prepare("SELECT status FROM webhook_events WHERE event_id='e-old'").get().status, 'stale');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM product_state').get().c, 1);
});

test('fallback to X-Shopify-Webhook-Id when event id header is absent', () => {
  const { svc, db } = setup();
  const r = mkReq({ id: 3, title: 'x', updated_at: '2026-11-27T09:00:00Z' }, { eventId: 'abc' });
  const headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
  delete headers['x-shopify-event-id'];
  svc.ingest(Buffer.from(r.body), headers);
  assert.ok(db.prepare("SELECT 1 FROM webhook_events WHERE event_id='wh-abc'").get());
});

test('failed job retries with backoff then dead-letters, and can be requeued', () => {
  const { svc, db, advance } = setup();
  const r = mkReq({ id: 9, title: 'x', updated_at: '2026-11-27T09:00:00Z' }, { eventId: 'boom' });
  svc.ingest(Buffer.from(r.body), Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v])));
  svc.processEvent = () => { throw new Error('db down'); };
  for (let i = 0; i < MAX_ATTEMPTS; i++) { svc.runDueJobs(); advance(10 * 60 * 1000); }
  assert.equal(db.prepare("SELECT status FROM jobs WHERE event_id='boom'").get().status, 'dead');
  const dl = db.prepare('SELECT * FROM dead_letter').get();
  assert.ok(dl);
  assert.equal(svc.requeueDeadLetter(dl.id), true);
  assert.equal(db.prepare("SELECT status FROM jobs WHERE event_id='boom'").get().status, 'pending');
  assert.equal(svc.requeueDeadLetter(dl.id), false);
});

test('API: product routes require bearer; error shape is consistent', async () => {
  const { app } = setup();
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const unauth = await fetch(`${base}/api/products`);
    assert.equal(unauth.status, 401);
    const body = await unauth.json();
    assert.ok(body.error.code && body.error.message && 'details' in body.error);
    const bad = await fetch(`${base}/api/products?first=500`, { headers: { Authorization: `Bearer ${config.apiBearerToken}` } });
    assert.equal(bad.status, 400);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  } finally { server.close(); }
});

