# Part 3 — Centralized Master Logs Architecture Walkthrough

This document explains the architecture of the Centralized Master Logs proof-of-concept (`part3-master-logs/`) and its production design. **Accuracy and transparency take priority over claiming 100% coverage.**

## System Architecture Diagram

*(Standalone Mermaid source: [`architecture-diagram.mmd`](./architecture-diagram.mmd))*

```mermaid
flowchart LR
  subgraph L1["1. Connected Stores & External Sources"]
    S1["Shopify Store A..N\n(Admin / Apps / Storefront)"]
    CI["GitHub / GitLab / CI\n(Theme Deployments)"]
    P2["Custom App / Part 2 API\n(Instrumented Calls)"]
  end

  subgraph L2["2. Event Ingestion (Stateless HTTP + Poller)"]
    WH["POST /api/webhooks/shopify\nRaw-body HMAC + Dedupe"]
    DEP["POST /api/webhooks/deployments\nHMAC X-Hub-Signature-256"]
    INT["POST /api/internal/audit\nBearer Token"]
    POLL["Admin GraphQL Events Poller\n(Watermark per store)"]
    OAUTH["OAuth Install / Callback\nAES-256-GCM Token Encrypt"]
  end

  subgraph L3["3. Queue / Async Processing"]
    Q["Durable Queue (jobs table)\n(Prod: BullMQ / SQS / Pub-Sub)"]
    DLQ["Dead-Letter State\n(Max 5 retries + Backoff + Requeue)"]
  end

  subgraph L4["4. Processing Service"]
    NORM["Normalizer & Field Diff\n(Snapshot Compare + Out-of-Order Guard)"]
    ATTR["Actor Attribution Enricher\n(Subject + Time-Window Match)"]
    ALRT["High-Risk & Deploy-Window Flagger\n(Optional Slack Alert)"]
  end

  subgraph L5["5. Central Database (UTC Storage)"]
    DB[("SQLite Prototype / Postgres Prod\nstores, webhook_deliveries,\nactivities, resource_snapshots,\nshopify_events, actors,\ndashboard_users, user_store_access")]
  end

  subgraph L6["6. Dashboard & APIs (IST Display)"]
    API["Tenant-Isolated REST APIs\n/api/activities, /summary, /export, /stream"]
    UI["Audit Dashboard UI\n(IST · Diff Drawer · SSE · CSV)"]
  end

  S1 -->|"HTTPS Webhooks\n(products, collections, discounts, themes)"| WH
  S1 -->|"Admin GraphQL events query"| POLL
  S1 <-->|"OAuth Auth Code Flow"| OAUTH
  CI -->|"Signed CI Webhook"| DEP
  P2 -->|"Audit Record"| INT

  WH -->|"Persist delivery + Fast 200"| Q
  DEP -->|"Persist delivery + Fast 200"| Q
  Q -->|"Worker claim"| NORM
  Q -->|"Exhausted retries"| DLQ
  DLQ -.->|"Manual requeue"| Q

  NORM --> ATTR
  POLL -->|"Buffer shopify_events"| ATTR
  INT --> ALRT
  ATTR --> ALRT
  ALRT --> DB
  OAUTH --> DB
  NORM <-->|"Read/Write snapshots"| DB

  DB --> API
  API -->|"JWT + user_store_access"| UI
```

---

## 1. How to onboard, authenticate and disconnect multiple stores securely?

- **Onboarding (two supported paths):**
  1. **OAuth Authorization-Code Install Flow (primary for multi-store):** `GET /auth/install?shop={domain}` generates a cryptographically random `state` nonce persisted in `oauth_states` (short TTL) and redirects to Shopify's OAuth authorize URL requesting least-privilege scopes (`read_products,read_themes,read_discounts,read_content`). On `GET /auth/callback`, the server verifies `state` (single-use), validates the Shopify query `hmac` using `crypto.timingSafeEqual`, exchanges `code` for an offline access token, encrypts the token with **AES-256-GCM** (`ENCRYPTION_KEY`, random 12-byte IV per encryption), registers webhook subscriptions via `webhookSubscriptionCreate`, and runs an initial snapshot backfill.
  2. **Manual / Client-Credentials Connect (dev/test stores):** Admin users can call `POST /api/stores/connect` with a token or Dev Dashboard `client_id` + `client_secret` (exchanged via `grant_type=client_credentials` and auto-refreshed before the 24h expiry).
- **Secrets at rest & in transit:** `stores.access_token_encrypted` stores `iv.authTag.ciphertext` (base64). `GET /api/stores` never selects the token column. Logger redaction strips tokens, secrets, HMACs, and emails before output.
- **Disconnecting a store:**
  - **Admin-initiated (`POST /api/stores/:id/disconnect`):** Deletes our webhook subscriptions via `webhookSubscriptionDelete` (best-effort), wipes `access_token_encrypted = NULL`, sets `installation_status = 'disconnected'` and `disconnected_at`, and **retains historical audit logs** for compliance.
  - **Merchant-initiated (`app/uninstalled` webhook):** Immediately wipes the encrypted token and marks the store `uninstalled` while preserving audit history.
  - **Privacy erasure (`shop/redact` webhook):** Purges all store activities, snapshots, buffered events, actors, and raw payloads.

---

## 2. How to verify, deduplicate and process webhook deliveries?

1. **Raw-body HMAC verification:** `express.raw({ type: 'application/json' })` is mounted **only** on `/api/webhooks/*` before any JSON parser. `X-Shopify-Hmac-Sha256` is verified against the base64 HMAC-SHA256 of the exact raw bytes using `SHOPIFY_CLIENT_SECRET` and `crypto.timingSafeEqual` (rejects with `401` on mismatch). Deployment webhooks verify `X-Hub-Signature-256` (`sha256=<hex>`) with `DEPLOYMENT_WEBHOOK_SECRET`.
2. **Store resolution & validation:** Resolves the store by `X-Shopify-Shop-Domain` and requires `X-Shopify-Topic` plus `X-Shopify-Event-Id` (fallback `X-Shopify-Webhook-Id`).
3. **Database-enforced deduplication:** Inserts into `webhook_deliveries` with `UNIQUE(store_id, delivery_id)` (`INSERT OR IGNORE`). Duplicate retries from Shopify return `200 { status: "duplicate" }` immediately without creating a duplicate job or activity. `activities` also enforces `UNIQUE(store_id, source_event_id)` as a second defense.
4. **Fast 2xx + durable async queue:** The HTTP handler persists the delivery, enqueues a `process_delivery` job in the `jobs` table, and returns `200` within milliseconds (well under Shopify's 5-second timeout).
5. **Retry, backoff & dead-letter queue (DLQ):** Workers claim due jobs atomically. Failures retry with exponential backoff (`min(5m, 2s * 2^attempts)`) up to `max_attempts = 5`, then move to `status = 'dead'` (`dead_at` recorded). Operators inspect via `GET /api/admin/jobs/dead` or `npm run dlq` and requeue via `POST /api/admin/jobs/:id/requeue`.

---

## 3. How to handle late/out-of-order events?

- **Separate timestamps:** Every activity stores `event_timestamp_utc` (from `X-Shopify-Triggered-At` or payload `updated_at`), `received_at_utc`, and `processed_at_utc` independently. The detail drawer surfaces `ingest_delay_seconds` and `processing_delay_seconds`.
- **Version-ordered snapshot comparison:** `resource_snapshots` stores `version_ts` (the resource's `updated_at` in UTC). When an event arrives with `version_ts < snapshot.version_ts`:
  - The activity is **still recorded** for audit completeness with `is_out_of_order = 1` and an explicit `before_after_note` ("Out-of-order event: older than the stored snapshot, so no diff was computed and the snapshot was not advanced").
  - The snapshot is **not overwritten**, preventing stale deliveries from regressing current state or corrupting subsequent diffs.

---

## 4. How to identify the actor when a webhook has no user identity?

- **Never guess or default to store owner.** Shopify resource webhooks (`products/update`, `collections/update`, `discounts/update`, `themes/*`) do **not** include the staff member's name or ID.
- **Baseline:** Every webhook-sourced activity starts with `actor_type = 'unknown'`, `actor_name = null`, UI display **"Unknown / not supplied by event source"**, and flag `incomplete_attribution`.
- **Enrichment via Admin GraphQL `events` API:** `EventsPoller` periodically polls `events(query: "created_at:>=...")` per store using a watermark with a 60s overlap (`UNIQUE(store_id, event_gid)` dedupes). Buffered `shopify_events` are matched to webhook activities by `(store_id, subject_type, subject_id)` within `ATTRIBUTION_WINDOW_SECONDS` (default 180s), preferring matching `action` and closest timestamp:
  - If `attributeToApp = true` -> `actor_type = 'app'`, `actor_app = appTitle` (when provided).
  - If `attributeToUser = true` -> `actor_type = 'staff_or_collaborator (unnamed)'`, `actor_name = null` (explicitly noting that Shopify's Events API does not expose staff names/IDs).
  - Bidirectional matching: works whether the webhook arrives before or after the poll.
- **Direct attribution where the source supplies it:** Git/CI deployment webhooks supply commit author (`actor_type = 'deployment_system'`); instrumented apps calling `POST /api/internal/audit` supply app identity (`actor_type = 'api_integration'`).

---

## 5. How to capture theme code changes via Git/CI vs Shopify Admin?

- **Two distinct channels, clearly separated in the data model and UI:**
  1. **Shopify Admin (`themes/create`, `themes/update`, `themes/publish`, `themes/delete` webhooks):** Captures theme lifecycle events and publishing directly in Shopify Admin. `themes/publish` is flagged `high_risk`. Note: Shopify's `themes/update` webhook signals that theme metadata or files changed, but does **not** include a file-level code diff or the staff user who edited Liquid in the Theme Editor.
  2. **Git / CI-CD (`POST /api/webhooks/deployments`):** Captures code deployments pushed via GitHub Actions / GitLab CI / Shopify CLI (`repo`, `branch`, `commit_sha`, `author`, `message`, `target_store`, `theme_id`). Signed with `X-Hub-Signature-256`, stored with `source = 'deployment_pipeline'`, `actor_type = 'deployment_system'`, and evaluated against the configured IST approved deployment window (`DEPLOY_WINDOW_DAYS`, `DEPLOY_WINDOW_START`, `DEPLOY_WINDOW_END` -> flags `outside_approved_window`). Simulated demo payloads are explicitly marked `is_simulated = true` with a visible UI badge.

---

## 6. How to scale ingestion and querying as stores/events grow?

- **Stateless ingestion tier:** Run multiple replicas of the webhook receiver behind a load balancer. For very high volume, offload webhook delivery to **Amazon EventBridge** or **Google Cloud Pub/Sub** (native Shopify webhook destinations) so Shopify never hits the app's HTTP ingress directly.
- **Managed queue & workers:** Replace the prototype's `DbQueue` (`jobs` table) behind the same `Queue` interface with **BullMQ (Redis)**, **Amazon SQS**, or **Cloud Tasks**, scaling worker concurrency independently of HTTP ingress with per-store fair queuing so one noisy merchant cannot starve others.
- **Database scaling (SQLite -> PostgreSQL):**
  - Prototype uses SQLite (`better-sqlite3`) for zero-infra local verification.
  - Production uses **PostgreSQL** with monthly range partitioning on `activities(event_timestamp_utc)` and composite indexes `(store_id, event_timestamp_utc DESC, id DESC)` for fast keyset pagination.
  - Add read replicas for dashboard/summary queries and CSV exports; move full-text search (`q`) to Postgres `pg_trgm`/GIN or **OpenSearch** and long-term analytics/aggregations to **ClickHouse** if volume exceeds tens of millions of rows/month.
- **Events API rate-limit budgets:** Enforce per-store polling intervals and page caps (`maxPages`), back off on Shopify `THROTTLED` cost responses, and stagger poll schedules across stores.

---

## 7. What data to retain, for how long, and who may access it?

- **Data minimisation & PII hygiene:** Only store operational catalog/theme/discount/deployment audit metadata — **never** request `read_orders` or store customer PII. Large HTML bodies (`body_html`) are stored as `sha256` hash + byte length rather than raw text. Redaction strips emails, tokens, secrets, and HMACs from stored payloads and logs.
- **Retention policy (configurable via env & `npm run purge`):**
  - **Hot audit records (`activities`, `webhook_deliveries` metadata):** `RETENTION_MONTHS=13` (13 months hot in DB; archive to cold object storage like S3/GCS Parquet before purging in production).
  - **Redacted raw payloads (`webhook_deliveries.raw_payload_redacted`):** `RAW_PAYLOAD_RETENTION_DAYS=30` (nulled after 30 days).
  - **Compliance webhooks:** `customers/data_request` & `customers/redact` store zero customer payload and acknowledge 200; `shop/redact` permanently purges all data for that store.
- **Access control & tenant isolation:**
  - Every dashboard user authenticates via JWT (`dashboard_users`, scrypt password hashes) and is constrained on **every** query (`activities`, `summary`, `export`, `stream`, `stores`) by `user_store_access`. Accessing another tenant's store returns `403` (or `404` on single-record lookup so existence is never leaked).
  - **Role-based permissions:** `viewer` can read/filter permitted stores; `admin` is required for CSV export, store connect/disconnect, and DLQ requeue. Every connect, disconnect, and CSV export is recorded in `access_audit`.

---

## Platform Limitations Table

| Area | Reality on Shopify | How this system handles it |
|---|---|---|
| **Resource activity** | Webhooks cover major resources (products, collections, discounts, themes), not every admin setting | Subscribe to verified webhook topics; supplement pages/articles/blogs via Admin `events` API; explicitly label unobservable categories |
| **Staff attribution** | Webhooks omit staff user identity; Admin `events` API exposes `attributeToUser` / `attributeToApp` flags & `appTitle`, not staff names/IDs | Show **"Unknown / not supplied by event source"** or **`staff_or_collaborator (unnamed)`**; never guess or fabricate names |
| **Before / after values** | Webhooks carry only the new state; deletes carry only the ID; `events` API carries only a message | Compute field-level diffs from `resource_snapshots`; first event says **"Previous values unavailable (no prior snapshot)"**; backfill on connect |
| **Theme activity** | `themes/update` does not provide file-level diffs or editor user | Record theme lifecycle webhooks + flag `themes/publish` as high risk; capture code diffs via Git/CI |
| **Git / CI changes** | Separate from Shopify Admin | Dedicated HMAC-signed `/api/webhooks/deployments` path clearly labelled `deployment_pipeline` |
| **100% coverage** | Not possible via public Shopify APIs (e.g. Store settings, Staff & access, Navigation edits have no general audit webhook) | Documented transparently in [`event-sources.md`](./event-sources.md) and UI badges |

---

## Verified vs Assumed vs Proposed

| Verified (ran locally with automated tests) | Assumed (needs live Shopify dev store) | Proposed (production roadmap) |
|---|---|---|
| Raw-body HMAC verification, `UNIQUE` deduplication, snapshot field diffing, out-of-order protection, Events API attribution enrichment (mocked GraphQL), Git/CI deployment webhook + outside-IST-window flag, internal audit endpoint, queue retry + DLQ + requeue, tenant isolation (User A vs Store B), AES-256-GCM encryption, redaction, CSV formula neutralization, IST conversions, dashboard UI | Live OAuth callback exchange, `webhookSubscriptionCreate` topic names on `2026-04` (`DISCOUNTS_CREATE/UPDATE/DELETE`), live `events` query fields & subject coverage on a real dev store | PostgreSQL partitioned tables, BullMQ/SQS/EventBridge, OpenSearch/ClickHouse, cold S3/GCS archive, SSO/SAML for dashboard users, automated Slack/PagerDuty routing |

