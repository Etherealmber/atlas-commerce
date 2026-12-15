-- Runtime schema initialization adds last_mutation_token idempotently. SQLite
-- has no ALTER TABLE ADD COLUMN IF NOT EXISTS; doing the ALTER here as well
-- would break migration application after an instance has auto-initialized.
SELECT 1;
