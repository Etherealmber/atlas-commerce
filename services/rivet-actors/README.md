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
