const { BACKFILL } = require('../connectors/shopifyApi');
const { EXTRACTORS, numericId } = require('../normalizers');
const { toUtcIso } = require('../utils/time');

/** Convert GraphQL nodes into the webhook payload shape so snapshots compare 1:1 with later webhooks. */
const MAPPERS = {
  product: (n) => ({ id: n.id, title: n.title, status: n.status, vendor: n.vendor, product_type: n.productType, handle: n.handle, tags: n.tags, published_at: n.publishedAt,
    body_html: n.descriptionHtml, updated_at: n.updatedAt, variants: (n.variants?.nodes || []).map((v) => ({ id: v.id, price: v.price, compare_at_price: v.compareAtPrice })) }),
  collection: (n) => ({ id: n.id, title: n.title, handle: n.handle, sort_order: n.sortOrder, body_html: n.descriptionHtml, updated_at: n.updatedAt }),
  theme: (n) => ({ id: n.id, name: n.name, role: n.role, updated_at: n.updatedAt }),
  discount: (n) => ({ id: n.id, title: n.discount?.title, status: n.discount?.status, updated_at: n.discount?.updatedAt }),
};
const LISTS = { product: 'products', collection: 'collections', theme: 'themes', discount: 'discountNodes' };

/** Seed resource_snapshots from current Shopify state so the FIRST webhook can already show a diff. */
async function backfillStore({ db, store, graphql, now = () => new Date(), maxPages = 10 }) {
  const counts = {};
  const upsert = db.prepare(`INSERT INTO resource_snapshots (store_id,resource_type,resource_id,snapshot,version_ts,deleted,updated_at) VALUES (?,?,?,?,?,0,?)
    ON CONFLICT(store_id,resource_type,resource_id) DO NOTHING`); // never overwrite a snapshot a newer webhook already wrote
  for (const type of Object.keys(BACKFILL)) {
    counts[type] = 0;
    let after = null;
    try {
      for (let page = 0; page < maxPages; page++) {
        const d = await graphql(BACKFILL[type], { first: 50, after });
        const conn = d[LISTS[type]];
        for (const node of conn.nodes) {
          const payload = MAPPERS[type](node);
          const fields = Object.fromEntries(Object.entries(EXTRACTORS[type](payload)).filter(([, v]) => v !== undefined));
          upsert.run(store.id, type, numericId(node.id), JSON.stringify(fields), toUtcIso(payload.updated_at) || now().toISOString(), now().toISOString());
          counts[type]++;
        }
        if (!conn.pageInfo.hasNextPage) break;
        after = conn.pageInfo.endCursor;
      }
    } catch (e) { counts[type] = `error: ${e.message}`; }
  }
  return counts;
}

module.exports = { backfillStore, MAPPERS };

