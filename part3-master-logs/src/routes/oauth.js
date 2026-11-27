const express = require('express');
const crypto = require('node:crypto');
const { verifyOAuthQueryHmac, safeEqual } = require('../utils/security');
const { SHOP_RE } = require('../services/stores');

/** OAuth authorization-code install flow: /auth/install -> Shopify -> /auth/callback. */
module.exports = function oauthRoutes({ config, db, stores, logger, fetchImpl = fetch }) {
  const r = express.Router();

  r.get('/install', (req, res) => {
    const shop = String(req.query.shop || '').toLowerCase();
    if (!SHOP_RE.test(shop)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'shop must be store.myshopify.com', details: null } });
    if (!config.clientId) return res.status(500).json({ error: { code: 'NOT_CONFIGURED', message: 'SHOPIFY_CLIENT_ID is not set', details: null } });
    const state = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO oauth_states (state, shop_domain, created_at) VALUES (?,?,?)').run(state, shop, new Date().toISOString());
    res.cookie('ml_oauth_state', state, { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https'), maxAge: 600000 });
    const url = new URL(`https://${shop}/admin/oauth/authorize`);
    url.search = new URLSearchParams({ client_id: config.clientId, scope: config.scopes, redirect_uri: `${config.baseUrl}/auth/callback`, state }).toString();
    res.redirect(url.toString());
  });

  r.get('/callback', async (req, res, next) => {
    try {
      const { shop, code, state } = req.query;
      const bad = (m) => res.status(400).json({ error: { code: 'OAUTH_ERROR', message: m, details: null } });
      if (typeof shop !== 'string' || !SHOP_RE.test(shop) || typeof code !== 'string' || typeof state !== 'string') return bad('Missing or invalid parameters');
      if (!verifyOAuthQueryHmac(req.query, config.clientSecret)) return bad('Invalid HMAC');
      const cookie = (req.get('cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('ml_oauth_state='))?.split('=')[1];
      const row = db.prepare('SELECT * FROM oauth_states WHERE state=?').get(state);
      db.prepare('DELETE FROM oauth_states WHERE state=?').run(state); // single use
      if (!row || row.shop_domain !== shop.toLowerCase() || !cookie || !safeEqual(cookie, state) || Date.now() - Date.parse(row.created_at) > 600000) return bad('Invalid or expired state');

      const tok = await fetchImpl(`https://${shop}/admin/oauth/access_token`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code }), signal: AbortSignal.timeout(15000),
      });
      if (!tok.ok) return bad('Token exchange failed');
      const body = await tok.json();
      const store = stores.upsertStore({ shop_domain: shop, secret: body.access_token, token_type: 'oauth', scopes: body.scope });
      for (const u of db.prepare("SELECT id FROM dashboard_users WHERE role='admin'").all()) db.prepare('INSERT OR IGNORE INTO user_store_access (user_id, store_id) VALUES (?,?)').run(u.id, store.id);
      const setup = await stores.setupStore(store); // register webhooks + backfill
      logger.info('store installed via oauth', { shop, setup: Object.keys(setup) });
      res.redirect(`/?connected=${encodeURIComponent(shop)}`);
    } catch (e) { next(e); }
  });
  return r;
};

