const crypto = require('node:crypto');
const { z } = require('zod');
const { verifyWebhookHmac, verifySha256Signature, redact } = require('../utils/security');
const { TOPICS } = require('../normalizers');
const { SHOP_RE } = require('./stores');

const fail = (status, code, message, details) => Object.assign(new Error(message), { status, code, details });
const COMPLIANCE = new Set(['customers/data_request', 'customers/redact', 'shop/redact']);

const deploymentSchema = z.object({
  repo: z.string().min(1).max(200),
  branch: z.string().min(1).max(200),
  commit_sha: z.string().regex(/^[a-f0-9]{7,64}$/i),
  author: z.string().min(1).max(200),
  author_login: z.string().max(200).optional(),
  message: z.string().max(5000),
  target_store: z.string().regex(SHOP_RE),
  theme_id: z.union([z.string(), z.number()]).optional(),
  theme_name: z.string().max(200).optional(),
  deployed_at: z.string().optional().refine((s) => !s || !Number.isNaN(Date.parse(s)), 'invalid date'),
  simulated: z.boolean().optional(),
}).passthrough();

class IngestService {
  constructor({ db, config, queue, stores, logger, now = () => new Date() }) {
    Object.assign(this, { db, config, queue, stores, logger, now });
    this.insertDelivery = db.prepare(`INSERT OR IGNORE INTO webhook_deliveries
      (store_id, source, topic, delivery_id, webhook_id, triggered_at, api_version, received_at, processing_status, raw_payload_redacted)
      VALUES (@store_id,@source,@topic,@delivery_id,@webhook_id,@triggered_at,@api_version,@received_at,@status,@raw)`);
  }

  /** POST /api/webhooks/shopify : verify raw-body HMAC -> resolve store -> persist (dedupe) -> enqueue -> return fast. */
  shopify(raw, h) {
    if (!verifyWebhookHmac(raw, h['x-shopify-hmac-sha256'], this.config.clientSecret)) throw fail(401, 'UNAUTHORIZED', 'Invalid webhook signature');
    const topic = h['x-shopify-topic']; const shop = String(h['x-shopify-shop-domain'] || '').toLowerCase();
    const deliveryId = h['x-shopify-event-id'] || h['x-shopify-webhook-id'];
    if (!topic || !SHOP_RE.test(shop) || !deliveryId) throw fail(400, 'VALIDATION_ERROR', 'Missing or invalid X-Shopify-Topic / Shop-Domain / Event-Id|Webhook-Id');
    const store = this.stores.byDomain(shop);
    if (!store) return { status: 'ignored', reason: 'unknown_store' };

    let payload;
    try { payload = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw fail(400, 'INVALID_JSON', 'Body is not valid JSON'); }

    const isCompliance = COMPLIANCE.has(topic);
    const supported = !!TOPICS[topic];
    const status = supported ? 'received' : 'processed'; // compliance + unsupported topics need no queue work
    const r = this.insertDelivery.run({
      store_id: store.id, source: 'shopify_webhook', topic, delivery_id: deliveryId, webhook_id: h['x-shopify-webhook-id'] || null,
      triggered_at: h['x-shopify-triggered-at'] || null, api_version: h['x-shopify-api-version'] || null, received_at: this.now().toISOString(),
      status: supported ? status : isCompliance ? 'processed' : 'ignored',
      raw: isCompliance && topic.startsWith('customers/') ? null : JSON.stringify(redact(payload)), // never keep customer data
    });
    if (!r.changes) return { status: 'duplicate' };

    if (topic === 'app/uninstalled') this.stores.wipeToken(store.id, 'uninstalled');
    if (topic === 'shop/redact') this.stores.purgeStoreData(store.id);
    if (supported) this.queue.enqueue('process_delivery', { delivery_row_id: r.lastInsertRowid, payload });
    return { status: supported ? 'queued' : isCompliance ? 'compliance_acknowledged' : 'ignored_topic' };
  }

  /** POST /api/webhooks/deployments : HMAC (X-Hub-Signature-256) signed CI payload. */
  deployment(raw, h) {
    if (!verifySha256Signature(raw, h['x-hub-signature-256'], this.config.deploymentSecret)) throw fail(401, 'UNAUTHORIZED', 'Invalid deployment signature');
    let json;
    try { json = JSON.parse(raw.toString('utf8')); } catch { throw fail(400, 'INVALID_JSON', 'Body is not valid JSON'); }
    const p = deploymentSchema.safeParse(json);
    if (!p.success) throw fail(400, 'VALIDATION_ERROR', 'Invalid deployment payload', p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const store = this.stores.byDomain(p.data.target_store);
    if (!store) throw fail(404, 'NOT_FOUND', 'target_store is not a connected store');
    const deliveryId = h['x-github-delivery'] || h['x-delivery-id'] || `body-${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24)}`;
    const r = this.insertDelivery.run({
      store_id: store.id, source: 'deployment_pipeline', topic: 'deployment', delivery_id: deliveryId, webhook_id: null, triggered_at: p.data.deployed_at || null,
      api_version: null, received_at: this.now().toISOString(), status: 'received', raw: JSON.stringify(redact({ ...p.data, message: String(p.data.message).slice(0, 200) })),
    });
    if (!r.changes) return { status: 'duplicate' };
    this.queue.enqueue('process_delivery', { delivery_row_id: r.lastInsertRowid, payload: p.data });
    return { status: 'queued' };
  }

  /** POST /api/internal/audit : custom app instrumentation (Part 2 API). actor_type = api_integration. */
  internalAudit(body, processor) {
    const schema = z.object({
      shop_domain: z.string().regex(SHOP_RE), event_id: z.string().max(100).optional(),
      resource_type: z.string().min(1).max(50), resource_id: z.string().max(100).optional(), resource_name: z.string().max(300).optional(),
      category: z.enum(['products', 'collections', 'pages', 'blogs_articles', 'discounts', 'themes_code', 'navigation', 'store_settings', 'staff_access', 'apps']),
      action: z.string().min(1).max(40), description: z.string().min(1).max(500), app_name: z.string().max(100).default('api-integration'),
      changed_fields: z.array(z.string()).optional(), previous_values: z.record(z.any()).optional(), updated_values: z.record(z.any()).optional(),
    }).strict();
    const r = schema.safeParse(body);
    if (!r.success) throw fail(400, 'VALIDATION_ERROR', 'Invalid audit payload', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const store = this.stores.byDomain(r.data.shop_domain);
    if (!store) throw fail(404, 'NOT_FOUND', 'Unknown store');
    const nowIso = this.now().toISOString();
    const row = processor.insertActivity({
      store_id: store.id, source_event_id: r.data.event_id || crypto.randomUUID(), resource_type: r.data.resource_type, resource_id: r.data.resource_id || null,
      resource_name: r.data.resource_name || null, category: r.data.category, action: r.data.action, description: r.data.description,
      actor_type: 'api_integration', actor_app: r.data.app_name, source: 'api_integration',
      changed_fields: r.data.changed_fields || null, previous_values: r.data.previous_values ? redact(r.data.previous_values) : null, updated_values: r.data.updated_values ? redact(r.data.updated_values) : null,
      attribution_note: 'Emitted directly by an instrumented application via /api/internal/audit.', before_after_note: r.data.previous_values ? null : 'Previous values not supplied by the emitting application.',
      event_timestamp_utc: nowIso, received_at_utc: nowIso,
    });
    if (row) processor.afterInsert(row);
    return { created: !!row, id: row?.id ?? null };
  }
}

module.exports = { IngestService, deploymentSchema };

