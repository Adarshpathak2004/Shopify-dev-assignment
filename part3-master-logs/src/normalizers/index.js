const { toUtcIso } = require('../utils/time');
const crypto = require('node:crypto');

/** Categories (Section 4.2) and their prototype status. */
const CATEGORIES = ['products', 'collections', 'pages', 'blogs_articles', 'discounts', 'themes_code', 'navigation', 'store_settings', 'staff_access', 'apps'];
const CATEGORY_STATUS = {
  products: 'implemented', collections: 'implemented', discounts: 'implemented', themes_code: 'implemented',
  pages: 'proposed', blogs_articles: 'proposed', navigation: 'proposed', apps: 'implemented (app/uninstalled only)',
  store_settings: 'proposed', staff_access: 'not_observable',
};
const ACTOR_TYPES = ['staff', 'collaborator', 'staff_or_collaborator (unnamed)', 'app', 'api_integration', 'deployment_system', 'system', 'unknown'];

const hashBody = (s) => `sha256:${crypto.createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 16)} (len ${String(s ?? '').length})`;
const splitTags = (t) => (Array.isArray(t) ? t : String(t || '').split(',')).map((x) => x.trim()).filter(Boolean).sort();
const numericId = (v) => (v == null ? null : String(v).split('/').pop());

/**
 * Per-resource tracked fields. The extractor turns a webhook payload into a flat, comparable snapshot.
 * Large HTML bodies are stored as hash+length only (no content retained).
 */
const EXTRACTORS = {
  product: (p) => ({
    title: p.title, status: p.status?.toLowerCase(), vendor: p.vendor, product_type: p.product_type, handle: p.handle,
    tags: splitTags(p.tags), published_at: p.published_at ?? null,
    variant_prices: (p.variants || []).map((v) => `${numericId(v.id)}:${v.price}${v.compare_at_price ? `/${v.compare_at_price}` : ''}`).sort(),
    body_html: p.body_html === undefined ? undefined : hashBody(p.body_html),
  }),
  collection: (p) => ({ title: p.title, handle: p.handle, sort_order: p.sort_order?.toLowerCase(), body_html: p.body_html === undefined ? undefined : hashBody(p.body_html) }),
  discount: (p) => ({ title: p.title, status: p.status?.toLowerCase() }),
  theme: (p) => ({ name: p.name, role: p.role?.toLowerCase() }),
};

/**
 * Topic table. Topic names for 2026-04 should be re-verified in the webhook topics reference:
 * https://shopify.dev/docs/api/webhooks (products/*, collections/*, discounts/*, themes/*, app/uninstalled).
 */
const TOPICS = {
  'products/create': { category: 'products', resource_type: 'product', action: 'create', nameOf: (p) => p.title },
  'products/update': { category: 'products', resource_type: 'product', action: 'update', nameOf: (p) => p.title },
  'products/delete': { category: 'products', resource_type: 'product', action: 'delete' },
  'collections/create': { category: 'collections', resource_type: 'collection', action: 'create', nameOf: (p) => p.title },
  'collections/update': { category: 'collections', resource_type: 'collection', action: 'update', nameOf: (p) => p.title },
  'collections/delete': { category: 'collections', resource_type: 'collection', action: 'delete' },
  'discounts/create': { category: 'discounts', resource_type: 'discount', action: 'create', nameOf: (p) => p.title, highRisk: true },
  'discounts/update': { category: 'discounts', resource_type: 'discount', action: 'update', nameOf: (p) => p.title, highRisk: true },
  'discounts/delete': { category: 'discounts', resource_type: 'discount', action: 'delete', highRisk: true },
  'themes/create': { category: 'themes_code', resource_type: 'theme', action: 'create', nameOf: (p) => p.name },
  'themes/update': { category: 'themes_code', resource_type: 'theme', action: 'update', nameOf: (p) => p.name },
  'themes/publish': { category: 'themes_code', resource_type: 'theme', action: 'publish', nameOf: (p) => p.name, highRisk: true },
  'themes/delete': { category: 'themes_code', resource_type: 'theme', action: 'delete' },
  'app/uninstalled': { category: 'apps', resource_type: 'app', action: 'uninstall', nameOf: () => 'This app', highRisk: true, noSnapshot: true },
};

/** @returns normalized descriptor or null for unsupported topics. */
function normalizeWebhook(topic, payload, { triggeredAt, receivedAt }) {
  const t = TOPICS[topic];
  if (!t) return null;
  const rawId = payload.admin_graphql_api_id || payload.id;
  const resourceId = t.resource_type === 'app' ? 'self' : numericId(rawId);
  const extract = EXTRACTORS[t.resource_type];
  const fields = t.action === 'delete' || !extract ? null : Object.fromEntries(Object.entries(extract(payload)).filter(([, v]) => v !== undefined));
  const resourceUpdatedAt = toUtcIso(payload.updated_at);
  const eventTs = toUtcIso(triggeredAt) || resourceUpdatedAt || receivedAt;
  return {
    category: t.category, resource_type: t.resource_type, action: t.action, highRisk: !!t.highRisk, noSnapshot: !!t.noSnapshot,
    resource_id: resourceId, resource_name: t.nameOf ? t.nameOf(payload) ?? null : null,
    fields, event_timestamp_utc: eventTs,
    version_ts: resourceUpdatedAt || eventTs,  // ordering key for snapshot advancement
  };
}

/** Field-level diff between two flat snapshots over `fields`. */
function diffSnapshots(prev, next) {
  const changed = []; const previous = {}; const updated = {};
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) { changed.push(k); previous[k] = prev[k] ?? null; updated[k] = next[k] ?? null; }
  }
  return { changed_fields: changed.sort(), previous_values: previous, updated_values: updated };
}

module.exports = { EXTRACTORS, CATEGORIES, CATEGORY_STATUS, ACTOR_TYPES, TOPICS, normalizeWebhook, diffSnapshots, numericId };
