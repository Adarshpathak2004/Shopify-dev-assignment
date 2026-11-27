const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,            -- X-Shopify-Event-Id, fallback X-Shopify-Webhook-Id
  webhook_id TEXT,
  topic TEXT NOT NULL,
  shop_domain TEXT NOT NULL,
  api_version TEXT,
  resource_id TEXT,
  payload_updated_at TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received',  -- received | processed | stale | failed
  received_at TEXT NOT NULL,
  processed_at TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS product_state (
  product_id TEXT PRIMARY KEY,
  title TEXT, status TEXT, vendor TEXT,
  shopify_updated_at TEXT NOT NULL,
  last_event_id TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE REFERENCES webhook_events(event_id),
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | running | done | dead
  attempts INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, next_run_at);
CREATE TABLE IF NOT EXISTS dead_letter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  error TEXT,
  failed_at TEXT NOT NULL,
  requeued_at TEXT
);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

module.exports = { openDb };

