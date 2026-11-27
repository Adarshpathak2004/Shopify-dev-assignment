# Part 3 — Event Sources, Scopes & Coverage Matrix

**Admin GraphQL API version:** `2026-04` (configurable via `SHOPIFY_API_VERSION`)

## Activity Category Coverage Matrix

| Category Enum | Status | Event Source(s) | Notes & Limitations |
|---|---|---|---|
| `products` | **Implemented in prototype** | Webhooks (`products/create`, `products/update`, `products/delete`) + Admin `events` API enrichment + `/api/internal/audit` | Snapshot diff tracks title, status, vendor, product_type, handle, tags (order-insensitive), published state, variant prices, body_html hash+length |
| `collections` | **Implemented in prototype** | Webhooks (`collections/create`, `collections/update`, `collections/delete`) + Admin `events` API enrichment | Snapshot diff tracks title, handle, sort_order, published state, body_html hash+length |
| `discounts` | **Implemented in prototype** | Webhooks (`discounts/create`, `discounts/update`, `discounts/delete`) | Flagged `high_risk`. Topic names (`DISCOUNTS_CREATE/UPDATE/DELETE`) should be verified against your store's `2026-04` schema during install |
| `themes_code` | **Implemented in prototype** | Webhooks (`themes/create`, `themes/update`, `themes/publish`, `themes/delete`) **plus** Git/CI webhook (`POST /api/webhooks/deployments`) | `themes/publish` flagged `high_risk`; Git/CI deployments checked against IST approved window and clearly labelled `deployment_pipeline` (and `Simulated` when seeded) |
| `pages` | **Implemented in prototype (via Events API)** | Admin GraphQL `events` poller (`subjectType: PAGE`) | No native `pages/*` webhook subscribed; provides action + message + user/app flag, no field-level before/after diff |
| `blogs_articles` | **Implemented in prototype (via Events API)** | Admin GraphQL `events` poller (`subjectType: ARTICLE`, `BLOG`) | Same as Pages — message-level activity only |
| `apps` | **Implemented in prototype (partial)** | Webhook (`app/uninstalled`) | Captures uninstall of this app (and wipes token); third-party app installs/uninstalls are not observable without Shopify Plus / org audit logs |
| `navigation` | **Proposed via additional integrations** | Scheduled GraphQL menu snapshot polling (`menus` query) | No webhook exists for menu edits |
| `store_settings` | **Not observable** | — | Public Shopify APIs do not emit general settings audit events (e.g. checkout, shipping, tax, payment provider edits) |
| `staff_access` | **Not observable** | — | Staff account creation, role/permission edits, and collaborator access changes are not exposed via standard Admin API webhooks (only visible in Shopify Admin Security/Activity logs or Shopify Plus organization tools) |

## Least-Privilege Scopes

| Scope | Required For |
|---|---|
| `read_products` | `products/*` and `collections/*` webhooks, product/collection backfill queries, `events` query for product/collection subjects |
| `read_themes` | `themes/*` webhooks |
| `read_discounts` | `discounts/*` webhooks |
| `read_content` | Admin `events` query for `PAGE`, `ARTICLE`, `BLOG` subjects |

**Explicitly NOT requested:** `read_orders`, `read_customers`, `write_*`. Avoiding customer/order scopes enforces privacy by design.

Docs referenced:
- Webhooks & topics: https://shopify.dev/docs/api/admin-graphql/latest/enums/WebhookSubscriptionTopic
- Admin `events` query: https://shopify.dev/docs/api/admin-graphql/latest/queries/events
- Mandatory compliance webhooks: https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance

## Sample Redacted Payloads

See [`docs/sample-payloads/`](./sample-payloads/) for redacted examples of every supported source:
- `product-create.json`, `product-update.json`, `product-delete.json`
- `collection-update.json`
- `discount-update.json`
- `theme-publish.json`
- `app-uninstalled.json`
- `deployment.json` (Git/CI)
- `events-api-response.json` (Admin GraphQL `events`)

