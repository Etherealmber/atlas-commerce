# Atlas Rivet Actors

This is the RivetKit Actor service for the configured `haytam-hggh` cluster. It registers the Atlas `counter` demo, production `journalBuffer`, isolated business-demo `demoHub`, `restoreCoordinator`, the short-lived `authQr` session Actor, and the `readCache` Actor for hot shared cache entries. The Rivet v3 account used here has no runner pools; do not create or configure one for this service. Restore/backup job reservations, status and executor leases are durable in Rivet. Cloudflare's `* * * * *` Worker trigger claims one job at a time and performs the D1/R2 work with Worker bindings; the external backup scheduler only enqueues a job and must still poll for a terminal result. The former `RestoreHub` binding is retired. No site-wide write fence is implemented: coordinator leases supervise restore/backup jobs but do not stop ordinary application writers or guarantee quiescence.

## Actor

The service registers six Actors:

- `counter` uses RivetKit's per-Actor SQLite database. Its `getCount` and `increment` actions are called with the stable key `atlas-demo` from the Atlas Cloudflare Worker.
- `journalBuffer` stores encrypted API/audit envelopes for the Worker; it does not receive journal keys or plaintext and does not replace R2/Supabase as the sink.
- `demoHub` is the isolated business-demo backend. Each fingerprint gets a separate Rivet actor with its own SQLite database; the Worker replays the application migrations, seeds fictional business data, and exposes a D1-compatible proxy to existing web and Android routes. Session activity extends a 15-minute idle deadline and Rivet schedules the wipe. Network quotas and the legacy R2 cleanup cursor are also held in separate demoHub actors. This migration replaces the old Cloudflare `DemoHub` class. Number allocation now uses atomic D1 sequences; profile/mobile state and Agent quota paths no longer call their former DO bindings.
- `restoreCoordinator` stores the singleton restore reservation, scheduled-backup queue, status records and a fenced worker lease in Rivet's SQLite database. It does not receive D1 or R2 bindings. A once-per-minute Cloudflare Worker trigger claims at most one job, then runs the atomic D1 restore or scheduled backup using the Worker's own bindings. A lost lease can be reclaimed; restore commit markers prevent an uncertain D1 commit from being blindly repeated. The site-wide write fence remains unimplemented.
- `authQr` stores expiring QR login state and device-claim metadata, plus a short reservation for desktop-v3 exchange retries. It does not store D1 DPoP replay records or desktop sessions; D1 remains authoritative for those. QR routes use bounded Actor RPCs and fail closed if this Actor is unavailable, without falling back to a D1 QR table. Old rows are pruned opportunistically when new QR sessions are created (after they have been expired for at least one hour).
- `readCache` is the shared hot-read cache keyed by `atlas-read-cache-v1`. Entries are JSON strings with short TTLs, bounded size and count, stored in Actor SQLite. The Worker reads it before Upstash when `RIVET_READ_CACHE_BACKEND=rivet`; Upstash still owns cache generations invalidation and remains the fallback read/write store. A failed or absent Actor opens a 60-second in-isolate circuit breaker and cache reads continue from Upstash.

The demo actor's migration bundle is generated from `migrations/*.sql` by `npm run gen:demo-migrations` into both the Worker TypeScript bundle and `demo-migrations.js`; the sync test checks both outputs. Deploy this service before enabling Worker code that relies on `demoHub` or `authQr`. For `readCache`, deploy the Actor service before relying on the Rivet read path; the Worker falls back to Upstash until the Actor is available. `RIVET_TOKEN` remains a Worker secret and must never be placed in the browser or committed to source.

## Local run

Requires Node.js 22.20 or newer.

```sh
npm ci
npm start
```

`npm start` runs RivetKit's local development engine. In a second terminal, `npm run demo:local` creates the `local-demo` counter and increments it once. `GET /health` and `GET /` return a liveness response on port 8080. This local run is separate from deployment to the configured Rivet v3 cluster.

## Deploy to the requested cluster

Run from this directory with Docker available and after completing Rivet sign-in. The runner image must target `linux/amd64` and the saved image tarball must be no larger than 5 GiB; the CLI builds and uploads it for the cluster. If building the image manually, use `docker build --platform linux/amd64 -t atlas-rivet-actors .`.

```sh
npx --yes @rivetkit/cli login
npx --yes @rivetkit/cli deploy \
  --cluster haytam-hggh \
  --org haytam-kharbouchs-organization-g9p9 \
  --yes
```

The CLI builds the Docker image for the cluster and reports the `build_id`. Any returned public app/health URL is **not** the Actor API endpoint. Keep the returned `build_id` for rollback with `rivet deploy --cluster haytam-hggh --org haytam-kharbouchs-organization-g9p9 --build <build_id> --yes`.

The current pinned GitHub deploy action also checks `runner-pools/default`; a previous rollout failed there because this account has no runner pools. Do not create a pool or assume a token fixes that. Keep that workflow manual-only until its no-pool deploy path is verified.

Do not add a runner pool or pool-specific configuration for this service. `RIVET_ENDPOINT` and `RIVET_TOKEN` belong only to the Atlas Cloudflare Worker's server-side runtime configuration, not to this Actor service or browser code.

## Call the Actor through Atlas's Cloudflare Worker

The Worker exposes owner-only diagnostics for selected registered Actors. `GET /api/admin/providers-health` performs read-only `health` probes for `counter / atlas-demo`, `journalBuffer / journal-v1`, `demoHub / provider-health`, `restoreCoordinator / atlas-restore-coordinator-v1`, `authQr / atlas-auth-qr-v1`, and `readCache / atlas-read-cache-v1`. The Settings panel shows each Actor status and whether the Rivet read cache is selected, so the `readCache` Actor can be confirmed live before enabling it. The Settings page no longer presents a synthetic journal write/read/ack probe. The older owner-only test endpoint `POST /api/admin/rivet/journal-buffer/probe` remains for isolated integration testing only; it writes to `settings-probe` and never calls R2 or Supabase.

The Atlas Worker's `wrangler.jsonc` sets the non-secret `RIVET_ENDPOINT` to `https://haytamhgghts02-api.onrivet.dev`. Store the Worker's Actor-RPC credential as the Cloudflare Worker secret `RIVET_TOKEN`; it is separate from the deployment credential. The Worker uses it server-side for counter reads, journal queue read/write/ack/status actions, restore/backup job coordination, and `authQr` session actions. If Rivet only offers cluster-wide runtime access, treat this credential as highly privileged. Never put it in source, a client bundle, command arguments, logs, or chat.

The Rivet deployment workflow has a separate optional GitHub Actions secret `RIVET_CLOUD_TOKEN`. The pinned Rivet action requires a Rivet Cloud credential with cluster deployment access (not an Engine admin token), or it can use GitHub OIDC when the cluster trust is configured; the workflow already grants `id-token: write`. This is not a Cloudflare token. Cloudflare deployment/authentication is separate again: a Cloudflare API Token is only needed by the chosen Cloudflare deploy/migration tooling, while the Worker gets D1, R2, and Durable Object access through its bindings. Never add any of these credentials to the website/browser.

## JournalBuffer runtime

`JOURNAL_BUFFER_BACKEND=rivet` selects Rivet for every new API/audit journal event. The Worker encrypts events before enqueue and keeps the encryption key and Supabase credentials server-side. Rivet stores only opaque `AJR1` ciphertext, stable paths, and destination metadata. The existing `*/15 * * * *` Worker schedule drains Rivet to the configured Supabase or private R2 sink. The Worker acknowledges only after sink confirmation; stable event keys make retries idempotent.

The active Worker has no Cloudflare `JOURNAL_BUFFER` binding, legacy queue-copy path, or fallback. Historical Cloudflare DO queue contents are not read or imported by the new runtime. The owner Settings health panel reports the Rivet queue without returning journal contents. Config selection does not prove that the deployed Worker secrets, Rivet service version, or live sink are healthy; check the Settings health panel after both service and Worker deployments.

To run the local counter-route and JournalBuffer integration tests, use two terminals:

```sh
# Terminal 1, from services/rivet-actors/
npm start

# Terminal 2, from the repository root
RIVET_LOCAL_ENDPOINT=http://127.0.0.1:6420 npx vitest run worker/__tests__/rivet-counter.test.ts worker/__tests__/rivet-journal-buffer.test.ts
```

Without `RIVET_LOCAL_ENDPOINT`, the local integration cases are skipped. The Worker configuration selects Rivet for new production journal events, but repository selection and local tests do not prove the deployed service, credentials, scheduler, or Supabase sink are healthy. Verify the owner-only Settings health/status after the Worker and Actor service are deployed. Historical Cloudflare DO queues and D1/R2 journal history are not imported, and this runtime has no automatic rollback or legacy queue fallback; handle any required historical recovery separately. The `counter` demo remains isolated from application data.
