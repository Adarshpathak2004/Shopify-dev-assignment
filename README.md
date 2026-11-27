# Shopify Technical Assignment Submission

Complete 3-part Shopify engineering submission covering: (1) a reusable Online Store 2.0 multipurpose listing theme section, (2) a Node.js + Express + Admin GraphQL (`2026-04`) Product & Inventory API with HMAC-verified webhooks, and (3) a multi-store Centralized Master Logs & Audit Dashboard proof-of-concept with production architecture.

## Parts & Deliverables

| Part | Path | Summary |
|---|---|---|
| **Part 1 — Theme & Frontend** | [`part1-theme/README.md`](./part1-theme/README.md) | Reusable multipurpose listing Liquid section (Products, Collections, Blog articles, Pages), 5 snippets, scoped CSS/JS, [`metafield-definitions.md`](./part1-theme/config/metafield-definitions.md), `index.json.example` |
| **Part 2 — Product & Inventory API** | [`part2-backend/README.md`](./part2-backend/README.md) | Express + Admin GraphQL (`2026-04`) API (`GET/POST/PUT /api/products`), client-credentials auth, 2026-04 inventory (`changeFromQuantity` + `@idempotent`), HMAC-verified `products/update` webhook + idempotency + DLQ, Postman collection |
| **Part 3 — Centralized Master Logs** | [`part3-master-logs/README.md`](./part3-master-logs/README.md) | Multi-store activity & audit log MVP: OAuth + AES-256-GCM tokens, Shopify + Git/CI + internal audit ingestion, snapshot diffs, Events API enrichment, durable queue/DLQ, tenant-isolated REST/SSE/CSV APIs, vanilla JS dashboard (IST), [`architecture.md`](./part3-master-logs/docs/architecture.md), [`api.md`](./part3-master-logs/docs/api.md), [`event-sources.md`](./part3-master-logs/docs/event-sources.md) |

## Quick Start

- **Part 1 (Theme):** Copy `part1-theme/{sections,snippets,assets}` into an Online Store 2.0 theme, create metafields per [`part1-theme/config/metafield-definitions.md`](./part1-theme/config/metafield-definitions.md), and add **Multipurpose listing** in the Theme Editor.
- **Part 2 (Product API):**
  ```bash
  cd part2-backend && npm ci && cp .env.example .env
  npm test && npm run lint && npm start
  ```
- **Part 3 (Master Logs):**
  ```bash
  cd part3-master-logs && npm ci && cp .env.example .env
  npm run migrate && DEMO_PASSWORD=DemoPass123! npm run seed
  npm test && npm run lint && npm start   # Dashboard at http://localhost:3002
  ```

## API Version & Required Scopes

- **Admin GraphQL API Version:** `2026-04` (configurable via `SHOPIFY_API_VERSION` in both backends).
- **Part 2 Scopes (least privilege):** `read_products`, `write_products`, `read_inventory`, `write_inventory`, `read_locations`.
- **Part 3 Scopes (least privilege):** `read_products`, `read_themes`, `read_discounts`, `read_content` (`read_orders` and `read_customers` are **not** requested).
- **Runtime & Auth:** Node.js ≥ 20 LTS, Express.js, CommonJS JavaScript (zero build step, `zod` runtime validation). Part 2 uses the post–1 Jan 2026 Dev Dashboard **client-credentials grant** (24h cached token, proactive refresh, single-flight, optional static token fallback); Part 3 uses the **OAuth authorization-code install flow** with **AES-256-GCM** encrypted token storage.

## Repository Structure

```text
shopify-assignment/
├─ README.md                       Top-level index, quick start, scopes, screenshots, limitations
├─ LICENSE                         MIT License
├─ part1-theme/                    Liquid section, 5 snippets, CSS, JS, metafields, README
├─ part2-backend/                  Express + GraphQL 2026-04 Product/Inventory API + tests + Postman
├─ part3-master-logs/              Centralized Master Logs backend, migrations, dashboard, docs, tests
└─ docs/screenshots/               Real screenshots (Part-1/, Part-2/, Part-3/)
```

## Screenshots

All 12 screenshots below are real captures from the Shopify development store (Horizon OS 2.0 theme) and the running Part 2 (`:3001`) and Part 3 (`:3002`) services.

### Part 1 — Shopify Theme
- **Desktop Products slider** (4 cards/row, compare-at price only when present, Prev disabled at start): [`docs/screenshots/Part-1/p1-01.png`](./docs/screenshots/Part-1/p1-01.png)
- **Two independent instances & Collections metafield** (Products + Collections with `custom.subtitle` `"Spring arrivals"` and `placeholder_svg_tag` fallback): [`docs/screenshots/Part-1/p1-02-07.png`](./docs/screenshots/Part-1/p1-02-07.png)
- **320px mobile horizontal swipe** (1.25-card peek swipe, zero page-level horizontal overflow): [`docs/screenshots/Part-1/p1-05.png`](./docs/screenshots/Part-1/p1-05.png)
- **End-of-slider disabled arrow state** (Prev active, Next disabled): [`docs/screenshots/Part-1/p1-06.png`](./docs/screenshots/Part-1/p1-06.png)

### Part 2 — Product & Inventory API
- **`GET /api/products` live response** (`2026-04`, status filter, variants, prices, `inventoryItemId`): [`docs/screenshots/Part-2/p2-01.png`](./docs/screenshots/Part-2/p2-01.png)
- **`PUT /api/products/:id` live update** (`200 OK`, Helmet/RateLimit headers, `inventorySetQuantities` `15 -> 18` at explicit location): [`docs/screenshots/Part-2/p2-02.png`](./docs/screenshots/Part-2/p2-02.png)
- **Stale inventory `409 Conflict`** (`CHANGE_FROM_QUANTITY_STALE`, re-read `currentQuantity: 18`): [`docs/screenshots/Part-2/p2-03.png`](./docs/screenshots/Part-2/p2-03.png)
- **Signed webhook receiver** (`200` accepted/deduplicated, `401` on tampered HMAC): [`docs/screenshots/Part-2/p2-04.png`](./docs/screenshots/Part-2/p2-04.png)

### Part 3 — Centralized Master Logs
- **Admin dashboard overview in IST** (summary cards, 24h sparkline, IST timestamps, `"Unknown / not supplied by event source"`, `Simulated` badges): [`docs/screenshots/Part-3/p3-01.png`](./docs/screenshots/Part-3/p3-01.png)
- **Activity detail drawer with field-level diff** (red/green Previous vs Updated diff, Events API attribution note, UTC/IST + ingest delay): [`docs/screenshots/Part-3/p3-02.png`](./docs/screenshots/Part-3/p3-02.png)
- **First-event handling** (`"Previous values unavailable (no prior snapshot)."`): [`docs/screenshots/Part-3/p3-03.png`](./docs/screenshots/Part-3/p3-03.png)
- **Multi-tenant isolation & RBAC** (`viewer-alpha@demo.example` restricted to Store Alpha only, `Export CSV` hidden, `Out of order` and `staff_or_collaborator (unnamed)` labels): [`docs/screenshots/Part-3/p3-04.png`](./docs/screenshots/Part-3/p3-04.png)

## Known Limitations / Not Verified Against a Live Store

- **No demo video recording:** No demo video is provided; it is replaced by the reproducible step-by-step test walkthrough in [`part3-master-logs/README.md`](./part3-master-logs/README.md#testing), the 12 screenshots above, and automated/CLI test scripts (`npm test`, `npm run webhook:test`).
- **Part 1:** Live-verified on a Shopify development store (Horizon OS 2.0 theme) for Products, Collections, two independent instances, 320px mobile swipe, disabled arrows, `custom.subtitle` metafield, and SVG placeholder. `shopify theme check` CLI was not installed in the authoring environment; separate screenshots for Blog articles, Pages, 768px tablet-only, and Admin Custom Data were not captured.
- **Part 2:** Live-verified against a Shopify development store (`2026-04`) for client-credentials auth, `GET /api/products`, `POST /api/products`, `PUT /api/products/:id`, and `409 CHANGE_FROM_QUANTITY_STALE`; webhook receiver verified locally via `scripts/send-test-webhook.js` (not via a public live tunnel).
- **Part 3:** Ingestion, HMAC verification, deduplication, snapshot diffing, out-of-order protection, mocked Events API attribution, Git/CI deployment webhook, DLQ, tenant isolation, CSV export, and dashboard UI are verified locally (16/16 automated tests + live local dashboard). Live Shopify OAuth callback, live `webhookSubscriptionCreate` (including `discounts/*` topic names on `2026-04`), and live Admin `events` API responses are **implemented, not verified against a live store**.
- **Dependency audit (`npm audit`):** Both backends use `zod@^3.23.8`, which has 1 high-severity advisory (`GHSA-mrhx-c7xc-m3w5`, memory exhaustion on oversized constrained collections; fix requires breaking upgrade to `zod@4.x` via `--force`). Mitigated by strict Express request body size caps (`10kb`–`100kb`).
