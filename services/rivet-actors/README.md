# Rivet counter Actor demo

This is a small RivetKit backend intended for the `haytam-hggh` cluster. It follows Rivet's runner-image requirements: the cluster starts the registry as a native Actor node, the public pool listener uses `PORT`, and metrics stay on loopback.

## Actor

The `counter` Actor uses RivetKit's per-Actor SQLite database. Its `getCount` and `increment` actions are called with the stable key `atlas-demo` from the Atlas Cloudflare Worker. This is an isolated demo; it does **not** replace or coordinate the app's backup/restore Durable Object. The `journalBuffer` Actor stores encrypted API/audit envelopes for the Worker; it does not receive journal keys or plaintext and does not replace R2/Supabase as the sink.

## Local run

Requires Node.js 22.20 or newer.

```sh
npm ci
npm start
```

With no `RIVET_POOL` environment variable, RivetKit starts its local development engine. In a second terminal, `npm run demo:local` creates the `local-demo` counter and increments it once. `GET /health` and `GET /` return a liveness response on port 8080. In a Rivet cluster, `RIVET_POOL` selects the native Actor-node setup and Rivet injects the engine connection.

## Deploy to the requested cluster

Run from this directory with Docker available and after completing Rivet sign-in. The runner image must target `linux/amd64` and the saved image tarball must be no larger than 5 GiB; the CLI builds and uploads it for the cluster. If building the image manually, use `docker build --platform linux/amd64 -t atlas-rivet-actors .`.

```sh
npx --yes @rivetkit/cli login
npx --yes @rivetkit/cli deploy \
  --cluster haytam-hggh \
  --org haytam-kharbouchs-organization-g9p9 \
  --yes
```

The CLI builds the Docker image for the cluster and reports the `build_id`. The public pool URL is for this app's `/health` endpoint; it is **not** the actor API endpoint. Keep the returned `build_id` for rollback with `rivet deploy --cluster haytam-hggh --org haytam-kharbouchs-organization-g9p9 --build <build_id> --yes`.

Do not set `RIVET_ENDPOINT`, `RIVET_TOKEN`, `RIVET_POOL`, `PORT`, or `RIVET_USER_DATA_*` in the Rivet runner pool. Rivet supplies its reserved values at runtime. The app does not need any pool-specific secrets.

## Call the Actor through Atlas's Cloudflare Worker

The Worker exposes owner-only diagnostics for the registered Actors. `GET /api/admin/providers-health` performs read-only calls to `counter / atlas-demo` and `journalBuffer / journal-v1`; the Settings page no longer presents a synthetic journal write/read/ack probe. The older owner-only test endpoint `POST /api/admin/rivet/journal-buffer/probe` remains for isolated integration testing only; it writes to `settings-probe` and never calls R2 or Supabase.

The Atlas Worker's `wrangler.jsonc` now sets the non-secret `RIVET_ENDPOINT` to `https://haytamhgghts02-api.onrivet.dev`. Store the cluster token as a **new Cloudflare Worker secret** named `RIVET_TOKEN` (for example, from the repository root run `npx wrangler secret put RIVET_TOKEN --config wrangler.jsonc` and enter it at the secure prompt). Do not put the token in source, a client bundle, a command argument, or logs. This is separate from all existing API keys. Do not use the pool's public URL as `RIVET_ENDPOINT`.

The Worker calls `createClient({ endpoint, token })` server-side and never returns the token. Only the owner-authenticated API routes can call these isolated Rivet Actors. Do not expose the cluster admin token to the browser; it has full cluster access.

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
