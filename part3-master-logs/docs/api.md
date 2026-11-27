# Part 3 — API Reference

Base URL (local): `http://localhost:3002`  
Error shape everywhere: `{ "error": { "code": "...", "message": "...", "details": null | [...] } }`  
Timestamps: all stored and returned in UTC ISO-8601; `from`/`to` filter inputs without a timezone are interpreted as **IST (`Asia/Kolkata`, UTC+05:30)**.

## Authentication & OAuth

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /health` | None | Liveness check (`{ status: "ok", apiVersion }`) |
| `GET /auth/install?shop={domain}` | None | Starts Shopify OAuth install flow (creates single-use `state`, redirects to Shopify) |
| `GET /auth/callback` | Shopify query HMAC + `state` | Exchanges code for offline token, encrypts with AES-256-GCM, registers webhooks, runs backfill |
| `POST /api/auth/login` | None (rate-limited) | Body `{ email, password }` -> returns `{ token, user: { email, role } }` |
| `GET /api/auth/me` | Bearer JWT | Returns `{ email, role, store_ids }` |

## Stores (Tenant-Scoped)

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/stores` | Bearer JWT | Lists stores the user can access (**never** returns tokens) |
| `POST /api/stores/connect` | Bearer JWT (`admin`) | Manual connect for dev/test store: `{ shop_domain, store_name?, access_token }` or `{ shop_domain, store_name?, client_id, client_secret }` -> 201 |
| `POST /api/stores/:id/disconnect` | Bearer JWT (`admin`) | Deletes webhooks (best-effort), wipes encrypted token, keeps audit history -> 200 |

## Ingestion Webhooks & Internal Audit

| Method & Path | Auth | Purpose |
|---|---|---|
| `POST /api/webhooks/shopify` | `X-Shopify-Hmac-Sha256` (raw body) | Single endpoint for all Shopify topics (`products/*`, `collections/*`, `discounts/*`, `themes/*`, `app/uninstalled`, compliance). Dedupes on `X-Shopify-Event-Id` (fallback `X-Shopify-Webhook-Id`). Returns 200 fast. |
| `POST /api/webhooks/deployments` | `X-Hub-Signature-256` (`sha256=<hex>`) | Git/CI deployment payload (`repo, branch, commit_sha, author, message, target_store, theme_id?, deployed_at?, simulated?`). |
| `POST /api/internal/audit` | `Authorization: Bearer $INTERNAL_AUDIT_TOKEN` | Direct instrumentation for custom apps (e.g. Part 2 API); records `actor_type = "api_integration"`. |

## Activities, Summary, Export & Live Stream (Tenant-Scoped)

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/activities` | Bearer JWT | Keyset-paginated list. Filters: `store_id`, `from`, `to` (IST or ISO), `category`, `action`, `actor_type`, `q`, `limit` (1–200, default 25), `cursor` (or `offset`). Returns `{ data[], next_cursor, limit }`. |
| `GET /api/activities/:id` | Bearer JWT | Activity detail including `changed_fields`, `previous_values`, `updated_values`, `attribution_note`, `before_after_note`, `delivery`, `raw_payload_redacted`, `ingest_delay_seconds`, `processing_delay_seconds`. Returns 404 if outside user's stores. |
| `GET /api/activities/summary` | Bearer JWT | Counts by store, category, action, actor_type, `unknown_actor_count`, and `last_24h` hourly buckets. |
| `GET /api/activities/export` | Bearer JWT (`admin`) | Streamed CSV (`Content-Type: text/csv`) of filtered activities with IST + UTC columns, CSV formula-injection neutralization, and `access_audit` logging. |
| `GET /api/activities/stream` | Bearer JWT | Server-Sent Events (`text/event-stream`) emitting `event: activity` only for the user's permitted stores. |

## Queue / Dead-Letter Administration

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/admin/jobs/dead` | Bearer JWT (`admin`) | Lists dead-lettered jobs (`status = 'dead'`). |
| `POST /api/admin/jobs/:id/requeue` | Bearer JWT (`admin`) | Resets a dead-letter job to `pending` and triggers execution (200 / 404). |

## Example Requests

```bash
# 1. Login
TOKEN=$(curl -s -X POST http://localhost:3002/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"ChangeMe123!"}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

# 2. List activities filtered by IST date range and category
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3002/api/activities?category=products&from=2026-11-27T09:00&limit=20"

# 3. Get single activity detail (with field-level before/after diff & ingest delay)
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3002/api/activities/1"

# 4. Stream CSV export (admin only)
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3002/api/activities/export?category=products" -o activities.csv

# 5. Send signed local test webhooks (products, deployment, duplicate, tamper)
npm run webhook:test
```

