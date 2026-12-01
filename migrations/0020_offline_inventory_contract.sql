-- Non-destructive: existing legacy tables are deliberately not rebuilt here.
-- The Worker inspects their actual schema and uses a guarded atomic D1 batch
-- for compatible upgrades. Unsupported values fail closed without deletion.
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
