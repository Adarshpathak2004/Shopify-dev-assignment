const { z } = require('zod');
const { verifyShopifyHmac } = require('../utils/hmac');
const { UnauthorizedError, ValidationError, AppError } = require('../utils/errors');

const headersSchema = z.object({
  'x-shopify-topic': z.literal('products/update'),
  'x-shopify-shop-domain': z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i),
  'x-shopify-webhook-id': z.string().min(1),
  'x-shopify-event-id': z.string().min(1).optional(),
  'x-shopify-api-version': z.string().min(1).optional(),
  'x-shopify-hmac-sha256': z.string().min(1),
});

const payloadSchema = z.object({
  id: z.union([z.number(), z.string()]),
  admin_graphql_api_id: z.string().optional(),
  title: z.string().optional(),
  status: z.string().optional(),
  vendor: z.string().optional(),
  updated_at: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO date'),
}).passthrough();

const MAX_ATTEMPTS = 5;

class WebhookService {
  constructor({ db, config, cache, logger, now = () => new Date() }) {
    Object.assign(this, { db, config, cache, logger, now });
    this.insertEvent = db.prepare(`INSERT OR IGNORE INTO webhook_events
      (event_id, webhook_id, topic, shop_domain, api_version, resource_id, payload_updated_at, payload, received_at)
      VALUES (@event_id, @webhook_id, @topic, @shop_domain, @api_version, @resource_id, @payload_updated_at, @payload, @received_at)`);
    this.insertJob = db.prepare('INSERT INTO jobs (event_id, next_run_at) VALUES (?, ?)');
  }

  /** Verify -> validate -> persist (UNIQUE event id) -> enqueue. Returns quickly; processing is async. */
  ingest(rawBody, headers) {
    if (!verifyShopifyHmac(rawBody, headers['x-shopify-hmac-sha256'], this.config.clientSecret)) throw UnauthorizedError('Invalid webhook signature');

    const h = headersSchema.safeParse(headers);
    if (!h.success) throw ValidationError('Invalid webhook headers', { issues: h.error.issues.map((i) => ({ header: i.path[0], message: i.message })) });
    if (h.data['x-shopify-shop-domain'].toLowerCase() !== this.config.shop) throw new AppError(403, 'FORBIDDEN', 'Webhook from unexpected shop');

    let json;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw ValidationError('Body is not valid JSON');
    }
    const p = payloadSchema.safeParse(json);
    if (!p.success) throw ValidationError('Invalid products/update payload', { issues: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });

    const eventId = h.data['x-shopify-event-id'] || h.data['x-shopify-webhook-id'];
    const receivedAt = this.now().toISOString();
    const tx = this.db.transaction(() => {
      const r = this.insertEvent.run({
        event_id: eventId,
        webhook_id: h.data['x-shopify-webhook-id'],
        topic: h.data['x-shopify-topic'],
        shop_domain: this.config.shop,
        api_version: h.data['x-shopify-api-version'] || null,
        resource_id: String(p.data.admin_graphql_api_id || p.data.id),
        payload_updated_at: new Date(p.data.updated_at).toISOString(),
        payload: JSON.stringify({ id: p.data.id, admin_graphql_api_id: p.data.admin_graphql_api_id, title: p.data.title, status: p.data.status, vendor: p.data.vendor, updated_at: p.data.updated_at }),
        received_at: receivedAt,
      });
      if (r.changes === 0) return false; // duplicate delivery
      this.insertJob.run(eventId, receivedAt);
      return true;
    });
    const isNew = tx();
    return { duplicate: !isNew, eventId };
  }

  /** One worker pass: process due jobs with retry + backoff, dead-letter after MAX_ATTEMPTS. */
  runDueJobs(limit = 20) {
    const nowIso = this.now().toISOString();
    const jobs = this.db.prepare("SELECT * FROM jobs WHERE status='pending' AND next_run_at <= ? ORDER BY id LIMIT ?").all(nowIso, limit);
    for (const job of jobs) {
      this.db.prepare("UPDATE jobs SET status='running', attempts=attempts+1 WHERE id=?").run(job.id);
      try {
        this.processEvent(job.event_id);
        this.db.prepare("UPDATE jobs SET status='done', last_error=NULL WHERE id=?").run(job.id);
      } catch (err) {
        const attempts = job.attempts + 1;
        const msg = String(err.message).slice(0, 500);
        if (attempts >= MAX_ATTEMPTS) {
          this.db.prepare("UPDATE jobs SET status='dead', last_error=? WHERE id=?").run(msg, job.id);
          this.db.prepare('INSERT INTO dead_letter (job_id, event_id, error, failed_at) VALUES (?,?,?,?)').run(job.id, job.event_id, msg, this.now().toISOString());
          this.db.prepare("UPDATE webhook_events SET status='failed', error=? WHERE event_id=?").run(msg, job.event_id);
          this.logger?.error('webhook job dead-lettered', { eventId: job.event_id });
        } else {
          const delayMs = Math.min(300000, 2000 * 2 ** attempts);
          this.db.prepare("UPDATE jobs SET status='pending', last_error=?, next_run_at=? WHERE id=?").run(msg, new Date(this.now().getTime() + delayMs).toISOString(), job.id);
        }
      }
    }
    return jobs.length;
  }

  /** Idempotent business processing: stale / out-of-order events never overwrite newer state. */
  processEvent(eventId) {
    const ev = this.db.prepare('SELECT * FROM webhook_events WHERE event_id=?').get(eventId);
    if (!ev) throw new Error('event not found');
    const payload = JSON.parse(ev.payload);
    const state = this.db.prepare('SELECT * FROM product_state WHERE product_id=?').get(ev.resource_id);
    const nowIso = this.now().toISOString();
    if (state && Date.parse(state.shopify_updated_at) >= Date.parse(ev.payload_updated_at)) {
      this.db.prepare("UPDATE webhook_events SET status='stale', processed_at=? WHERE event_id=?").run(nowIso, eventId);
      return 'stale';
    }
    this.db.prepare(`INSERT INTO product_state (product_id,title,status,vendor,shopify_updated_at,last_event_id,synced_at)
      VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(product_id) DO UPDATE SET title=excluded.title,status=excluded.status,vendor=excluded.vendor,
      shopify_updated_at=excluded.shopify_updated_at,last_event_id=excluded.last_event_id,synced_at=excluded.synced_at`)
      .run(ev.resource_id, payload.title ?? null, payload.status ?? null, payload.vendor ?? null, ev.payload_updated_at, eventId, nowIso);
    this.db.prepare("UPDATE webhook_events SET status='processed', processed_at=? WHERE event_id=?").run(nowIso, eventId);
    this.cache?.clear(); // product list cache is now potentially stale
    return 'processed';
  }

  requeueDeadLetter(id) {
    const row = this.db.prepare('SELECT * FROM dead_letter WHERE id=? AND requeued_at IS NULL').get(id);
    if (!row) return false;
    const nowIso = this.now().toISOString();
    this.db.prepare("UPDATE jobs SET status='pending', attempts=0, next_run_at=? WHERE id=?").run(nowIso, row.job_id);
    this.db.prepare("UPDATE webhook_events SET status='received', error=NULL WHERE event_id=?").run(row.event_id);
    this.db.prepare('UPDATE dead_letter SET requeued_at=? WHERE id=?').run(nowIso, id);
    return true;
  }

  startWorker(intervalMs = 3000) {
    this.timer = setInterval(() => {
      try { this.runDueJobs(); } catch (e) { this.logger?.error('worker error', { message: e.message }); }
    }, intervalMs);
    this.timer.unref();
  }
  stopWorker() { clearInterval(this.timer); }
}

module.exports = { WebhookService, MAX_ATTEMPTS };

