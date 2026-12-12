# Rivet + Upstash operations

## Selected providers in the Worker config

- **Rivet** is selected for new encrypted journal-buffer writes with `JOURNAL_BUFFER_BACKEND=rivet`. The Worker drains the `journalBuffer / journal-v1` Actor on the existing 15-minute schedule and sends events to the configured Supabase or private R2 sink. The Worker retains the Cloudflare `JOURNAL_BUFFER` binding for legacy records and rollback. See [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md).
- **Upstash Redis** is selected by `CACHE_BACKEND=upstash` only for shared read-through/settings caching. Cloudflare KV remains in use for direct operational consumers such as rate limits, restore/backup state, and Agent proposals. Upstash is not the journal store, backup store, or source of truth.
- These config flags show intended selection, not live connectivity. The owner-only Settings health panel performs real, read-only Rivet Actor RPCs and an Upstash `PING` without exposing credentials.

## Data and security boundaries

The Upstash shared cache can contain business read responses. Its health check only issues `PING`; it does not write a test key. Cache failures remain cache misses and do not switch direct Cloudflare KV operations to Redis.

Rivet receives only encrypted `AJR1` journal envelopes, stable event keys, and destination metadata. The Worker keeps the journal encryption key and Supabase credentials server-side, decrypts events only in the Worker, and acknowledges Rivet records only after sink confirmation. Rivet and Upstash are separate providers with separate credentials.

## Credential checklist

| Credential | Where it belongs | What it does | Scope guidance |
| --- | --- | --- | --- |
| `RIVET_CLOUD_TOKEN` | Optional GitHub Actions secret | Used by the manual Rivet Actor deployment workflow when configured | The action accepts a Rivet Cloud deployment credential (not an Engine admin token) with the narrowest build/deploy scope available. If omitted, GitHub OIDC can be used after the cluster trusts the repository/workflow. It is not the Worker's runtime token. |
| `RIVET_TOKEN` | Cloudflare Worker secret | Authenticates server-side Worker RPCs to Rivet | Must permit counter reads and journal queue read/write/ack/status actions. Treat it as cluster-privileged if Rivet does not offer a narrower runtime token. |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions secret or local Wrangler auth | Cloudflare Worker deployment, secret configuration, or D1 migration workflows | Separate from Rivet. Workers Scripts edit is for Worker deploy/secret updates; add D1 edit only where a workflow applies D1 migrations. Prefer account-scoped API Tokens, never a Global API Key. |
| `JOURNAL_ENCRYPTION_KEY` | Cloudflare Worker secret | Encrypts/decrypts journal envelopes inside the Worker | Never send it to Rivet, GitHub workflow inputs, or the browser. |
| `SUPABASE_JOURNAL_SECRET` or `SUPABASE_JOURNAL_SECRET_KEY` | Cloudflare Worker secret | Worker-to-Supabase journal sink writes | Not required by the Rivet deploy workflow; never send it to Rivet. |
| `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` | Cloudflare Worker secrets | Shared read-through/settings cache only | Separate from journal storage and from direct Cloudflare KV operations. |

The current `.github/workflows/rivet-deploy.yml` passes `RIVET_CLOUD_TOKEN` to the action if that GitHub secret is set; with it unset, the action can use GitHub OIDC because the workflow grants `id-token: write`, provided the cluster trust is configured. The action deploys the Rivet Actor service only; it does not deploy the Cloudflare Worker. The Worker is deployed separately through the configured Cloudflare path. The Settings page does not need provider API keys: the browser calls owner-authenticated Worker routes, and secrets stay server-side.

**Known deployment gate:** the pinned third-party action queries `runner-pools/default` during deployment verification. This Rivet v3 setup has no runner pools, and a previous rollout failed at that step. Do not create a pool or assume credentials fix the incompatibility; keep the workflow manual-only until a no-pool path is verified.

`RIVET_ENDPOINT` and `JOURNAL_BUFFER_BACKEND` are non-secret Worker variables. Configure provider secrets through the secure provider UI or a trusted secret prompt, never in source code, workflow inputs, URLs, or chat. The repository does not read or reveal their values.

## Deployment and operational checks

Deploy the Rivet Actor service and the Cloudflare Worker separately. After both are deployed, verify the registered `counter` and production `journalBuffer` Actors in Settings → Database → Rivet & Upstash. The Rivet v3 setup used here has no runner pools; do not create or configure one. Keep the legacy Cloudflare JournalBuffer binding until its pending count is zero and the rollback window has passed.

The user-facing `202 Accepted` from `/api/cron/backup-execute` is not evidence of a completed backup. Backup snapshots remain encrypted R2 objects coordinated by `RestoreHub`; inspect `/api/cron/backup-status` or Settings → Database → Sauvegarde & restauration for the terminal job state and actual R2 listing.
