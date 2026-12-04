-- Dedicated database only; never point this app at the commerce D1 database.
CREATE TABLE IF NOT EXISTS github_agent_deliveries (delivery TEXT PRIMARY KEY, body_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS github_agent_daily (day TEXT PRIMARY KEY, count INTEGER NOT NULL);
