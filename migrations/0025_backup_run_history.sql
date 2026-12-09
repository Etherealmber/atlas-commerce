-- Operational metadata only. Backup contents and error messages never go here.
CREATE TABLE IF NOT EXISTS backup_run_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK(source IN ('scheduled', 'synchronous')),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('created', 'unchanged', 'cooldown', 'failed')),
  changed_tables INTEGER,
  bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_backup_run_history_finished ON backup_run_history(finished_at DESC, id DESC);
