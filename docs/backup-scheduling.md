# Scheduled database backups

The only scheduled database-backup trigger is the existing **cron-job.org** job. Do not add a database-backup Cron Trigger to `wrangler.jsonc` or route backups through the Worker `scheduled()` handler. The authenticated `/api/cron/backup-execute` endpoint is the scheduler entry point; its secret configuration remains external to this repository.

A request returns `202 Accepted` when the Durable Object has accepted the job. This is **not** a completed backup. The scheduler must poll authenticated `GET /api/cron/backup-status` until `data.status` is `ok` or `failed`; a missing Durable Object/status response returns `503` rather than an empty successful status. `GET /api/cron/backup-history` provides bounded, sanitized D1 outcome history after migration `0025_backup_run_history.sql` is applied.

The cron-job.org request must send the configured `CRON_SECRET` using either `Authorization: Bearer …` or `X-Cron-Secret` on both the POST and status GET. Do not place the secret value in this repository, browser code, logs, or chat. Keep the existing working cron-job.org schedule and configured secret unchanged.

The Durable Object alarm resumes a persisted `running` job if Cloudflare retries the alarm after an execution interruption. Backup publication still uses the fail-closed D1 publication gate: an uncertain prior write can make a retry fail for operator investigation rather than automatically clearing the gate or risking overlapping publication.

A local workerd simulation does not verify the external scheduler configuration, required secrets/migrations, or production delivery. Do not treat a successful enqueue, local test, or CI pass as proof that a production backup completed.
