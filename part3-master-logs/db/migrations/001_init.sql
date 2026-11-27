-- Master Logs schema (SQLite dialect for the prototype; Postgres mapping in docs/architecture.md).
-- ALL timestamps are stored as UTC ISO-8601 strings (…Z). IST is a display concern only.

CREATE TABLE stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_name TEXT NOT NULL,
  shop_domain TEXT NOT NULL UNIQUE,
  installation_status TEXT NOT NULL DEFAULT 'connected',   -- connected | disconnected | uninstalled
  access_token_encrypted TEXT,                             -- AES-256-GCM "iv.tag.ciphertext" (base64); NULL after disconnect
  token_type TEXT,                                         -- oauth | manual | client_credentials
  scopes TEXT,
  connected_at TEXT NOT NULL,
  disconnected_at TEXT
);

CREATE TABLE actors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  external_actor_id TEXT,                                  -- only when the source supplies one
  display_name TEXT,
  actor_type TEXT NOT NULL,
  metadata TEXT,
  UNIQUE (store_id, actor_type, display_name)
);

CREATE TABLE webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  source TEXT NOT NULL,                                    -- shopify_webhook | deployment_pipeline | api_integration
  topic TEXT NOT NULL,
  delivery_id TEXT NOT NULL,                               -- X-Shopify-Event-Id, fallback Webhook-Id
  webhook_id TEXT,
  triggered_at TEXT,                                       -- X-Shopify-Triggered-At
  api_version TEXT,
  received_at TEXT NOT NULL,
  processing_status TEXT NOT NULL DEFAULT 'received',      -- received | processed | failed | ignored
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  raw_payload_redacted TEXT,
  UNIQUE (store_id, delivery_id)
);

CREATE TABLE activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  source_event_id TEXT NOT NULL,
  delivery_row_id INTEGER REFERENCES webhook_deliveries(id),
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  resource_name TEXT,
  category TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  actor_type TEXT NOT NULL DEFAULT 'unknown',
  actor_app TEXT,
  source TEXT NOT NULL,                                    -- shopify_webhook | shopify_events_api | deployment_pipeline | api_integration
  changed_fields TEXT,                                     -- JSON array
  previous_values TEXT,                                    -- JSON object
  updated_values TEXT,                                     -- JSON object
  attribution_note TEXT,
  before_after_note TEXT,
  flags TEXT,                                              -- JSON array: high_risk, outside_approved_window, incomplete_attribution
  is_out_of_order INTEGER NOT NULL DEFAULT 0,
  is_simulated INTEGER NOT NULL DEFAULT 0,
  event_timestamp_utc TEXT NOT NULL,
  received_at_utc TEXT NOT NULL,
  processed_at_utc TEXT NOT NULL,
  UNIQUE (store_id, source_event_id)
);
CREATE INDEX idx_act_store_time ON activities (store_id, event_timestamp_utc DESC, id DESC);
CREATE INDEX idx_act_time ON activities (event_timestamp_utc DESC, id DESC);
CREATE INDEX idx_act_cat_action ON activities (category, action);
CREATE INDEX idx_act_actor_type ON activities (actor_type);
CREATE INDEX idx_act_resource ON activities (store_id, resource_type, resource_id);

CREATE TABLE resource_snapshots (
  store_id INTEGER NOT NULL REFERENCES stores(id),
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  snapshot TEXT NOT NULL,                                  -- normalized JSON (large bodies stored as hash+length)
  version_ts TEXT NOT NULL,                                -- resource updated_at (UTC) of the snapshot
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store_id, resource_type, resource_id)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',                  -- pending | running | done | dead  (dead = dead-letter)
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_run_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  dead_at TEXT
);
CREATE INDEX idx_jobs_due ON jobs (status, next_run_at);

CREATE TABLE event_poll_state (
  store_id INTEGER NOT NULL REFERENCES stores(id),
  source TEXT NOT NULL,                                    -- shopify_events
  watermark_utc TEXT,                                      -- newest createdAt processed
  last_polled_at TEXT,
  last_error TEXT,
  PRIMARY KEY (store_id, source)
);

-- Buffer of Admin GraphQL `events` objects so attribution works whichever of webhook/poll arrives first.
CREATE TABLE shopify_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  event_gid TEXT NOT NULL,
  subject_id TEXT,
  subject_type TEXT,
  action TEXT,
  message TEXT,
  created_at_utc TEXT NOT NULL,
  app_title TEXT,
  attribute_to_app INTEGER NOT NULL DEFAULT 0,
  attribute_to_user INTEGER NOT NULL DEFAULT 0,
  consumed_activity_id INTEGER,
  UNIQUE (store_id, event_gid)
);
CREATE INDEX idx_se_subject ON shopify_events (store_id, subject_type, subject_id, created_at_utc);

CREATE TABLE dashboard_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,                             -- scrypt
  role TEXT NOT NULL DEFAULT 'viewer',                     -- admin | viewer
  created_at TEXT NOT NULL
);

CREATE TABLE user_store_access (
  user_id INTEGER NOT NULL REFERENCES dashboard_users(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  PRIMARY KEY (user_id, store_id)
);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  shop_domain TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE access_audit (                                -- who exported / connected / disconnected
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);

