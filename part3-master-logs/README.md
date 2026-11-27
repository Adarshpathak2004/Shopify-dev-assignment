# Part 3 — Centralized Master Logs (Store Activity & Audit Log)

Working proof-of-concept + production architecture for a multi-store Shopify activity and audit log system.  
**Admin GraphQL API version:** `2026-04` (env `SHOPIFY_API_VERSION`) · **Language:** Node.js 20+ (CommonJS), Express.js, vanilla JS dashboard · **Storage:** SQLite (`better-sqlite3`) for zero-infra prototype; PostgreSQL schema & scaling design in [`docs/architecture.md`](./docs/architecture.md).

**Honesty note:** All ingestion, HMAC verification, deduplication, snapshot diffing, out-of-order handling, mocked Events API attribution enrichment, Git/CI deployment tracking, DLQ retry/requeue, tenant isolation, CSV export, and the dashboard UI are verified locally (16/16 automated tests + live local dashboard; screenshots in [`../README.md#screenshots`](../README.md#screenshots)). **Implemented, not verified against a live store:** live OAuth callback exchange, live `webhookSubscriptionCreate` (including `discounts/create|update|delete` topic names on `2026-04`, marked unverified), and live Admin `events` API responses.

## Required Scopes (Least Privilege)
`read_products`, `read_themes`, `read_discounts`, `read_content` — see [`docs/event-sources.md`](./docs/event-sources.md) for the full category coverage matrix (Implemented vs Proposed vs Not observable). `read_orders` and `read_customers` are **not** requested.

## Setup & Run

```bash
cd part3-master-logs
npm ci
cp .env.example .env      # fill in secrets (openssl rand -base64 32 for ENCRYPTION_KEY)
npm run migrate           # applies db/migrations/001_init.sql
DEMO_PASSWORD=DemoPass123! npm run seed   # creates demo stores, clearly-labelled simulated events, and demo users
npm start                 # serves API + dashboard at http://localhost:3002
```

Default seeded dashboard users (from `npm run seed`, set `DEMO_PASSWORD` or use the generated password printed once):
- Admin (all stores, CSV export, DLQ): `admin@demo.example`
- Viewer (single store — demonstrates tenant isolation): `viewer-alpha@demo.example`

## Testing

No demo video is provided. Use the automated test suite and the reproducible step-by-step walkthrough below to verify the full flow end-to-end.

### Automated Tests & Scripts
```bash
npm test                  # 16 unit + integration tests (HMAC, AES-256-GCM, IST, CSV, diffs, DLQ, tenant isolation)
npm run lint              # ESLint across src/, tests/, scripts/
npm run backfill          # backfills product/collection snapshots for connected stores
npm run poll              # runs one Admin GraphQL events poll cycle + attribution enrichment
npm run dlq               # lists or requeues dead-letter jobs
npm run purge             # enforces retention policy (RETENTION_MONTHS / RAW_PAYLOAD_RETENTION_DAYS)
node scripts/create-user.js <email> <password> <admin|viewer> <storeId,...>
```

### Step-by-Step Test Walkthrough (Event → Webhook → Dashboard in IST → Detail Diff View)
1. **Boot & seed the server** (see Setup & Run above). Confirm output shows `seeded 12 SIMULATED activities` and `master-logs listening` on port `3002`.
2. **Send signed webhooks** in a second terminal (exercises the exact raw-body HMAC-SHA256 + `timingSafeEqual` + `UNIQUE(store_id, delivery_id)` dedupe + durable queue path):
   ```bash
   cd part3-master-logs
   node scripts/send-test-webhook.js product-update --shop demo-alpha.myshopify.com
   node scripts/send-test-webhook.js deployment --shop demo-alpha.myshopify.com
   ```
   Expected output:
   ```text
   200 {"received":true,"status":"queued"}
   202 {"received":true,"status":"queued"}
   ```
3. **Inspect the Master Dashboard in IST (`Asia/Kolkata`):** Open `http://localhost:3002`, sign in as `admin@demo.example` / `DemoPass123!`, and verify summary cards, 24h sparkline, IST timestamps, `"Unknown / not supplied by event source"` highlight, and `Simulated` badges ([`../docs/screenshots/Part-3/p3-01.png`](../docs/screenshots/Part-3/p3-01.png)).
4. **Inspect Before/After diff & first-event handling:**
   - Filter by `linen` and click **`Product "Linen Shirt - Summer" updated (published_at, status, title)`** to open the detail drawer with the red/green field-level diff (`status: active → draft`, `title: Linen Shirt → Linen Shirt - Summer`), Events API attribution note, and UTC/IST + ingest delay ([`../docs/screenshots/Part-3/p3-02.png`](../docs/screenshots/Part-3/p3-02.png)).
   - Click a first-time update row to confirm **`Previous values unavailable (no prior snapshot).`** ([`../docs/screenshots/Part-3/p3-03.png`](../docs/screenshots/Part-3/p3-03.png)).
5. **Verify tenant isolation:** Sign out and sign in as `viewer-alpha@demo.example` / `DemoPass123!` — only `Demo Alpha` appears (`All accessible stores (1)`, Store Beta hidden) and `Export CSV` is hidden ([`../docs/screenshots/Part-3/p3-04.png`](../docs/screenshots/Part-3/p3-04.png)).

## Key Design Principles
- **Honest actor attribution:** Shopify webhooks carry no staff user identity. Unattributed events display **"Unknown / not supplied by event source"**. Events API enrichment sets `app` (with `appTitle`) or `staff_or_collaborator (unnamed)` — never guesses or fabricates staff names.
- **Snapshot-based before/after diffs:** Webhooks carry only the new state. Field-level diffs are computed against `resource_snapshots`. The first event for a resource displays **"Previous values unavailable (no prior snapshot)"**. Out-of-order deliveries (`updated_at` older than snapshot) are flagged `is_out_of_order = true` without regressing the snapshot.
- **UTC storage, IST display:** All timestamps are stored as UTC ISO-8601 and formatted in **IST (`Asia/Kolkata`)** in the dashboard and CSV export.
- **Security:** AES-256-GCM encrypted store tokens at rest, raw-body HMAC-SHA256 (`timingSafeEqual`), JWT + `user_store_access` tenant isolation on every query, CSV formula-injection neutralization, redacted logging, and compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`).

## Documentation Index
- [`docs/architecture.md`](./docs/architecture.md) — Mermaid diagram, all 7 walkthrough questions, platform limitations, Verified vs Assumed vs Proposed
- [`docs/architecture-diagram.mmd`](./docs/architecture-diagram.mmd) — Standalone Mermaid diagram source
- [`docs/event-sources.md`](./docs/event-sources.md) — Category coverage matrix, webhook topics, scopes
- [`docs/api.md`](./docs/api.md) — Complete REST & SSE endpoint reference with curl examples
- [`docs/sample-payloads/`](./docs/sample-payloads/) — Redacted sample webhook & Events API payloads

## Production Roadmap
1. Swap SQLite for **PostgreSQL** with monthly time-partitioned `activities` and read replicas.
2. Replace `DbQueue` behind the existing queue interface with **BullMQ (Redis)** or **SQS**, and optionally ingest Shopify webhooks via **EventBridge / Pub-Sub**.
3. Add **OpenSearch** (or Postgres `pg_trgm`) for large-scale search and **S3/GCS** cold archive before hot retention purge.
4. Add SSO/OIDC for dashboard users, per-store rate-limit budgets for Events API polling, and Slack/PagerDuty alert routing for high-risk events.
5. Upgrade `zod` from `3.x` to `4.x` (resolves `npm audit` advisory `GHSA-mrhx-c7xc-m3w5`, currently mitigated by `10kb`–`50kb` request body limits).
