const test = require('node:test');
const assert = require('node:assert');
const { verifyShopifyHmac, computeHmac } = require('../src/utils/hmac');
const { redact, createLogger } = require('../src/utils/logger');
const { backoffDelay, parseRetryAfter, throttleWait } = require('../src/utils/retry');
const { buildSetQuantitiesVariables, buildAdjustQuantitiesVariables } = require('../src/services/inventoryPayloads');
const { listQuery } = require('../src/utils/schemas');
const { buildListVariables, buildSearchQuery } = require('../src/utils/query');
const { toGid } = require('../src/utils/ids');
const { withIdempotency } = require('../src/graphql/idempotent');
const { INVENTORY_SET_QUANTITIES } = require('../src/graphql/inventory');
const { ShopifyAuth } = require('../src/services/shopifyAuth');
const { ShopifyClient } = require('../src/services/shopifyClient');

const SECRET = 'test_secret_value';

test('HMAC: valid, invalid and tampered body', () => {
  const body = Buffer.from('{"id":1,"updated_at":"2026-01-01T00:00:00Z"}');
  const good = computeHmac(body, SECRET);
  assert.equal(verifyShopifyHmac(body, good, SECRET), true);
  assert.equal(verifyShopifyHmac(body, computeHmac(body, 'other'), SECRET), false);
  assert.equal(verifyShopifyHmac(Buffer.from('{"id":2}'), good, SECRET), false, 'tampered body');
  assert.equal(verifyShopifyHmac(body, 'short', SECRET), false, 'length mismatch must not throw');
  assert.equal(verifyShopifyHmac(body, undefined, SECRET), false);
});

test('logger redaction hides tokens, secrets, hmac, emails', () => {
  const out = redact({ access_token: 'shpat_0123456789abcdef0123', headers: { 'x-shopify-hmac-sha256': 'abc', authorization: 'Bearer abcdefghijkl' }, note: 'token shpat_0123456789abcdef0123 leaked', email: 'a@b.com', ok: 1 });
  const s = JSON.stringify(out);
  assert.ok(!s.includes('shpat_') && !s.includes('abcdefghijkl') && !s.includes('a@b.com'));
  assert.equal(out.ok, 1);
  const lines = [];
  createLogger('info', (l) => lines.push(l)).info('x', { client_secret: 'zzz' });
  assert.ok(!lines[0].includes('zzz'));
});

test('retry helpers', () => {
  assert.ok(backoffDelay(0, { random: () => 0 }) <= 500);
  assert.ok(backoffDelay(10, { random: () => 0.999, capMs: 1000 }) <= 1500);
  assert.equal(parseRetryAfter('2'), 2000);
  assert.equal(parseRetryAfter(null), null);
  const w = throttleWait({ requestedQueryCost: 500, throttleStatus: { currentlyAvailable: 100, restoreRate: 50 } }, { random: () => 0 });
  assert.equal(w, 8000);
});

test('inventory payload builder: changeFromQuantity is mandatory (number or null)', () => {
  const base = { inventoryItemId: 'gid://shopify/InventoryItem/1', locationId: 'gid://shopify/Location/2', quantity: 5, idempotencyKey: 'k1' };
  assert.throws(() => buildSetQuantitiesVariables({ ...base }), /changeFromQuantity/);
  const cas = buildSetQuantitiesVariables({ ...base, changeFromQuantity: 3 });
  assert.deepEqual(cas.input.quantities[0], { inventoryItemId: base.inventoryItemId, locationId: base.locationId, quantity: 5, changeFromQuantity: 3 });
  assert.equal(cas.idempotencyKey, 'k1');
  assert.equal(cas.input.name, 'available');
  const optOut = buildSetQuantitiesVariables({ ...base, changeFromQuantity: null });
  assert.equal(optOut.input.quantities[0].changeFromQuantity, null);
  assert.ok(!('compareQuantity' in cas.input) && !('ignoreCompareQuantity' in cas.input));
  assert.throws(() => buildSetQuantitiesVariables({ ...base, changeFromQuantity: 1, idempotencyKey: '' }));
  assert.throws(() => buildAdjustQuantitiesVariables({ ...base, delta: 0 }));
  assert.equal(buildAdjustQuantitiesVariables({ ...base, delta: -2 }).input.changes[0].delta, -2);
});

test('mutation carries @idempotent directive', () => {
  assert.match(INVENTORY_SET_QUANTITIES, /@idempotent\(key: \$idempotencyKey\)/);
  assert.match(withIdempotency('m /*IDEM_OP*/ { f /*IDEM_FIELD*/ }', 'operation'), /m @idempotent\(key: \$idempotencyKey\) \{ f {2}\}/);
});

test('pagination/filter param validation', () => {
  assert.equal(listQuery.safeParse({ first: '20', status: 'active' }).data.status, 'ACTIVE');
  assert.equal(listQuery.safeParse({ first: '101' }).success, false);
  assert.equal(listQuery.safeParse({ first: '0' }).success, false);
  assert.equal(listQuery.safeParse({ status: 'bogus' }).success, false);
  assert.equal(listQuery.safeParse({ after: 'a', before: 'b' }).success, false);
  assert.equal(listQuery.safeParse({ after: 'a', last: '5' }).success, false);
  assert.equal(listQuery.safeParse({ nope: 1 }).success, false, 'unknown params rejected');
  const v = buildListVariables({ first: 100, after: 'abc', status: 'ACTIVE', vendor: 'Acme "X"' });
  assert.equal(v.first, 100); assert.equal(v.after, 'abc'); assert.equal(v.last, null);
  assert.equal(v.query, 'status:active vendor:"Acme \\"X\\""');
  assert.ok(v.limit + v.limit * v.variantsFirst <= 1000, 'stays under cost cap');
  const back = buildListVariables({ last: 10, before: 'c' });
  assert.equal(back.last, 10); assert.equal(back.first, null);
  assert.equal(buildSearchQuery({}), null);
  assert.equal(buildListVariables({}).limit, 20);
});

test('id normalisation', () => {
  assert.equal(toGid('Product', '123'), 'gid://shopify/Product/123');
  assert.equal(toGid('Product', 'gid://shopify/Product/9'), 'gid://shopify/Product/9');
  assert.throws(() => toGid('Product', 'gid://shopify/Order/9'));
  assert.throws(() => toGid('Product', 'abc'));
});

// ---- client / auth with a fake fetch ----
const resp = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body });
const staticAuth = { getToken: async () => 't', isStatic: true, invalidate() {} };
const mkClient = (responses, auth = staticAuth, extra = {}) => {
  const calls = [];
  const sleeps = [];
  const fetchImpl = async (...a) => { calls.push(a); const r = responses.shift(); if (r instanceof Error) throw r; return r; };
  return { calls, sleeps, client: new ShopifyClient({ shop: 's.myshopify.com', apiVersion: '2026-04', auth, fetchImpl, sleepImpl: async (ms) => sleeps.push(ms), maxRetries: 3, ...extra }) };
};

test('client: honours Retry-After on 429 then succeeds', async () => {
  const { client, sleeps, calls } = mkClient([resp(429, {}, { 'retry-after': '2' }), resp(200, { data: { ok: 1 } })]);
  const r = await client.request('query{x}');
  assert.deepEqual(r.data, { ok: 1 }); assert.deepEqual(sleeps, [2000]); assert.equal(calls.length, 2);
  assert.match(calls[0][0], /\/admin\/api\/2026-04\/graphql\.json$/);
});

test('client: THROTTLED error waits using cost and retries', async () => {
  const throttled = resp(200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { requestedQueryCost: 300, throttleStatus: { currentlyAvailable: 0, restoreRate: 100 } } } });
  const { client, sleeps } = mkClient([throttled, resp(200, { data: { ok: 1 } })]);
  await client.request('query{x}');
  assert.ok(sleeps[0] >= 3000);
});

test('client: 5xx retried with backoff then maps to 502; exhausts retries', async () => {
  const { client, sleeps } = mkClient([resp(500, {}), resp(500, {}), resp(500, {}), resp(500, {})]);
  await assert.rejects(client.request('query{x}'), (e) => e.status === 502);
  assert.equal(sleeps.length, 3);
});

test('client: network failure -> 503; non-idempotent mutation is not retried', async () => {
  const boom = Object.assign(new Error('x'), { name: 'TimeoutError' });
  const a = mkClient([boom, resp(200, { data: {} })]);
  await a.client.request('query{x}'); assert.equal(a.sleeps.length, 1);
  const b = mkClient([boom, resp(200, { data: {} })]);
  await assert.rejects(b.client.request('mutation{x}', {}, { idempotent: false }), (e) => e.status === 503);
  assert.equal(b.calls.length, 1);
});

test('client: GraphQL errors -> 502 with no retry; 401 re-auths exactly once', async () => {
  const g = mkClient([resp(200, { errors: [{ message: 'bad field' }] })]);
  await assert.rejects(g.client.request('query{x}'), (e) => e.status === 502 && e.details.errors[0].message === 'bad field');
  let invalidated = 0;
  const auth = { getToken: async () => 't', isStatic: false, invalidate: () => invalidated++ };
  const u = mkClient([resp(401, {}), resp(200, { data: { ok: 1 } })], auth);
  assert.deepEqual((await u.client.request('query{x}')).data, { ok: 1 }); assert.equal(invalidated, 1);
  const u2 = mkClient([resp(401, {}), resp(401, {})], auth);
  await assert.rejects(u2.client.request('query{x}'), (e) => e.status === 502);
});

test('auth: single-flight refresh, cache, proactive refresh before expiry', async () => {
  let now = 1_000_000; let hits = 0;
  const fetchImpl = async (url, opts) => {
    hits++;
    const b = new URLSearchParams(opts.body);
    assert.equal(b.get('grant_type'), 'client_credentials');
    assert.match(url, /^https:\/\/s\.myshopify\.com\/admin\/oauth\/access_token$/);
    await new Promise((r) => setTimeout(r, 10));
    return resp(200, { access_token: `tok${hits}`, expires_in: 86399 });
  };
  const auth = new ShopifyAuth({ shop: 's.myshopify.com', clientId: 'id', clientSecret: 'sec', fetchImpl, now: () => now });
  const toks = await Promise.all([auth.getToken(), auth.getToken(), auth.getToken()]);
  assert.equal(hits, 1); assert.deepEqual(new Set(toks), new Set(['tok1']));
  await auth.getToken(); assert.equal(hits, 1, 'cached');
  now += 86399 * 1000 - 60_000; // inside 5 min refresh margin
  assert.equal(await auth.getToken(), 'tok2'); assert.equal(hits, 2);
  assert.equal(await new ShopifyAuth({ staticToken: 'static' }).getToken(), 'static');
});
