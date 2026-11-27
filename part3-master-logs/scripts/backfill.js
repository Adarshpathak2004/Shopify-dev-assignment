#!/usr/bin/env node
/** Seed snapshots from live Shopify state: node scripts/backfill.js <shop.myshopify.com> */
const { boot } = require('./_boot');
const { backfillStore } = require('../src/services/backfill');
(async () => {
  const c = boot();
  const store = c.stores.byDomain(process.argv[2] || '');
  if (!store) { console.error('Unknown store domain. Connect it first.'); process.exit(1); }
  console.log(await backfillStore({ db: c.db, store, graphql: await c.stores.graphqlFor(store) }));
})().catch((e) => { console.error(e.message); process.exit(1); });

