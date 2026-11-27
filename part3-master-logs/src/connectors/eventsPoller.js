const { EVENTS_QUERY } = require('./shopifyApi');
const { toUtcIso } = require('../utils/time');
const { numericId } = require('../normalizers');

/**
 * Admin GraphQL `events` poller. Per store: fetch events newer than a stored watermark (with a small overlap;
 * UNIQUE(store_id,event_gid) dedupes), buffer them, then let the processor attribute matching activities.
 * Only fields returned by Shopify are used. Budget per run: maxPages * 100 events per store.
 */
class EventsPoller {
  constructor({ db, config, logger, processor, graphqlFor, now = () => new Date(), maxPages = 5 }) {
    Object.assign(this, { db, config, logger, processor, graphqlFor, now, maxPages });
  }

  async pollStore(store) {
    const st = this.db.prepare("SELECT * FROM event_poll_state WHERE store_id=? AND source='shopify_events'").get(store.id);
    const since = st?.watermark_utc || store.connected_at;
    const overlapped = new Date(Date.parse(since) - 60000).toISOString();
    const graphql = await this.graphqlFor(store);
    const insert = this.db.prepare(`INSERT OR IGNORE INTO shopify_events (store_id,event_gid,subject_id,subject_type,action,message,created_at_utc,app_title,attribute_to_app,attribute_to_user)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    let after = null; let fetched = 0; let newest = st?.watermark_utc || null;
    try {
      for (let page = 0; page < this.maxPages; page++) {
        const d = await graphql(EVENTS_QUERY, { first: 100, after, query: `created_at:>='${overlapped}'` });
        for (const n of d.events.nodes) {
          const created = toUtcIso(n.createdAt);
          insert.run(store.id, n.id, n.subjectId ? numericId(n.subjectId) : null, n.subjectType || null, n.action || null, n.message ? String(n.message).slice(0, 500) : null,
            created, n.appTitle || null, n.attributeToApp ? 1 : 0, n.attributeToUser ? 1 : 0);
          fetched++;
          if (!newest || created > newest) newest = created;
        }
        if (!d.events.pageInfo.hasNextPage) break;
        after = d.events.pageInfo.endCursor;
      }
      this.db.prepare(`INSERT INTO event_poll_state (store_id,source,watermark_utc,last_polled_at,last_error) VALUES (?,?,?,?,NULL)
        ON CONFLICT(store_id,source) DO UPDATE SET watermark_utc=excluded.watermark_utc,last_polled_at=excluded.last_polled_at,last_error=NULL`)
        .run(store.id, 'shopify_events', newest || since, this.now().toISOString());
    } catch (e) {
      this.db.prepare(`INSERT INTO event_poll_state (store_id,source,last_polled_at,last_error) VALUES (?,?,?,?)
        ON CONFLICT(store_id,source) DO UPDATE SET last_polled_at=excluded.last_polled_at,last_error=excluded.last_error`).run(store.id, 'shopify_events', this.now().toISOString(), String(e.message).slice(0, 300));
      throw e;
    }
    return { fetched, ...this.processor.enrichStore(store.id) };
  }

  async pollAll() {
    const stores = this.db.prepare("SELECT * FROM stores WHERE installation_status='connected' AND access_token_encrypted IS NOT NULL").all();
    const out = {};
    for (const s of stores) {
      try { out[s.shop_domain] = await this.pollStore(s); } catch (e) { out[s.shop_domain] = { error: e.message }; this.logger?.warn('events poll failed', { store: s.shop_domain, error: e.message }); }
    }
    return out;
  }

  start() {
    if (!this.config.pollIntervalSeconds) return;
    this.timer = setInterval(() => this.pollAll().catch(() => {}), this.config.pollIntervalSeconds * 1000);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); }
}

module.exports = { EventsPoller };

