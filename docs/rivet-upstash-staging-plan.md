# Rivet + Upstash operations

## Selected providers in the Worker config

- **Rivet** is selected for new encrypted journal-buffer writes with `JOURNAL_BUFFER_BACKEND=rivet`. The Worker drains the `journalBuffer / journal-v1` Actor on the existing 15-minute scheduled trigger and sends events to the configured Supabase or private R2 sink. The Worker retains the Cloudflare `JOURNAL_BUFFER` binding to drain old pending records and preserve a rollback path. See [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md).
- **Upstash Redis** is selected by `CACHE_BACKEND=upstash` only for the shared read-through cache and settings cache. Cloudflare KV remains in use for direct operational consumers such as rate limits, restore/backup state, and Agent proposals. Upstash is not the journal store, backup store, or source of truth.
- These config flags show the intended backend selection, not live connectivity. The Worker secrets and deployed service must be checked at runtime; the owner-only Settings health panel now performs real, read-only Rivet Actor RPCs and an Upstash `PING` without exposing credentials.

## Data and security boundaries

The Upstash shared cache can contain business read responses. The Upstash health check itself only issues `PING`; it does not write a test key. Cache failures remain cache misses and do not switch direct Cloudflare KV operations to Redis.

Rivet receives only encrypted `AJR1` journal envelopes, stable event keys, and destination metadata. The Worker keeps the journal encryption key and Supabase credentials server-side, decrypts events only in the Worker, and acknowledges Rivet records only after sink confirmation. Rivet and Upstash are separate providers with separate credentials.

## Required Worker secrets

| Secret | Purpose |
| --- | --- |
| `RIVET_TOKEN` | Server-only Worker-to-Rivet Actor access |
| `JOURNAL_ENCRYPTION_KEY` | Encrypt/decrypt journal envelopes in the Worker |
| `SUPABASE_JOURNAL_SECRET` or `SUPABASE_JOURNAL_SECRET_KEY` | Server-only journal sink credential |
| `UPSTASH_REDIS_REST_URL` | Upstash HTTPS REST endpoint |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST credential permitting the cache's required commands |

Never put secret values in Git, browser code, logs, workflow inputs, or chat. The repository does not read or reveal secret values. Although the owner has reported that the Rivet and Upstash credentials are configured, this workspace has not independently verified them.

## Deployment and operational checks

`.github/workflows/rivet-deploy.yml` deploys the Actor service only when manually dispatched; it does not deploy the Cloudflare Worker. The Worker must also be deployed for its Rivet selection and health UI to take effect. Keep the legacy Cloudflare JournalBuffer binding until its pending count is zero and the rollback window is over.

The user-facing `202 Accepted` from `/api/cron/backup-execute` is not evidence of a completed backup. Backup snapshots remain encrypted R2 objects coordinated by `RestoreHub`; inspect `/api/cron/backup-status` or Settings → Database → Sauvegarde & restauration for the terminal job state and actual R2 listing.

Do not expose Rivet or Upstash credentials, and do not assume a dashboard-listed Actor is healthy because another Actor responded. The health panel reports only the Atlas `counter` and `journalBuffer` Actors registered in this repository.
