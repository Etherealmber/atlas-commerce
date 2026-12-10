# Rivet counter Actor demo

This is a small RivetKit backend intended for the `haytam-hggh` cluster. It follows Rivet's runner-image requirements: the cluster starts the registry as a native Actor node, the public pool listener uses `PORT`, and metrics stay on loopback.

## Actor

The `counter` Actor uses RivetKit's per-Actor SQLite database. Its `getCount` and `increment` actions are called with the stable key `atlas-demo` from the Atlas Cloudflare Worker. This is an isolated getting-started demo; it does **not** replace or coordinate the app's backup/restore Durable Object.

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

The Worker has an owner-only demo API:

- `GET /api/admin/rivet/counter`
- `POST /api/admin/rivet/counter/increment` with `{"amount": 1}` (integer from 1 to 1000)

The Atlas Worker's `wrangler.jsonc` now sets the non-secret `RIVET_ENDPOINT` to `https://haytamhgghts02-api.onrivet.dev`. Store the cluster token as a **new Cloudflare Worker secret** named `RIVET_TOKEN` (for example, from the repository root run `npx wrangler secret put RIVET_TOKEN --config wrangler.jsonc` and enter it at the secure prompt). Do not put the token in source, a client bundle, a command argument, or logs. This is separate from all existing API keys. Do not use the pool's public URL as `RIVET_ENDPOINT`.

The Worker calls `createClient({ endpoint, token })` server-side and never returns the token. Only the owner-authenticated API route can call this demo Actor. Do not expose the cluster admin token to the browser; it has full cluster access.

## JournalBuffer migration spike (local only)

The local registry also includes a separate `journalBuffer` Actor as the first migration step for Atlas's existing encrypted journal outbox. This is a storage/API spike only: the production Worker still uses its Cloudflare `JOURNAL_BUFFER` Durable Object, existing queue entries and alarms remain there, and no production binding or traffic has been changed.

The spike stores only the existing `AJR1` ciphertext envelopes and their stable event paths/destinations. It does not receive the journal encryption key or Supabase credentials. Its actions support bounded, idempotent enqueue, cursor-based reads, explicit acknowledgement, sanitized failure categories, and pending status. The Worker must remain responsible for decrypting events and calling the existing Supabase/R2 sink. A scheduled Worker consumer, live sink tests, import/export for existing DO records, delivery/rollback verification, and cutover are **not implemented**.

To run the local Actor integration test, use two terminals:

```sh
# Terminal 1, from services/rivet-actors/
npm start

# Terminal 2, from the repository root
RIVET_LOCAL_ENDPOINT=http://127.0.0.1:6420 npx vitest run worker/__tests__/rivet-journal-buffer.test.ts
```

Without `RIVET_LOCAL_ENDPOINT`, the integration case is skipped. Do not deploy this Actor or switch production traffic until the remaining data, retry, scheduling, access-control, staging-Supabase, and rollback work is approved and verified. The existing `counter` demo remains isolated and unchanged.
