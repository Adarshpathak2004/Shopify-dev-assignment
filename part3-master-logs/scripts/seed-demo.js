#!/usr/bin/env node
/**
 * Seeds SIMULATED demo data (clearly flagged is_simulated=1 -> "SIMULATED" badge in the dashboard).
 * Creates 2 demo stores (no real token), users (admin sees both stores, viewer only alpha), and activities that
 * exercise: snapshot diff, first-event-without-snapshot, delete with/without snapshot, out-of-order, Events-API attribution
 * (app / unnamed staff / unknown), Events-only page activity, theme publish outside the deploy window, simulated deployment.
 * Nothing here is real Shopify data.   Usage: node scripts/seed-demo.js     (DEMO_PASSWORD env optional; else generated and printed once)
 */
const crypto = require('node:crypto');
const { boot } = require('./_boot');
const { hashPassword } = require('../src/utils/security');
const { encryptSecret } = require('../src/utils/security');

const c = boot();
const { db, config, processor } = c;
const iso = (offsetMin) => new Date(Date.now() - offsetMin * 60000).toISOString();

function store(domain, name) {
  db.prepare(`INSERT INTO stores (store_name, shop_domain, installation_status, access_token_encrypted, token_type, connected_at) VALUES (?,?,'connected',?, 'demo', ?)
    ON CONFLICT(shop_domain) DO NOTHING`).run(name, domain, encryptSecret('demo-not-a-real-token', config.encryptionKey), iso(60 * 24));
  return c.stores.byDomain(domain);
}
function user(email, role, stores) {
  const pw = process.env.DEMO_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO dashboard_users (email,password_hash,role,created_at) VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING').run(email, hashPassword(pw), role, new Date().toISOString());
  const u = db.prepare('SELECT id FROM dashboard_users WHERE email=?').get(email);
  for (const s of stores) db.prepare('INSERT OR IGNORE INTO user_store_access (user_id, store_id) VALUES (?,?)').run(u.id, s.id);
  console.log(`user ${email} (${role}) stores=${stores.map((s) => s.shop_domain).join(',')} password=${process.env.DEMO_PASSWORD ? '(from DEMO_PASSWORD)' : pw + '  (only valid if the user was newly created)'}`);
}

const before = db.prepare('SELECT COALESCE(MAX(id),0) m FROM activities').get().m;
function deliver(s, topic, payload, minutesAgo) {
  const at = iso(minutesAgo);
  const r = db.prepare(`INSERT INTO webhook_deliveries (store_id,source,topic,delivery_id,triggered_at,received_at,processing_status,raw_payload_redacted)
    VALUES (?,?,?,?,?,?,'processed',?)`).run(s.id, topic === 'deployment' ? 'deployment_pipeline' : 'shopify_webhook', topic, `seed-${crypto.randomUUID()}`, at, new Date(Date.parse(at) + 2500).toISOString(), JSON.stringify(payload));
  const d = db.prepare('SELECT * FROM webhook_deliveries WHERE id=?').get(r.lastInsertRowid);
  const row = topic === 'deployment' ? processor.processDeployment(d, payload) : processor.processShopify(d, payload);
  return row;
}
function sub(s, gid, type, action, minutesAgo, { app = null, user: byUser = false, msg = null } = {}) {
  db.prepare(`INSERT OR IGNORE INTO shopify_events (store_id,event_gid,subject_id,subject_type,action,message,created_at_utc,app_title,attribute_to_app,attribute_to_user) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(s.id, `seed:${gid}:${minutesAgo}`, gid, type, action, msg, iso(minutesAgo - 0.2), app, app ? 1 : 0, byUser ? 1 : 0);
}

const alpha = store('demo-alpha.myshopify.com', 'Demo Alpha (simulated)');
const beta = store('demo-beta.myshopify.com', 'Demo Beta (simulated)');
user('admin@demo.example', 'admin', [alpha, beta]);
user('viewer-alpha@demo.example', 'viewer', [alpha]);

const prod = (title, price, status, updatedMinAgo, extra = {}) => ({ id: 9001, admin_graphql_api_id: 'gid://shopify/Product/9001', title, vendor: 'Acme', product_type: 'Apparel', handle: 'linen-shirt', status, tags: 'linen, summer', published_at: iso(500), updated_at: iso(updatedMinAgo), body_html: '<p>Linen</p>', variants: [{ id: 5001, price, compare_at_price: null }], ...extra });
deliver(alpha, 'products/update', prod('Linen Shirt', '49.00', 'active', 300), 300);       // first event: no snapshot
deliver(alpha, 'products/update', prod('Linen Shirt', '54.00', 'active', 200), 200);       // price diff
deliver(alpha, 'products/update', prod('Linen Shirt - Summer', '54.00', 'draft', 100), 100); // title + status diff
deliver(alpha, 'products/update', prod('Linen Shirt', '52.00', 'active', 250), 90);          // OUT OF ORDER (older updated_at arrives late)
deliver(alpha, 'collections/update', { id: 7001, admin_graphql_api_id: 'gid://shopify/Collection/7001', title: 'Summer Edit', handle: 'summer', updated_at: iso(80), body_html: '<p>x</p>', sort_order: 'manual' }, 80);
deliver(alpha, 'collections/delete', { id: 7002 }, 70);                                      // delete without snapshot
deliver(alpha, 'products/delete', { id: 9001 }, 60);                                         // delete with snapshot
deliver(alpha, 'discounts/create', { admin_graphql_api_id: 'gid://shopify/DiscountAutomaticNode/3001', title: 'SUMMER20', status: 'ACTIVE', created_at: iso(50), updated_at: iso(50) }, 50);
deliver(beta, 'products/create', { ...prod('Beta Mug', '12.00', 'active', 40), id: 9100, admin_graphql_api_id: 'gid://shopify/Product/9100', variants: [{ id: 5100, price: '12.00' }] }, 40);
// Sunday-night style publish: flagged as outside window when the seed runs outside Mon-Fri 10-18 IST or simply forced by DEPLOY_WINDOW_* env
deliver(alpha, 'themes/publish', { id: 150000000001, name: 'Dawn - release 12', role: 'main', updated_at: iso(30) }, 30);
deliver(alpha, 'deployment', { repo: 'acme/shopify-theme', branch: 'main', commit_sha: '3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b', author: 'Jane Developer', author_login: 'jane-dev', message: 'Fix header spacing on mobile', target_store: alpha.shop_domain, theme_id: 150000000001, deployed_at: iso(35), simulated: true }, 35);
// Events API buffer -> attribution: product title edit by an app, price edit by (unnamed) staff; later ones stay unknown.
sub(alpha, '9001', 'PRODUCT', 'update', 200, { user: true });
sub(alpha, '9001', 'PRODUCT', 'update', 100, { app: 'Bulk Editor (demo)' });
sub(alpha, '8800', 'PAGE', 'update', 20, { app: 'Page Builder (demo)', msg: 'Page "About us" was updated (simulated)' });
for (const a of db.prepare("SELECT * FROM activities WHERE id>? AND source='shopify_webhook'").all(before)) processor.applyBufferedEvent(a);
console.log('events enrichment:', processor.enrichStore(alpha.id));

db.prepare('UPDATE activities SET is_simulated=1 WHERE id>?').run(before);
console.log(`seeded ${db.prepare('SELECT COUNT(*) c FROM activities WHERE id>?').get(before).c} SIMULATED activities`);

