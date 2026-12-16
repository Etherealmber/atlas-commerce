-- Safe operational reason codes only; never persist backup keys or raw errors.
ALTER TABLE backup_run_history ADD COLUMN failure_code TEXT;
ALTER TABLE backup_run_history ADD COLUMN failure_stage TEXT;
ALTER TABLE backup_run_history ADD COLUMN skip_reason TEXT;
