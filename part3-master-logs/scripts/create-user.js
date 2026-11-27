#!/usr/bin/env node
/**
 * Create a dashboard user and grant store access.
 *   node scripts/create-user.js <email> <admin|viewer> [shop1.myshopify.com,shop2...]  (password via env NEW_USER_PASSWORD, or generated and printed once)
 */
const crypto = require('node:crypto');
const { boot } = require('./_boot');
const { hashPassword } = require('../src/utils/security');
const c = boot();
const [email, role = 'viewer', shops = ''] = process.argv.slice(2);
if (!email || !['admin', 'viewer'].includes(role)) { console.error('usage: create-user.js <email> <admin|viewer> [shops,comma,separated]'); process.exit(1); }
const pw = process.env.NEW_USER_PASSWORD || crypto.randomBytes(9).toString('base64url');
c.db.prepare('INSERT INTO dashboard_users (email, password_hash, role, created_at) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash, role=excluded.role')
  .run(email.toLowerCase(), hashPassword(pw), role, new Date().toISOString());
const u = c.db.prepare('SELECT id FROM dashboard_users WHERE email=?').get(email.toLowerCase());
for (const s of shops.split(',').filter(Boolean)) {
  const st = c.stores.byDomain(s);
  if (st) c.db.prepare('INSERT OR IGNORE INTO user_store_access (user_id, store_id) VALUES (?,?)').run(u.id, st.id); else console.warn('unknown store', s);
}
console.log(`user ${email} (${role}) ready.${process.env.NEW_USER_PASSWORD ? '' : ` Generated password (shown once): ${pw}`}`);

