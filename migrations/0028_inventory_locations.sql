-- Provision the inventory-location tables without inserting or restoring data.
-- Existing legacy tables are retained; legacy column upgrades still require the
-- PRAGMA-aware compatibility guard until their shape has been verified.
CREATE TABLE IF NOT EXISTS stock_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_default INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS stock_location_qty (
  location_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  quantity REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (location_id, product_id)
);
-- Fail the migration instead of claiming compatibility for a legacy table that
-- has not yet been upgraded with both columns by the guarded initializer.
CREATE INDEX IF NOT EXISTS idx_stock_locations_active_default
  ON stock_locations (is_active, is_default);
