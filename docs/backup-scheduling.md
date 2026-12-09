# Scheduled database backups

The Worker has a native Cloudflare Cron Trigger (`0 */12 * * *`, UTC) in
`wrangler.jsonc`. Its `scheduled()` handler enqueues work on the dedicated
`cron-backup` Durable Object, then polls until that exact job reaches `ok` or
`failed`. The Cron Trigger must not report a pass merely because an HTTP request
was accepted. A failed or unobservable job rejects the scheduled invocation.

The external `POST /api/cron/backup-execute` endpoint remains available for
cron-job.org and other schedulers. Its `202 Accepted` response means only that
the Durable Object accepted a job. It is **not** a completed backup. After the
POST, poll authenticated `GET /api/cron/backup-status` until `data.status` is
`ok` or `failed`; a missing Durable Object/status response returns `503` rather
than an empty successful status. `GET /api/cron/backup-history` provides bounded,
sanitized D1 outcome history after migration `0025_backup_run_history.sql` is
applied.

The Durable Object alarm resumes a persisted `running` job if Cloudflare
retries the alarm after an execution interruption. Backup publication still
uses the fail-closed D1 publication gate: an uncertain prior write can make a
retry fail for operator investigation rather than automatically clearing the
gate or risking overlapping publication.

## Cloudflare plan prerequisites

A Cron expression in Wrangler does not prove the account can run this workload.
Cloudflare documents a 10 ms CPU budget per Cron invocation and five Cron
Triggers per account on Workers Free; Paid supports up to 15 minutes of CPU for
schedules at least one hour apart. The Cron handler here only supervises; the
actual database traversal, hashing, compression, and encryption run in a
Durable Object alarm. That alarm has its own CPU budget (30 seconds by default
on Paid, configurable up to 5 minutes with `limits.cpu_ms`) and a separate
15-minute wall-time cap. This repository does not set `limits.cpu_ms`; changing
it would affect all Durable Object invocations for this Worker. Verify the
account plan, account-wide trigger quota, and observed CPU use before enabling
production delivery. The supervisor's 14-minute timer leaves wall-time
headroom but does not raise the Durable Object's CPU limit. The HTTP scheduler
fallback does not bypass Worker/Durable Object plan limits.

See Cloudflare's [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), [Scheduled Handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/), and [Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) documentation.

This PR and local workerd simulation do not verify the account plan, aggregate
Cron quota, workload CPU, or production delivery. After an approved deployment,
check Cloudflare Past Cron Events / Worker logs and the authenticated backup
status and history endpoints; local and CI passes do not establish that a
production trigger was installed, required secrets/migrations exist, or a
production backup completed.
