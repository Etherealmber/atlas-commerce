# JournalBuffer on Rivet

## Runtime behavior

The production Worker config selects `JOURNAL_BUFFER_BACKEND=rivet` for new API and audit journal events. The Cloudflare `JOURNAL_BUFFER` Durable Object binding remains deployed so its existing queue and alarm can drain legacy records and remain available for rollback; new writes do not silently fall back to Cloudflare if Rivet is unavailable.

The Worker encrypts each journal envelope with `JOURNAL_ENCRYPTION_KEY` before sending it to the `journalBuffer / journal-v1` Actor. Rivet stores only opaque `AJR1` ciphertext, stable event paths, and destination metadata. It never receives the encryption key, journal plaintext, or Supabase credentials. The existing `*/15 * * * *` Worker trigger runs a bounded consumer. The Worker decrypts server-side, sends events to the configured Supabase or private R2 sink, and acknowledges queue entries only after sink confirmation. Stable event keys make retries idempotent.

During cutover, the scheduled Worker pages through remaining Cloudflare Durable Object entries and copies them to Rivet without deleting the source. The Durable Object's existing alarm remains active until its queue drains. This preserves a rollback path; if both consumers race, stable sink keys and conditional R2 writes make duplicate delivery idempotent.

`JOURNAL_ARCHIVE_MODE=supabase` remains the sink selection; Rivet replaces only the encrypted queue. Backup snapshots still use `RestoreHub` and encrypted R2 objects. An HTTP `202` from `/api/cron/backup-execute` confirms queue acceptance only, not a saved snapshot. Use authenticated `GET /api/cron/backup-status` or Settings → Database → Sauvegarde & restauration to inspect the terminal job result and R2 listing.

## Settings health

The owner-only Settings → Database page no longer offers a synthetic Rivet write/read/ack probe. Its read-only provider panel makes real RPC reads against the Atlas `counter` and production `journalBuffer` Actors and sends a read-only `PING` to Upstash when configured. It shows the selected backend, actor availability, Rivet queue depth/age/failure category, Upstash connectivity, and legacy Cloudflare queue status without returning provider credentials or journal content.

Only the `counter` and `journalBuffer` Actors are registered by this repository's Rivet service. Other Actors shown in the Rivet dashboard are not claimed healthy by this page.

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

The pinned Rivet deploy action accepts a scoped Rivet Cloud deploy credential through `RIVET_CLOUD_TOKEN`, or GitHub OIDC when that secret is omitted and the cluster trusts this repository/workflow on `main` (the workflow already grants `id-token: write`). The credential is for deployment, not Worker RPCs, and must not be an Engine admin token. This workflow does not deploy the Cloudflare Worker; deploy that separately through the configured Cloudflare path. A browser-facing website never needs either provider token: Settings calls owner-authenticated Worker routes, and the Worker keeps credentials server-side.

**Known deployment gate:** the pinned third-party action also verifies a `runner-pools/default` endpoint. This Rivet v3 setup has no runner pools, and a previous rollout failed at the runner-pool step. Do not create a pool or assume a deploy token will fix this. Keep the workflow manual-only until its no-pool deployment path is verified.

`RIVET_ENDPOINT` is a non-secret Worker variable pinned to the configured Rivet API host. The Worker also needs its existing journal and sink secrets before the migration can deliver entries. Configure secrets through the provider's secure secret UI or a trusted secret prompt; never put values on a command line, in workflow inputs, or in source files.

## Deployment and verification

The repository's selection and workflow configuration do not prove that live credentials or service versions are valid. Deploy the Rivet Actor service and Cloudflare Worker separately, then verify both Actors in Settings → Database → Rivet & Upstash. Keep the Cloudflare Durable Object binding until its legacy queue is empty and the rollback window has passed.

The Rivet v3 setup used here has no runner pools; do not create or configure one for this migration. The workflow targets the already configured cluster directly.
