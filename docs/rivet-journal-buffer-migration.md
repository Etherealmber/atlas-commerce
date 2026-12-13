# JournalBuffer on Rivet

## Runtime behavior

The production Worker selects `JOURNAL_BUFFER_BACKEND=rivet` for every new API and audit journal event. It fails closed if Rivet is not selected, configured, or available; there is no Cloudflare Durable Object, local-memory, D1, or direct-to-sink queue fallback. The legacy `JOURNAL_BUFFER` binding is not present in the Worker environment or Wrangler config, and the scheduled drain does not copy legacy DO queue entries.

The Worker encrypts each journal envelope with `JOURNAL_ENCRYPTION_KEY` before sending it to the `journalBuffer / journal-v1` Actor. Rivet stores only opaque `AJR1` ciphertext, stable event paths, and destination metadata. It never receives the encryption key, journal plaintext, or Supabase credentials. The existing `*/15 * * * *` Worker trigger runs a bounded consumer. The Worker decrypts server-side, delivers events to the configured Supabase or private R2 sink, and acknowledges queue entries only after sink confirmation. Stable event keys make retries idempotent.

`JOURNAL_ARCHIVE_MODE=supabase` selects the production sink; Rivet replaces only the encrypted queue. Historical Cloudflare Durable Object queue contents are not imported by this code. Do not treat a local test, a configured variable, or a Rivet health response as proof that production credentials or sinks are live.

Backup snapshots remain encrypted R2 objects. Rivet's `restoreCoordinator` stores restore and scheduled-backup jobs and execution leases; Cloudflare's `* * * * *` Worker trigger claims one job at a time and performs D1/R2 work. The coordinator does not fence ordinary application writers or external systems. An HTTP `202` from `/api/cron/backup-execute` confirms queue acceptance only, not a saved snapshot. Use authenticated `GET /api/cron/backup-status?job_id=<job_id>` or Settings → Database → Sauvegarde & restauration to inspect the matching terminal job result and R2 listing.

## Settings health

The owner-only Settings → Database page performs read-only RPCs against Atlas's registered `counter`, production `journalBuffer`, isolated `demoHub`, and `restoreCoordinator` Actors, plus a read-only Upstash `PING` when configured. It reports the selected backend, Actor availability, Rivet queue depth/age/failure category, restore/backup coordinator health, and Upstash connectivity without returning provider credentials or journal content. The status route no longer queries or reports a legacy Cloudflare queue.

The older owner-only `POST /api/admin/rivet/journal-buffer/probe` route is reserved for isolated integration testing. It uses the separate `settings-probe` Actor key, rejects a non-empty probe queue, and never calls R2 or Supabase. The Settings UI does not expose or run this synthetic write probe.

The `counter`, `journalBuffer`, `demoHub`, and `restoreCoordinator` Actors are registered by this repository's Rivet service. Other Actors shown in the Rivet dashboard are not claimed healthy by this page.

## Credentials and permissions

These credentials serve different jobs. Do not reuse one token for all of them or place any of them in browser code, a website setting, Git, logs, or chat.

| Credential | Stored in | Used for | Permission boundary |
| --- | --- | --- | --- |
| `RIVET_CLOUD_TOKEN` | Optional GitHub Actions secret | Manual `.github/workflows/rivet-deploy.yml` deployment of the Actor service | If used, it must be a Rivet Cloud deployment credential (not an Engine admin token) that permits build/deploy to the configured org/cluster. Grant only the narrowest deploy scope Rivet offers. If omitted, the action can use GitHub OIDC when the cluster trust is configured. |
| `RIVET_TOKEN` | Cloudflare Worker secret | Worker-to-Rivet runtime RPCs | Must allow the Worker to invoke Actor actions: counter read and journal enqueue/read/ack/status/failure recording. Treat it as highly privileged if Rivet only offers cluster-wide access. |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions secret or local Wrangler auth | Deploying the Cloudflare Worker or applying Cloudflare migrations/secrets | Separate from Rivet. Use account-scoped Workers Scripts edit for Worker deployment/secret updates; add D1 edit only to a workflow that applies D1 migrations. Do not use a Global API Key or grant unrelated Zone permissions. |
| `JOURNAL_ENCRYPTION_KEY` | Cloudflare Worker secret | Worker-side encryption/decryption of journal envelopes | Never sent to Rivet or the browser. |
| Supabase journal credential | Cloudflare Worker secret | Worker-to-Supabase sink writes | Never sent to Rivet or the browser. |
| Upstash REST URL/token | Cloudflare Worker secrets | Shared read-through/settings cache only | Separate from Rivet and from direct Cloudflare KV operational consumers. |

The pinned Rivet deploy action accepts a scoped Rivet Cloud deploy credential through `RIVET_CLOUD_TOKEN`, or GitHub OIDC when that secret is omitted and the cluster trust is configured; the workflow already grants `id-token: write`. The credential is for deployment, not Worker RPCs, and must not be an Engine admin token. This workflow does not deploy the Cloudflare Worker; deploy that separately through the configured Cloudflare path. A browser-facing website never needs either provider token: Settings calls owner-authenticated Worker routes, and the Worker keeps credentials server-side.

**Known deployment gate:** the pinned third-party action also verifies a `runner-pools/default` endpoint. This Rivet v3 setup has no runner pools, and a previous rollout failed at the runner-pool step. Do not create a pool or assume a deploy token will fix this. Keep the workflow manual-only until its no-pool deployment path is verified.

`RIVET_ENDPOINT` is a non-secret Worker variable pinned to the configured Rivet API host. The Worker also needs its existing journal and sink secrets before the migration can deliver entries. Configure secrets through the provider's secure secret UI or a trusted secret prompt; never put values on a command line, in workflow inputs, or in source files.

## Deployment and verification

The repository's selection and workflow configuration do not prove that live credentials or service versions are valid. Deploy the Rivet Actor service and Cloudflare Worker separately, then verify both Actors and the Upstash `PING` in Settings → Database → Rivet & Upstash. Confirm the production Supabase/R2 sink configuration separately. Do not declare the cutover live until production status is checked and any required historical journal retention/export has been handled outside this no-fallback runtime.
