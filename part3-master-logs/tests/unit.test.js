const test = require('node:test');
const assert = require('node:assert');
const sec = require('../src/utils/security');
const { csvCell, csvRow } = require('../src/utils/csv');
const { parseToUtcIso, insideDeployWindow, formatIst } = require('../src/utils/time');
const { diffSnapshots, normalizeWebhook } = require('../src/normalizers');

test('redaction: tokens, secrets, hmac, emails never survive', () => {
  const out = JSON.stringify(sec.redact({ access_token: 'shpat_0123456789abcdef0123', client_secret: 's', headers: { 'x-shopify-hmac-sha256': 'abc', authorization: 'Bearer abcdefghijkl' }, note: 'mail jo@example.com tok shpat_0123456789abcdef0123', email: 'x@y.com', gid: 'gid://shopify/Product/1234567890' }));
  for (const bad of ['shpat_', 'jo@example.com', 'x@y.com', 'abcdefghijkl', '"s"']) assert.ok(!out.includes(bad), bad);
  assert.ok(out.includes('gid://shopify/Product/1234567890'), 'ids must survive');
  const lines = []; sec.createLogger('info', (l) => lines.push(l)).info('hi', { password: 'p4ss' });
  assert.ok(!lines[0].includes('p4ss'));
});

test('AES-256-GCM: round trip, random IV, tamper detected', () => {
  const key = Buffer.alloc(32, 1);
  const a = sec.encryptSecret('shpat_secret', key); const b = sec.encryptSecret('shpat_secret', key);
  assert.notEqual(a, b); assert.equal(sec.decryptSecret(a, key), 'shpat_secret');
  const parts = a.split('.'); parts[2] = Buffer.from('xxxxxxxxxxxx').toString('base64');
  assert.throws(() => sec.decryptSecret(parts.join('.'), key));
  assert.throws(() => sec.decryptSecret(a, Buffer.alloc(32, 2)));
  assert.ok(!a.includes('shpat_secret'));
});

test('webhook / signature / oauth HMAC verification', () => {
  const raw = Buffer.from('{"a":1}');
  assert.equal(sec.verifyWebhookHmac(raw, sec.hmacBase64(raw, 's'), 's'), true);
  assert.equal(sec.verifyWebhookHmac(Buffer.from('{"a":2}'), sec.hmacBase64(raw, 's'), 's'), false);
  assert.equal(sec.verifyWebhookHmac(raw, 'x', 's'), false);
  assert.equal(sec.verifySha256Signature(raw, `sha256=${sec.hmacHex(raw, 's')}`, 's'), true);
  assert.equal(sec.verifySha256Signature(raw, 'sha256=00', 's'), false);
  const q = { shop: 'a.myshopify.com', code: 'c', state: 'st', timestamp: '1' };
  const hmac = sec.hmacHex('code=c&shop=a.myshopify.com&state=st&timestamp=1', 'sec');
  assert.equal(sec.verifyOAuthQueryHmac({ ...q, hmac }, 'sec'), true);
  assert.equal(sec.verifyOAuthQueryHmac({ ...q, code: 'evil', hmac }, 'sec'), false);
});

test('JWT: valid, expired, tampered; password hashing', () => {
  const t = sec.signJwt({ sub: 1 }, 'k'.repeat(32));
  assert.equal(sec.verifyJwt(t, 'k'.repeat(32)).sub, 1);
  assert.equal(sec.verifyJwt(t, 'z'.repeat(32)), null);
  assert.equal(sec.verifyJwt(t, 'k'.repeat(32), Date.now() + 9 * 3600 * 1000), null);
  assert.equal(sec.verifyJwt(t.slice(0, -2) + 'xx', 'k'.repeat(32)), null);
  const h = sec.hashPassword('pw'); assert.ok(sec.verifyPassword('pw', h)); assert.ok(!sec.verifyPassword('no', h));
});

test('IST: input without zone is IST; conversions; deploy window', () => {
  assert.equal(parseToUtcIso('2026-11-27T10:00'), '2026-11-27T04:30:00.000Z');
  assert.equal(parseToUtcIso('2026-11-27T10:00:00Z'), '2026-11-27T10:00:00.000Z');
  assert.equal(parseToUtcIso('2026-11-27'), '2026-11-26T18:30:00.000Z');
  assert.equal(parseToUtcIso('garbage'), null);
  assert.match(formatIst('2026-11-27T04:30:00.000Z'), /10:00:00 IST$/);
  const w = { days: '1-5', start: '10:00', end: '18:00' };
  assert.equal(insideDeployWindow('2026-11-27T05:00:00Z', w), true);   // Fri 10:30 IST
  assert.equal(insideDeployWindow('2026-11-27T13:00:00Z', w), false);  // Fri 18:30 IST
  assert.equal(insideDeployWindow('2026-11-28T05:00:00Z', w), false);  // Sat
});

test('CSV: formula injection neutralised, quoting', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1'), "'+1"); assert.equal(csvCell('@a'), "'@a"); assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('a,b'), '"a,b"'); assert.equal(csvCell(null), '');
  assert.equal(csvRow(['a', '=x']), "a,'=x\r\n");
});

test('diff + normalizer: field-level, tags order-insensitive, HTML stored as hash', () => {
  const n1 = normalizeWebhook('products/update', { id: 1, title: 'A', tags: 'b, a', status: 'ACTIVE', body_html: '<p>secret body</p>', updated_at: '2026-01-01T00:00:00Z', variants: [{ id: 5, price: '1.00' }] }, { receivedAt: 'x' });
  const n2 = normalizeWebhook('products/update', { id: 1, title: 'B', tags: 'a,b', status: 'active', body_html: '<p>secret body</p>', updated_at: '2026-01-02T00:00:00Z', variants: [{ id: 5, price: '2.00' }] }, { receivedAt: 'x' });
  const d = diffSnapshots(n1.fields, n2.fields);
  assert.deepEqual(d.changed_fields, ['title', 'variant_prices']);
  assert.ok(!JSON.stringify(n1.fields).includes('secret body'));
  assert.equal(normalizeWebhook('orders/create', {}, {}), null);
  assert.equal(normalizeWebhook('products/delete', { id: 9 }, { triggeredAt: '2026-01-01T00:00:00Z' }).fields, null);
});

