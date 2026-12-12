# Rivet counter Actor demo

This is the RivetKit Actor service for the configured `haytam-hggh` cluster. It registers the Atlas `counter` demo and production `journalBuffer` actor. The Rivet v3 account used here has no runner pools; do not create or configure one for this service.

## Actor

The `counter` Actor uses RivetKit's per-Actor SQLite database. Its `getCount` and `increment` actions are called with the stable key `atlas-demo` from the Atlas Cloudflare Worker. This is an isolated demo; it does **not** replace or coordinate the app's backup/restore Durable Object. The `journalBuffer` Actor stores encrypted API/audit envelopes for the Worker; it does not receive journal keys or plaintext and does not replace R2/Supabase as the sink.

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

The Worker exposes owner-only diagnostics for the registered Actors. `GET /api/admin/providers-health` performs read-only calls to `counter / atlas-demo` and `journalBuffer / journal-v1`; the Settings page no longer presents a synthetic journal write/read/ack probe. The older owner-only test endpoint `POST /api/admin/rivet/journal-buffer/probe` remains for isolated integration testing only; it writes to `settings-probe` and never calls R2 or Supabase.

The Atlas Worker's `wrangler.jsonc` sets the non-secret `RIVET_ENDPOINT` to `https://haytamhgghts02-api.onrivet.dev`. Store the Worker's Actor-RPC credential as the Cloudflare Worker secret `RIVET_TOKEN`; it is separate from the deployment credential. The Worker uses it server-side for counter reads and journal queue read/write/ack/status actions. If Rivet only offers cluster-wide runtime access, treat this credential as highly privileged. Never put it in source, a client bundle, command arguments, logs, or chat.

The Rivet deployment workflow has a separate optional GitHub Actions secret `RIVET_CLOUD_TOKEN`. The pinned Rivet action requires a Rivet Cloud credential with cluster deployment access (not an Engine admin token), or it can use GitHub OIDC when the cluster trust is configured; the workflow already grants `id-token: write`. This is not a Cloudflare token. Cloudflare deployment/authentication is separate again: a Cloudflare API Token is only needed by the chosen Cloudflare deploy/migration tooling, while the Worker gets D1, R2, and Durable Object access through its bindings. Never add any of these credentials to the website/browser.

## JournalBuffer runtime

`JOURNAL_BUFFER_BACKEND=rivet` selects Rivet for new API/audit journal events. The Worker encrypts events before enqueue and keeps the encryption key and Supabase credentials server-side. Rivet stores only opaque `AJR1` ciphertext, stable paths, and destination metadata. The existing `*/15 * * * *` Worker schedule copies remaining Cloudflare Durable Object entries to Rivet without deleting their source, then drains Rivet to the configured Supabase or private R2 sink. The Worker acknowledges only after sink confirmation; stable event keys make retry and overlapping old/new delivery idempotent.

The original Cloudflare `JOURNAL_BUFFER` binding and alarm remain active for legacy backlog and rollback. The owner Settings health panel reports the active Rivet queue and legacy Cloudflare queue without returning journal contents. This code selection does not prove that the deployed Worker secrets, Rivet service version, or live sink are healthy; check the Settings health panel after both service and Worker deployments.

To run the local counter-route and JournalBuffer integration tests, use two terminals:

```sh
# Terminal 1, from services/rivet-actors/
npm start

# Terminal 2, from the repository root
RIVET_LOCAL_ENDPOINT=http://127.0.0.1:6420 npx vitest run worker/__tests__/rivet-counter.test.ts worker/__tests__/rivet-journal-buffer.test.ts
```

Without `RIVET_LOCAL_ENDPOINT`, the local integration cases are skipped. Do not direct production journal traffic to Rivet or declare the migration live until data import/export, retries, scheduling, access control, staging-sink tests, delivery, rollback, and cutover are approved and verified. The `counter` demo remains isolated from application data.
