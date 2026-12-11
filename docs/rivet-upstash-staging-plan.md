# Rivet + Upstash staging plan

## Starting point

- **Rivet** is for the isolated stateful Actor experiment. The `counter` and `journalBuffer` Actors in `services/rivet-actors/` are not production cutovers. The owner-only JournalBuffer probe writes, reads, and acknowledges one synthetic encrypted envelope; it does not read the Cloudflare `JOURNAL_BUFFER`, deliver to Supabase/R2, or migrate existing queue records.
- **Upstash Redis** is a separate optional shared-cache provider. It is not the journal store, queue, source of truth, or a replacement for Rivet Actors.
- The application currently uses Cloudflare KV for more than read caching. Rate limits, restore handoff/job metadata, Agent proposals, and other operational paths remain on Cloudflare KV.

## Code added for the first cache step

The generic read-through cache (`doCacheGet` / `doCachePut`) and the `/api/settings` cache can use Upstash's HTTPS REST API when `CACHE_BACKEND=upstash` is explicitly set. No value is selected by default: without that flag, the existing Cloudflare KV behavior stays in place. If Upstash is selected but its credentials are missing/invalid or the provider is unavailable, cache failures degrade to in-isolate memory and cache misses; application reads still come from the existing database. There is no automatic Redis-to-KV fallback that could conceal a bad staging setup.

The Upstash REST client sends only bounded `GET`, `SET ... EX`, and an atomic Lua generation bump over HTTPS. Redirects are rejected, requests have a short timeout, response errors are sanitized, and cache values are capped. Cache keys include the current demo data scope. These cache entries can contain business read data (for example, dashboard, catalog, client, invoice, and employee list responses), so use only synthetic/non-production data in the first test.

## Isolated setup — do not enable on production

Required configuration for the **staging Cloudflare Worker only**:

| Name | Where | Value |
| --- | --- | --- |
| `CACHE_BACKEND` | Worker variable (not a secret) | `upstash` |
| `UPSTASH_REDIS_REST_URL` | Worker secret | The HTTPS REST URL for the dedicated staging database, ending in `.upstash.io` |
| `UPSTASH_REDIS_REST_TOKEN` | Worker secret | A write-capable REST token that permits `GET`, `SET`, and `EVAL`; do not use a read-only token |

1. Create a dedicated Upstash Redis database for staging; do not reuse a personal/shared database or any production cache. Copy its REST URL and write-capable REST token from the Upstash console directly into the staging Worker’s secret settings.
2. This checkout does **not** define an isolated `env.staging` in `wrangler.jsonc`: its top-level Worker is production, and the `previews` config intentionally has no data bindings. Do not set `CACHE_BACKEND=upstash` at the top level or run a secret command against the default production Worker. First use a separate staging Worker with its own D1, KV, R2, and DO resources and synthetic records. Before any staging restore test, create a dedicated staging Cloudflare KV namespace and bind it to that Worker under the exact name `CACHE`; verify its namespace ID is different from production. Never bind, share, or point staging at the production `CACHE` namespace, and do not run a restore test until the isolated binding is in place.
3. Deploy that staging Worker only after those isolated bindings are in place. Verify the app still functions if Upstash is unreachable or misconfigured; cache lookup failures must simply become misses.
4. Observe hit/miss latency, request/command counts, Redis memory/TTL, D1 reads, and mutation invalidation across multiple Worker isolates. In particular, verify `EVAL` is allowed by the selected Upstash database and that `cache:gen` advances after a successful business write.
5. Keep `CACHE_BACKEND` unset or `cloudflare` in production until the owner explicitly approves a production plan, data handling review, cost/region review, and rollback test. Revert the staging variable to use the existing Cloudflare KV backend.

The provider switch is deliberately limited to the generic shared read cache and settings cache. It does **not** migrate Cloudflare KV rate limits, restore/backup state, Agent proposals, the public GitHub profile cache, or other direct `CACHE` consumers. Those need separate contracts and tests before any wider replacement.

## Rivet deployment from GitHub Actions

`.github/workflows/rivet-deploy.yml` is a manual-only deployment for the RivetKit 3.1.3 Actors service. It runs on GitHub’s hosted runner, builds `services/rivet-actors/Dockerfile`, and deploys to cluster `haytam-hggh` only when manually dispatched from `main` with the confirmation input checked. No Rivet token is stored in GitHub: the workflow uses GitHub OIDC, which requires a one-time **Deploy** trust in the Rivet cluster for repository `Etherealmber/atlas-commerce`, ref `refs/heads/main`, and workflow `rivet-deploy.yml`.

The workflow needs **no GitHub Actions secrets**. The Cloudflare Worker’s `RIVET_TOKEN` is separate; keep it only as a Worker secret for the Worker-to-Rivet calls. This workflow deploys the Actors service; it does not deploy the Cloudflare Worker or migrate/cut over the production JournalBuffer.

## Secret separation

- Rivet deploy workflow: no GitHub secret when the cluster OIDC trust is configured.
- Atlas Cloudflare Worker: `RIVET_TOKEN` (Rivet admin token), server-side only.
- Staging cache Worker: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` as Worker secrets, plus the non-secret `CACHE_BACKEND=upstash` variable.
- Do not put any of these values in Git, workflow YAML, client code, logs, or chat. I cannot create the Upstash database or know its generated credentials; get those two values from the Upstash console and set them directly in the isolated staging Worker.

## Rivet rollout gates

The Rivet dashboard API endpoint and admin token do not run an Actor service by themselves. The cluster must have a deployed `services/rivet-actors` build containing the `counter`/`journalBuffer` registry; the GitHub workflow prepares that deployment path. The Atlas Worker still calls the Rivet API endpoint from `RIVET_ENDPOINT` using the server-side Worker secret `RIVET_TOKEN`. Upstash does not repair Rivet connectivity; the two providers are independently configured.

Before any journal queue cutover, follow the stricter checklist in [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md): implement a server-only staging adapter and durable consumer/retry schedule, test the real sink in an isolated project, export/import and compare every pending ciphertext/key, test concurrent writes and lost acknowledgements, preserve the original Durable Object/alarm for rollback, and obtain explicit cutover approval. Production remains on the Cloudflare `JOURNAL_BUFFER` until those gates are complete.
