# JournalBuffer on Rivet

## Runtime behavior

The production Worker config selects `JOURNAL_BUFFER_BACKEND=rivet` for new API and audit journal events. The Cloudflare `JOURNAL_BUFFER` Durable Object binding remains deployed so its existing queue and alarm can drain any legacy records and remain available for rollback; new writes do not silently fall back to Cloudflare if Rivet is unavailable.

The Worker encrypts each journal envelope with the existing `JOURNAL_ENCRYPTION_KEY` before sending it to the `journalBuffer / journal-v1` Actor. Rivet stores only opaque `AJR1` ciphertext, stable event paths, and the destination. It never receives the encryption key, journal plaintext, or Supabase credentials. The existing Worker cron trigger at `*/15 * * * *` runs a bounded consumer. The Worker decrypts server-side, sends events to the configured Supabase or private R2 sink, and acknowledges queue entries only after sink confirmation. Stable event keys make retries idempotent.

During cutover, the scheduled Worker also pages through any remaining Cloudflare Durable Object entries and copies them to Rivet without deleting the source. The Durable Object's existing alarm remains active until its queue drains. This preserves a rollback path; if both consumers race, stable sink keys and conditional R2 writes make the duplicate delivery idempotent.

`JOURNAL_ARCHIVE_MODE=supabase` remains the sink selection; Rivet replaces only the encrypted queue. Backup snapshots still use the existing `RestoreHub` Durable Object for coordination and encrypted R2 objects for storage. An HTTP `202` from `/api/cron/backup-execute` confirms queue acceptance only; it does not confirm a saved snapshot. Use authenticated `GET /api/cron/backup-status` or Settings → Database → Sauvegarde & restauration to inspect the terminal job result and R2 listing.

## Settings health

The owner-only Settings → Database page no longer offers a synthetic Rivet write/read/ack probe. Its read-only provider panel makes real RPC reads against the Atlas `counter` and production `journalBuffer` Actors and sends a read-only `PING` to Upstash when credentials are configured. It shows the selected backend, actor availability, Rivet queue depth/age/failure category, Upstash connectivity, and the legacy Cloudflare queue status without returning provider credentials or journal content.

Only the `counter` and `journalBuffer` Actors are registered by this repository's Rivet service. Other Actors shown in the Rivet dashboard are not claimed healthy by this page.

## Secrets and deployment

- `RIVET_ENDPOINT` is a non-secret Worker variable pinned to the configured Rivet API host.
- `RIVET_TOKEN` is a server-side Cloudflare Worker secret. Never expose it in Git, browser code, logs, or chat.
- `JOURNAL_ENCRYPTION_KEY` and the Supabase journal credential remain Worker secrets; neither is sent to Rivet.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` remain Worker secrets. Upstash is an independent shared read-cache backend, not the journal queue or backup store.

The repository selects Rivet in Wrangler, but this code change cannot verify whether the live Worker secrets, deployed Actor build, or production RPCs are valid. The Settings health panel provides that check after the Worker and Actor service versions are deployed. Keep the Cloudflare Durable Object binding until its legacy queue is empty and the rollback window has passed.

The Rivet service is deployed separately by the manual workflow in `.github/workflows/rivet-deploy.yml`. The Worker is not deployed by that workflow. Do not expose Rivet tokens in workflow inputs or create any runner-pool configuration; the deployed Rivet v3 setup is operated through its configured cluster.
