const test = require('node:test');
const assert = require('node:assert');
const { PassThrough } = require('node:stream');
const { setup, addStore, addUser, shopifyReq, signDeployment, send, product } = require('./helpers');

test('webhook ingest: rejects bad HMAC, dedupes by event id, handles app/uninstalled and shop/redact', async () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');

  const bad = shopifyReq('alpha.myshopify.com', 'products/update', product(), { secret: 'wrong' });
  assert.throws(() => c.ingest.shopify(bad.raw, bad.headers), (e) => e.status === 401);

  const ok = shopifyReq('alpha.myshopify.com', 'products/update', product(), { eventId: 'evt-dup-1' });
  assert.equal(c.ingest.shopify(ok.raw, ok.headers).status, 'queued');
  assert.equal(c.ingest.shopify(ok.raw, ok.headers).status, 'duplicate');
  await c.queue.runDue();
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM activities').get().n, 1);

  // Compliance webhook (no customer data stored)
  const comp = shopifyReq('alpha.myshopify.com', 'customers/redact', { customer: { email: 'c@example.com' } }, { eventId: 'evt-comp-1' });
  assert.equal(c.ingest.shopify(comp.raw, comp.headers).status, 'compliance_acknowledged');
  const compRow = c.db.prepare("SELECT raw_payload_redacted FROM webhook_deliveries WHERE delivery_id='evt-comp-1'").get();
  assert.equal(compRow.raw_payload_redacted, null);

  // app/uninstalled wipes encrypted token immediately
  await send(c, 'alpha.myshopify.com', 'app/uninstalled', { id: 1 }, { eventId: 'evt-uninst' });
  const afterUninst = c.stores.get(s.id);
  assert.equal(afterUninst.access_token_encrypted, null);
  assert.equal(afterUninst.installation_status, 'uninstalled');

  // shop/redact purges store activities and snapshots
  const redactReq = shopifyReq('alpha.myshopify.com', 'shop/redact', { shop_id: 1 }, { eventId: 'evt-redact' });
  assert.equal(c.ingest.shopify(redactReq.raw, redactReq.headers).status, 'compliance_acknowledged');
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM activities WHERE store_id=?').get(s.id).n, 0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM resource_snapshots WHERE store_id=?').get(s.id).n, 0);
});

test('snapshot diffing: first event has no previous values, update diffs fields, delete shows last snapshot', async () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');

  await send(c, 'alpha.myshopify.com', 'products/update', product({ title: 'Tee v1', updated_at: '2026-11-27T09:00:00Z' }), { eventId: 'e1', triggeredAt: '2026-11-27T09:00:00Z' });
  await send(c, 'alpha.myshopify.com', 'products/update', product({ title: 'Tee v2', variants: [{ id: 11, price: '15.00', compare_at_price: null }], updated_at: '2026-11-27T09:05:00Z' }), { eventId: 'e2', triggeredAt: '2026-11-27T09:05:00Z' });
  await send(c, 'alpha.myshopify.com', 'products/delete', { id: 1 }, { eventId: 'e3', triggeredAt: '2026-11-27T09:10:00Z' });

  const list = c.activities.list([s.id], { limit: 10 }).data;
  const [del, upd, first] = list; // newest first

  assert.match(first.before_after_note, /Previous values unavailable/i);
  assert.equal(first.previous_values, null);
  assert.equal(first.actor_type, 'unknown');

  assert.deepEqual(upd.changed_fields, ['title', 'variant_prices']);
  assert.equal(upd.previous_values.title, 'Tee v1');
  assert.equal(upd.updated_values.title, 'Tee v2');

  assert.equal(del.action, 'delete');
  assert.equal(del.previous_values.title, 'Tee v2');
  assert.equal(del.updated_values, null);
});

test('out-of-order event is flagged and does not regress snapshot', async () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');

  await send(c, 'alpha.myshopify.com', 'products/update', product({ title: 'Newest', updated_at: '2026-11-27T10:00:00Z' }), { eventId: 'e-new' });
  await send(c, 'alpha.myshopify.com', 'products/update', product({ title: 'Stale', updated_at: '2026-11-27T09:00:00Z' }), { eventId: 'e-old' });

  const rows = c.db.prepare('SELECT source_event_id, is_out_of_order, before_after_note FROM activities WHERE store_id=?').all(s.id);
  const oldRow = rows.find((r) => r.source_event_id === 'e-old');
  assert.equal(oldRow.is_out_of_order, 1);
  assert.match(oldRow.before_after_note, /Out-of-order/i);

  const snap = JSON.parse(c.db.prepare("SELECT snapshot FROM resource_snapshots WHERE store_id=? AND resource_id='1'").get(s.id).snapshot);
  assert.equal(snap.title, 'Newest');
});

test('Events API poller enriches webhook attribution without inventing staff names and materialises page events', async () => {
  const graphqlFor = async () => async () => ({
    events: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        { id: 'gid://shopify/BasicEvent/100', createdAt: '2026-11-27T09:00:10Z', action: 'update', message: 'Updated product', subjectId: 'gid://shopify/Product/1', subjectType: 'PRODUCT', appTitle: null, attributeToApp: false, attributeToUser: true },
        { id: 'gid://shopify/BasicEvent/101', createdAt: '2026-11-27T09:02:00Z', action: 'update', message: 'App updated product', subjectId: 'gid://shopify/Product/2', subjectType: 'PRODUCT', appTitle: 'ERP Sync', attributeToApp: true, attributeToUser: false },
        { id: 'gid://shopify/BasicEvent/102', createdAt: '2026-11-27T09:05:00Z', action: 'create', message: 'Created page About Us', subjectId: 'gid://shopify/Page/55', subjectType: 'PAGE', appTitle: null, attributeToApp: false, attributeToUser: true },
      ],
    },
  });
  const c = setup({ graphqlFor });
  const s = addStore(c, 'alpha.myshopify.com');

  await send(c, 'alpha.myshopify.com', 'products/update', product({ id: 1, admin_graphql_api_id: 'gid://shopify/Product/1', updated_at: '2026-11-27T09:00:00Z' }), { eventId: 'p1', triggeredAt: '2026-11-27T09:00:00Z' });
  await send(c, 'alpha.myshopify.com', 'products/update', product({ id: 2, admin_graphql_api_id: 'gid://shopify/Product/2', updated_at: '2026-11-27T09:02:00Z' }), { eventId: 'p2', triggeredAt: '2026-11-27T09:02:00Z' });

  const res = await c.poller.pollStore(s);
  assert.equal(res.attributed, 2);
  assert.equal(res.created, 1);

  const acts = c.activities.list([s.id], { limit: 10 }).data;
  const p1 = acts.find((a) => a.resource_id === '1');
  const p2 = acts.find((a) => a.resource_id === '2');
  const pg = acts.find((a) => a.resource_type === 'page');

  assert.equal(p1.actor_type, 'staff_or_collaborator (unnamed)');
  assert.equal(p1.actor_name, null);
  assert.equal(p2.actor_type, 'app');
  assert.equal(p2.actor_app, 'ERP Sync');
  assert.equal(pg.category, 'pages');
  assert.equal(pg.source, 'shopify_events_api');
});

test('deployment webhook verifies signature, marks simulated, and flags outside IST deploy window', async () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');

  const payload = {
    repo: 'acme/theme', branch: 'main', commit_sha: 'a1b2c3d4', author: 'Dev One',
    message: 'Update header', target_store: 'alpha.myshopify.com', theme_id: '777',
    deployed_at: '2026-11-27T14:00:00Z', // 19:30 IST (outside 10:00-18:00)
    simulated: true,
  };
  const bad = signDeployment(payload, 'wrong-secret');
  assert.throws(() => c.ingest.deployment(bad.raw, bad.headers), (e) => e.status === 401);

  const ok = signDeployment(payload);
  assert.equal(c.ingest.deployment(ok.raw, ok.headers).status, 'queued');
  await c.queue.runDue();

  const [act] = c.activities.list([s.id], { limit: 5 }).data;
  assert.equal(act.source, 'deployment_pipeline');
  assert.equal(act.is_simulated, true);
  assert.ok(act.flags.includes('outside_approved_window'));
  assert.equal(act.actor_name, 'Dev One');
});

test('internal audit endpoint records api_integration activity', () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');
  const out = c.ingest.internalAudit({
    shop_domain: 'alpha.myshopify.com', resource_type: 'product', resource_id: '42', resource_name: 'Mug',
    category: 'products', action: 'update', description: 'Updated price via Part 2 API', app_name: 'part2-product-api',
    changed_fields: ['price'], previous_values: { price: '10.00' }, updated_values: { price: '12.00' },
  }, c.processor);
  assert.equal(out.created, true);
  const act = c.activities.get([s.id], out.id);
  assert.equal(act.actor_type, 'api_integration');
  assert.equal(act.actor_app, 'part2-product-api');
});

test('queue retries with backoff, dead-letters after max_attempts, and supports requeueDead', async () => {
  let t = Date.parse('2026-11-27T10:00:00Z');
  const c = setup();
  c.queue.now = () => new Date(t);
  c.queue.register('always_fail', async () => { throw new Error('boom'); });
  const id = c.queue.enqueue('always_fail', { x: 1 }, { maxAttempts: 3 });

  for (let i = 0; i < 3; i++) {
    await c.queue.runDue();
    t += 60 * 60 * 1000;
  }
  const dead = c.queue.listDead();
  assert.equal(dead.length, 1);
  assert.equal(dead[0].id, id);

  assert.equal(c.queue.requeueDead(id), true);
  assert.equal(c.queue.listDead().length, 0);
  assert.equal(c.queue.requeueDead(id), false);
});

test('tenant isolation: User A cannot read, summarize, or export Store B activities', async () => {
  const c = setup();
  const storeA = addStore(c, 'store-a.myshopify.com');
  const storeB = addStore(c, 'store-b.myshopify.com');
  addUser(c, 'user-a@example.com', 'viewer', [storeA.id]);
  addUser(c, 'user-b@example.com', 'admin', [storeB.id]);

  await send(c, 'store-a.myshopify.com', 'products/update', product({ id: 10, title: 'A-Product' }), { eventId: 'a-1' });
  await send(c, 'store-b.myshopify.com', 'products/update', product({ id: 20, title: 'B-Secret-Product' }), { eventId: 'b-1' });

  const allowedA = [storeA.id];
  const listA = c.activities.list(allowedA, { limit: 50 }).data;
  assert.equal(listA.length, 1);
  assert.equal(listA[0].store_id, storeA.id);

  // Explicit filter for Store B -> 403
  assert.throws(() => c.activities.list(allowedA, { store_id: storeB.id }), (e) => e.status === 403);
  assert.throws(() => c.activities.summary(allowedA, { store_id: storeB.id }), (e) => e.status === 403);

  // Direct detail fetch of Store B's activity -> null (404 at route)
  const bActId = c.db.prepare('SELECT id FROM activities WHERE store_id=?').get(storeB.id).id;
  assert.equal(c.activities.get(allowedA, bActId), null);

  // CSV export for User A never includes Store B
  const stream = new PassThrough();
  let csv = '';
  stream.on('data', (chunk) => { csv += chunk.toString('utf8'); });
  await c.activities.exportCsv(allowedA, {}, stream);
  assert.ok(csv.includes('A-Product'));
  assert.ok(!csv.includes('B-Secret-Product'));
});

test('cursor pagination, IST date filtering, and disconnect keeps audit history while wiping token', async () => {
  const c = setup();
  const s = addStore(c, 'alpha.myshopify.com');

  await send(c, 'alpha.myshopify.com', 'products/update', product({ id: 1, title: 'P1', updated_at: '2026-11-27T04:00:00Z' }), { eventId: 'c1', triggeredAt: '2026-11-27T04:00:00Z' });
  await send(c, 'alpha.myshopify.com', 'products/update', product({ id: 2, title: 'P2', updated_at: '2026-11-27T05:00:00Z' }), { eventId: 'c2', triggeredAt: '2026-11-27T05:00:00Z' });
  await send(c, 'alpha.myshopify.com', 'products/update', product({ id: 3, title: 'P3', updated_at: '2026-11-27T06:00:00Z' }), { eventId: 'c3', triggeredAt: '2026-11-27T06:00:00Z' });

  const page1 = c.activities.list([s.id], { limit: 2 });
  assert.equal(page1.data.length, 2);
  assert.ok(page1.next_cursor);
  const page2 = c.activities.list([s.id], { limit: 2, cursor: page1.next_cursor });
  assert.equal(page2.data.length, 1);
  assert.equal(page2.next_cursor, null);

  // IST filter: 10:00 IST == 04:30 UTC -> returns P2 and P3 only
  const filtered = c.activities.list([s.id], { from: '2026-11-27T10:00' });
  assert.equal(filtered.data.length, 2);

  // Disconnect wipes token but keeps audit history
  const disc = await c.stores.disconnect(s.id);
  assert.equal(disc.installation_status, 'disconnected');
  assert.equal(c.stores.get(s.id).access_token_encrypted, null);
  assert.equal(c.activities.list([s.id], { limit: 10 }).data.length, 3);
});
