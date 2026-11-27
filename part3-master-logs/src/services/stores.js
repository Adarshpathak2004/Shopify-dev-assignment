const { encryptSecret, decryptSecret } = require('../utils/security');
const { TOPICS } = require('../normalizers');
const { WEBHOOK_CREATE, WEBHOOK_LIST, WEBHOOK_DELETE } = require('../connectors/shopifyApi');
const { backfillStore } = require('./backfill');

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const topicEnum = (t) => t.replace('/', '_').toUpperCase();

class StoreService {
  /** graphqlFor(store) => graphql fn; injected so tests never touch the network. */
  constructor({ db, config, logger, graphqlFor, fetchImpl = fetch, now = () => new Date() }) {
    Object.assign(this, { db, config, logger, graphqlFor, fetchImpl, now });
  }

  list(ids) {
    if (!ids.length) return [];
    return this.db.prepare(`SELECT id, store_name, shop_domain, installation_status, scopes, token_type, connected_at, disconnected_at
      FROM stores WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY store_name`).all(...ids); // never selects the token column
  }

  get(id) { return this.db.prepare('SELECT * FROM stores WHERE id=?').get(id); }
  byDomain(domain) { return this.db.prepare('SELECT * FROM stores WHERE shop_domain=?').get(String(domain).toLowerCase()); }

  /** Returns a usable Admin API token (refreshing client-credentials tokens near expiry). */
  async getAccessToken(store) {
    if (!store.access_token_encrypted) throw new Error('store has no token (disconnected)');
    const plain = decryptSecret(store.access_token_encrypted, this.config.encryptionKey);
    if (store.token_type !== 'client_credentials') return plain;
    const cred = JSON.parse(plain);
    if (cred.expires_at - 300000 > this.now().getTime()) return cred.token;
    const t = await this.exchangeClientCredentials(store.shop_domain, cred.client_id, cred.client_secret);
    const next = { ...cred, token: t.access_token, expires_at: this.now().getTime() + (t.expires_in || 86399) * 1000 };
    this.db.prepare('UPDATE stores SET access_token_encrypted=? WHERE id=?').run(encryptSecret(JSON.stringify(next), this.config.encryptionKey), store.id);
    return next.token;
  }

  async exchangeClientCredentials(shop, clientId, clientSecret) {
    const res = await this.fetchImpl(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }), signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`client-credentials exchange failed (HTTP ${res.status})`);
    return res.json();
  }

  /** Insert or re-connect a store with an already obtained secret blob. */
  upsertStore({ shop_domain, store_name, secret, token_type, scopes }) {
    const shop = shop_domain.toLowerCase();
    const enc = encryptSecret(secret, this.config.encryptionKey);
    const nowIso = this.now().toISOString();
    this.db.prepare(`INSERT INTO stores (store_name, shop_domain, installation_status, access_token_encrypted, token_type, scopes, connected_at)
      VALUES (?,?, 'connected', ?,?,?,?)
      ON CONFLICT(shop_domain) DO UPDATE SET installation_status='connected', access_token_encrypted=excluded.access_token_encrypted,
        token_type=excluded.token_type, scopes=excluded.scopes, connected_at=excluded.connected_at, disconnected_at=NULL,
        store_name=COALESCE(excluded.store_name, stores.store_name)`)
      .run(store_name || shop.replace('.myshopify.com', ''), shop, enc, token_type, scopes || null, nowIso);
    return this.byDomain(shop);
  }

  /** (b) manual connect of a dev store with a token or client credentials. */
  async connectManual({ shop_domain, store_name, access_token, client_id, client_secret }, userId) {
    if (!SHOP_RE.test(shop_domain)) throw Object.assign(new Error('Invalid shop_domain'), { status: 400, code: 'VALIDATION_ERROR' });
    let secret; let type;
    if (access_token) { secret = access_token; type = 'manual'; }
    else {
      const t = await this.exchangeClientCredentials(shop_domain, client_id, client_secret);
      secret = JSON.stringify({ client_id, client_secret, token: t.access_token, expires_at: this.now().getTime() + (t.expires_in || 86399) * 1000 });
      type = 'client_credentials';
    }
    const store = this.upsertStore({ shop_domain, store_name, secret, token_type: type });
    if (userId) this.db.prepare('INSERT OR IGNORE INTO user_store_access (user_id, store_id) VALUES (?,?)').run(userId, store.id);
    const setup = await this.setupStore(store);
    return { store: this.list([store.id])[0], setup };
  }

  /** Register webhooks, then backfill snapshots. Each step reports independently (never throws). */
  async setupStore(store) {
    const out = { webhooks: null, backfill: null };
    try { out.webhooks = await this.registerWebhooks(store); } catch (e) { out.webhooks = { error: e.message }; this.logger?.warn('webhook registration failed', { store: store.shop_domain, error: e.message }); }
    try { out.backfill = await backfillStore({ db: this.db, store, graphql: await this.graphqlFor(store), now: this.now }); } catch (e) { out.backfill = { error: e.message }; this.logger?.warn('backfill failed', { store: store.shop_domain, error: e.message }); }
    return out;
  }

  async registerWebhooks(store) {
    const graphql = await this.graphqlFor(store);
    const callbackUrl = `${this.config.baseUrl}/api/webhooks/shopify`;
    const results = {};
    for (const topic of Object.keys(TOPICS)) {
      const d = await graphql(WEBHOOK_CREATE, { topic: topicEnum(topic), sub: { callbackUrl, format: 'JSON' } });
      const errs = d.webhookSubscriptionCreate.userErrors;
      results[topic] = errs.length ? (errs.some((e) => /already been taken/i.test(e.message)) ? 'already_subscribed' : `error: ${errs[0].message}`) : 'subscribed';
    }
    return results;
  }

  wipeToken(id, status) {
    this.db.prepare('UPDATE stores SET access_token_encrypted=NULL, installation_status=?, disconnected_at=? WHERE id=?').run(status, this.now().toISOString(), id);
  }

  /** Disconnect: delete our webhook subscriptions (best effort), wipe the token, KEEP audit history. */
  async disconnect(id) {
    const store = this.get(id);
    if (!store) return null;
    let webhooks = 'skipped';
    if (store.access_token_encrypted) {
      try {
        const graphql = await this.graphqlFor(store);
        const d = await graphql(WEBHOOK_LIST);
        const mine = d.webhookSubscriptions.nodes.filter((n) => n.endpoint?.callbackUrl?.startsWith(this.config.baseUrl));
        for (const n of mine) await graphql(WEBHOOK_DELETE, { id: n.id });
        webhooks = `deleted ${mine.length}`;
      } catch (e) { webhooks = `error: ${e.message}`; }
    }
    this.wipeToken(id, 'disconnected');
    return { id, installation_status: 'disconnected', webhooks, note: 'Token wiped; audit history retained. Uninstall the app in Shopify admin to fully revoke API access.' };
  }

  /** shop/redact: erase all data for the shop (mandatory privacy webhook). */
  purgeStoreData(id) {
    const q = (sql) => this.db.prepare(sql).run(id);
    this.db.transaction(() => {
      q('DELETE FROM activities WHERE store_id=?'); q('DELETE FROM resource_snapshots WHERE store_id=?'); q('DELETE FROM shopify_events WHERE store_id=?');
      q('DELETE FROM event_poll_state WHERE store_id=?'); q('DELETE FROM actors WHERE store_id=?');
      q("UPDATE webhook_deliveries SET raw_payload_redacted=NULL WHERE store_id=?");
      this.wipeToken(id, 'uninstalled');
    })();
  }
}

module.exports = { StoreService, SHOP_RE };

