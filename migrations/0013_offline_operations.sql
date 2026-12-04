-- Offline operations contract for new databases. Existing tables are retained;
-- legacy shapes are upgraded by the Worker with a lossless atomic rebuild.
CREATE TABLE IF NOT EXISTS offline_idempotency (
  key TEXT NOT NULL, account_id TEXT NOT NULL DEFAULT 'default',
  device_id TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '',
  op TEXT NOT NULL DEFAULT '', request_hash TEXT NOT NULL,
  status INTEGER NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, key)
);
CREATE INDEX IF NOT EXISTS idx_offline_idem_created ON offline_idempotency(created_at);
CREATE TABLE IF NOT EXISTS stock_location_revisions (
  product_id INTEGER NOT NULL, location_id INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
  PRIMARY KEY (product_id, location_id)
);
