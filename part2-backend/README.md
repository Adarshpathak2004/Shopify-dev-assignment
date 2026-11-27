# Part 2 — Backend, GraphQL & Shopify Admin API (Node.js + Express)

**Admin GraphQL API version:** `2026-04` (env `SHOPIFY_API_VERSION`) · **Language:** plain JavaScript (CommonJS), Node ≥ 20 — chosen for both backends to keep zero build step and make the live walkthrough easy to follow; validation is runtime (zod) either way, so TypeScript would add types but not safety at the HTTP boundary.
**Status:** 18/18 automated tests pass, ESLint clean, and **live-verified against a Shopify development store (`2026-04`)** for client-credentials auth, `GET /api/products`, `POST /api/products`, `PUT /api/products/:id`, and `409 CHANGE_FROM_QUANTITY_STALE`. Screenshots: [`../README.md#screenshots`](../README.md#screenshots).

## Authentication (which one I use & how to set up)
Since 1 Jan 2026 new legacy custom apps (static `shpat_` tokens) can't be created; apps live in the **Dev Dashboard**. `src/services/shopifyAuth.js` supports:
1. **Client credentials grant** (primary): `POST https://{shop}/admin/oauth/access_token` `{grant_type:"client_credentials", client_id, client_secret}`; token cached in memory, **refreshed 5 min before the 24 h expiry**, **single-flight** (concurrent callers share one request), and the client retries once on `401` after invalidating the cache.
2. `SHOPIFY_ACCESS_TOKEN` fallback for an already-existing static token.

**Setup:** Dev Dashboard → *Create app* → configure the access scopes below → *Release a version* → install the app on your development store (client-credentials only works for stores owned by the same org as the app) → copy Client ID / Secret into `.env`. The same client secret verifies webhook HMACs.

## Scopes (least privilege)
| Scope | Why |
|---|---|
| `read_products` | `products`, `product` queries, variants |
| `write_products` | `productCreate/Update/Delete`, `productVariantsBulkCreate/Update`, `inventoryItemUpdate` (tracked/SKU) |
| `read_inventory` | `inventoryItem.inventoryLevel` read (needed for compare-and-swap) |
| `write_inventory` | `inventoryActivate`, `inventorySetQuantities`, `inventoryAdjustQuantities` |
| `read_locations` | `locations` query for the default location |
`products/update` webhooks need only `read_products`. Nothing else is requested.

## Install / run / test
```bash
cd part2-backend
npm install
cp .env.example .env      # fill in placeholders; never commit .env
npm start                 # fails fast naming any invalid env var (values never printed)
npm test                  # node:test, no network
npm run lint
```
SQLite (`better-sqlite3`) was chosen for the webhook ledger: embedded, transactional, a real `UNIQUE` constraint for dedupe, no infra. In production use Postgres (same schema).

## Endpoints
All `/api/products*` need `Authorization: Bearer $API_BEARER_TOKEN` (or `x-api-key`) so the service is not an open admin proxy. Webhook route uses HMAC instead. Error shape everywhere: `{ "error": { "code", "message", "details" } }`.

| Method & path | Purpose | Success |
|---|---|---|
| `GET /api/products` | `products` query: `first/after`, `last/before`, `limit` (≤100, default 20), `status`, `q`, `vendor`, `productType`, `tag` | 200 `{data[], pageInfo{hasNextPage,hasPreviousPage,startCursor,endCursor}, limit, cached}` |
| `GET /api/products/:id` | one product | 200 |
| `POST /api/products` | create product + variants + inventory | 201 |
| `PUT /api/products/:id` | update fields, status, variant prices, inventory | 200 |
| `POST /api/webhooks/products-update` | Shopify webhook | 200 (also on duplicates) |
| `POST /api/admin/dead-letter/:id/requeue` | requeue a dead-lettered job | 200/404 |
| `GET /health` | liveness | 200 |

Status codes: 400 validation · 401 bad key/HMAC · 403 webhook from other shop · 404 not found · 409 stale inventory (`CHANGE_FROM_QUANTITY_STALE`) · 422 Shopify `userErrors` · 429 rate-limited (local or Shopify) · 502/503 upstream.

**Examples** (also in `postman/`: collection, environment, `requests.http`)
```bash
curl -H "Authorization: Bearer $T" "localhost:3001/api/products?first=20&status=ACTIVE"
# {"data":[{"id":"gid://shopify/Product/1","title":"…","status":"ACTIVE","vendor":"…","variants":[{"price":"19.99",…}]}],
#  "pageInfo":{"hasNextPage":true,"endCursor":"eyJ…"},"limit":20,"cached":false}

curl -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' localhost:3001/api/products -d '{
 "title":"Demo T-Shirt","description":"Soft tee","vendor":"Acme","productType":"Apparel","tags":["demo"],"status":"DRAFT",
 "options":[{"name":"Size","values":["S","M"]}],
 "variants":[{"options":["S"],"sku":"TS-S","price":"19.99","tracked":true,"inventoryQuantity":10},
             {"options":["M"],"sku":"TS-M","price":"19.99","tracked":true,"inventoryQuantity":5}]}'

curl -X PUT -H "Authorization: Bearer $T" -H 'Content-Type: application/json' localhost:3001/api/products/1234567890 -d '{
 "status":"ACTIVE","variants":[{"id":"9876543210","price":"21.50"}],
 "inventory":[{"variantId":"9876543210","quantity":40,"expectedQuantity":10}]}'
# stale -> 409 {"error":{"code":"CONFLICT","message":"Inventory changed since it was last read (CHANGE_FROM_QUANTITY_STALE)","details":{"currentQuantity":12,…}}}
```
Inventory row semantics: `quantity` = absolute **set**; `delta` = relative **adjust**. `expectedQuantity`: number → compare-and-swap, `null` → explicit opt-out of the check, omitted → server reads the current level and uses it (retrying on stale).

## Architecture
```
routes → middleware(auth, zod validation) → services → graphql documents → ShopifyClient → ShopifyAuth
                                             └─ InventoryService (+ inventoryPayloads: pure builders)
webhook route (express.raw) → WebhookService.ingest → SQLite webhook_events(UNIQUE) + jobs → worker → product_state
```
- `src/graphql/{products,inventory,idempotent}.js` hold **every** query/mutation: `products`, `product`, `productVariant`, `locations`, `inventoryItem{inventoryLevel}`, `productCreate`, `productUpdate`, `productDelete` (rollback only), `productVariantsBulkCreate`, `productVariantsBulkUpdate`, `inventoryItemUpdate`, `inventoryActivate`, `inventorySetQuantities`, `inventoryAdjustQuantities`.
- **Create flow:** `productCreate` (with `productOptions`) → Shopify auto-creates **one** variant (Default Title / first option combo). Requested variants that match it are **updated** (`productVariantsBulkUpdate`), the rest **created** (`productVariantsBulkCreate`, `strategy: REMOVE_STANDALONE_VARIANT`) → read `locations` (or request `locationId`) → `inventoryActivate` if the item has no level there → `inventorySetQuantities`. If a later step fails the product is deleted (best effort) and the error reports `details.createdProductId`, `failedStep`, `rolledBack`.
- **Resilience (`shopifyClient.js`):** timeout (AbortSignal), 429 + `Retry-After`, `THROTTLED` → wait `(requestedQueryCost − currentlyAvailable)/restoreRate`, 5xx/network → exponential backoff with full jitter, max retries, 401 re-auth once. **Non-idempotent mutations (create/update) are only retried when Shopify certainly did not process them** (429/THROTTLED) to avoid duplicate products; queries and `@idempotent` inventory mutations retry on network errors too.
- **List cost control:** `variants(first: N)` is derived from page size so `limit + limit·N ≤ ~800` (< Shopify's 1000-point single-query cap). `variantsTruncated` flags products with more variants — use `GET /api/products/:id` (first 100).
- **Cache:** 30 s TTL for list reads, cleared on any write and on processed webhooks.
- **Security:** helmet, CORS allow-list, JSON body limit 100 kb, rate limit on `/api/*`, constant-time key comparison, redacting logger (`src/utils/logger.js`, tested).

## Webhook `POST /api/webhooks/products-update`
1. `express.raw` mounted **only** on this router, registered **before** `express.json()`.
2. HMAC: base64 HMAC-SHA256(raw body, client secret) vs `X-Shopify-Hmac-Sha256`, `crypto.timingSafeEqual` (length checked first) → 401.
3. zod validates headers (`X-Shopify-Topic`, `-Shop-Domain` (must equal configured shop → else 403), `-Webhook-Id`, `-Event-Id`, `-Api-Version`) and payload (`id`, `updated_at`; others passthrough).
4. Dedupe: `INSERT OR IGNORE` into `webhook_events` with `UNIQUE(event_id)` (`X-Shopify-Event-Id`, fallback `Webhook-Id`) in the same transaction as the job row → duplicate returns **200** with no new business record.
5. Return 200 immediately; worker (`jobs` table: attempts, `next_run_at`, backoff, **dead-letter** after 5 failures + requeue endpoint) updates `product_state`, **ignoring stale events** (`updated_at` ≤ stored).

**Local testing:** `npm start`, then `node scripts/send-test-webhook.js` (signs with your secret; `--event-id X` twice to see the duplicate, `--tamper` to see 401, `--updated-at` older to see stale handling). Real delivery: `shopify app dev` / `shopify.app.toml` with
```toml
[[webhooks.subscriptions]]
topics = ["products/update"]
uri = "https://<tunnel>/api/webhooks/products-update"
```
or subscribe in the Dev Dashboard, with a tunnel (ngrok/cloudflared) to port 3001.

## Inventory model & API-version-specific decisions (2026-04)
**Product → Variant → InventoryItem → InventoryLevel (at a Location).** Stock is never edited through product/variant fields; every change names an `inventoryItemId` + `locationId`.
- `inventorySetQuantities`: each row requires **`changeFromQuantity`** (compare-and-swap; number, or explicit `null` to opt out). `compareQuantity`/`ignoreCompareQuantity` were **removed** — the builder (`inventoryPayloads.js`) throws if it's omitted and never emits the old fields.
- **`@idempotent(key: …)`** is required on inventory mutations from 2026-04 (`inventoryActivate`, `inventoryAdjustQuantities`, `inventorySetQuantities`, …). A fresh UUID is generated per logical operation and reused across network retries. *Doc examples show both field-level and operation-level placement; placement is a single switch in `src/graphql/idempotent.js` (`IDEMPOTENT_PLACEMENT=field|operation`) — verify on your store and flip if Shopify rejects one.*
- `CHANGE_FROM_QUANTITY_STALE` → re-read quantity → **409** with `currentQuantity` (caller supplied a number) or automatic retry (server-read mode).
- **Set vs adjust:** use *set* when you are the source of truth (ERP sync, stocktake); use *adjust* (`delta`) when others (orders, warehouse) also change the level so concurrent decrements don't overwrite each other.
- `productCreate` + `productOptions`, `productVariantsBulk*` replace the removed `variants` field on `productInput`/`productVariantCreate` family.
Docs used: https://shopify.dev/docs/api/admin-graphql/latest/mutations/inventorySetQuantities · …/inventoryAdjustQuantities · …/productCreate · …/productVariantsBulkCreate · https://shopify.dev/docs/apps/build/webhooks · https://shopify.dev/docs/api/usage/rate-limits · https://shopify.dev/changelog (2026-04 inventory idempotency). *(Looked up by web search during authoring; re-verify against the live docs before the walkthrough.)*

## Bonuses
Implemented: product search with filters + cursor pagination, short-TTL read cache with invalidation, retry queue + dead-letter table. **Documented design only:** Bulk Operations (`bulkOperationRunQuery`/`bulkOperationRunMutation` + `bulk_operations/finish` webhook) for imports/exports, scheduled inventory sync via `inventorySetQuantities` batches (≤250 rows).

## Verified vs assumed vs proposed
| Verified (live dev store + automated tests) | Implemented, not verified against a live store | Proposed |
|---|---|---|
| Client-credentials auth (`x-www-form-urlencoded`), `GET /api/products`, `POST /api/products` (w/ variants + `@idempotent` inventory), `PUT /api/products/:id`, `409 CHANGE_FROM_QUANTITY_STALE`; local HMAC/dedupe/stale/DLQ/validation/retry/backoff/throttle (18/18 tests) | Live Shopify webhook delivery over a public tunnel, `inventoryAdjustQuantities` live call | Bulk ops, Postgres, queue broker |

## Known limitations
Single shop only; variant option editing (rename/add options) on PUT not supported; product media not handled; `description` input is escaped plain text (use `descriptionHtml` for HTML); `npm audit` flags `zod <4.6.6` (`GHSA-mrhx-c7xc-m3w5`, requires breaking `zod@4` upgrade — mitigated by the `100kb` JSON body limit).

