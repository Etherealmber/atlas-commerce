# Rivet + Upstash staging plan

## Starting point

- **Rivet** is for the isolated stateful Actor experiment. The `counter` and `journalBuffer` Actors in `services/rivet-actors/` are not production cutovers. The owner-only JournalBuffer probe writes, reads, and acknowledges one synthetic encrypted envelope; it does not read the Cloudflare `JOURNAL_BUFFER`, deliver to Supabase/R2, or migrate existing queue records.
- **Upstash Redis** is a separate optional shared-cache provider. It is not the journal store, queue, source of truth, or a replacement for Rivet Actors.
- The application currently uses Cloudflare KV for more than read caching. Rate limits, restore handoff/job metadata, Agent proposals, and other operational paths remain on Cloudflare KV.

## Code added for the first cache step

The generic read-through cache (`doCacheGet` / `doCachePut`) and the `/api/settings` cache can use Upstash's HTTPS REST API when `CACHE_BACKEND=upstash` is explicitly set. No value is selected by default: without that flag, the existing Cloudflare KV behavior stays in place. If Upstash is selected but its credentials are missing/invalid or the provider is unavailable, cache failures degrade to in-isolate memory and cache misses; application reads still come from the existing database. There is no automatic Redis-to-KV fallback that could conceal a bad staging setup.

The Upstash REST client sends only bounded `GET`, `SET ... EX`, and an atomic Lua generation bump over HTTPS. Redirects are rejected, requests have a short timeout, response errors are sanitized, and cache values are capped. Cache keys include the current demo data scope. These cache entries can contain business read data (for example, dashboard, catalog, client, invoice, and employee list responses), so use only synthetic/non-production data in the first test.

## Isolated setup — do not enable on production

1. Create a dedicated Upstash Redis database for staging; do not reuse a personal/shared database or any production cache.
2. In the **staging Cloudflare Worker only**, set the non-secret variable `CACHE_BACKEND=upstash` and add the server-side secrets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Cloudflare's secret manager. The endpoint must be the HTTPS REST URL ending in `.upstash.io`. Never put either value in Vite/client variables, `wrangler.jsonc`, Git, a URL, logs, or chat.
3. Deploy the staging Worker with a separate D1 dataset and use only synthetic accounts/business records. Verify the worker still functions if Upstash is unreachable or misconfigured; cache lookup failures must simply become misses.
4. Observe hit/miss latency, request/command counts, Redis memory/TTL, D1 reads, and mutation invalidation across multiple Worker isolates. In particular, verify `EVAL` is allowed by the selected Upstash database and that `cache:gen` advances after a successful business write.
5. Keep `CACHE_BACKEND` unset or `cloudflare` in production until the owner explicitly approves a production plan, data handling review, cost/region review, and rollback test. Revert the staging variable to use the existing Cloudflare KV backend.

The provider switch is deliberately limited to the generic shared read cache and settings cache. It does **not** migrate Cloudflare KV rate limits, restore/backup state, Agent proposals, the public GitHub profile cache, or other direct `CACHE` consumers. Those need separate contracts and tests before any wider replacement.

## Rivet rollout gates

The screenshot's red message means the current Rivet Actor bridge did not complete its request. The probe depends on a deployed `services/rivet-actors` build containing the `counter`/`journalBuffer` registry and a server-side Cloudflare Worker secret named `RIVET_TOKEN`, matching the endpoint configured in `RIVET_ENDPOINT`. Upstash does not repair Rivet connectivity; the two providers are independently configured.

Before any journal queue cutover, follow the stricter checklist in [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md): implement a server-only staging adapter and durable consumer/retry schedule, test the real sink in an isolated project, export/import and compare every pending ciphertext/key, test concurrent writes and lost acknowledgements, preserve the original Durable Object/alarm for rollback, and obtain explicit cutover approval. Production remains on the Cloudflare `JOURNAL_BUFFER` until those gates are complete.
