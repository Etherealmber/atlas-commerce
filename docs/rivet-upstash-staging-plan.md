# Rivet + Upstash operations

## Selected providers in the Worker config

- **Rivet** is selected for all new encrypted journal-buffer writes with `JOURNAL_BUFFER_BACKEND=rivet`. The Worker drains the `journalBuffer / journal-v1` Actor on the existing 15-minute schedule and sends events to the configured Supabase or private R2 sink. There is no legacy Cloudflare `JOURNAL_BUFFER` binding, queue-copy path, or fallback. See [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md).
- **Rivet `authQr`** is the authoritative short-lived state store for web and desktop-v3 QR login sessions. D1 remains authoritative for desktop request state, DPoP replay protection, and resulting sessions. If the Actor is unavailable, the Worker fails QR operations closed instead of falling back to D1.
- **Upstash Redis** is selected by `CACHE_BACKEND=upstash` only for shared read-through/settings caching. Cloudflare KV remains in use for direct operational consumers such as rate limits and some short-lived control state. Upstash is not the journal store, backup store, or source of truth.
- These config flags show intended selection, not live connectivity. The owner-only Settings health panel performs real, read-only Rivet Actor RPCs and an Upstash `PING` without exposing credentials.
- Restore and scheduled-backup job coordination is registered as Rivet's `restoreCoordinator`; the Worker minute trigger claims a leased job and performs D1/R2 work. Wrangler's published Durable Object migration history remains in order and ends with `v9-remove-restore-hub`, which retires the former binding. Existing RestoreHub job state is not imported by this code. The coordinator does not provide a site-wide write fence.

## Upstash REST contract

The Worker uses the HTTPS REST endpoint from the Upstash console and authenticates with `Authorization: Bearer <token>`. A zero-import Rust/WASM core builds the JSON command arrays and validates response shapes/statuses; the Worker supplies platform `fetch`, bounded streaming, and timeout handling. The provider's REST API supports `PING`; the Worker sends `['PING']`, accepts only the `PONG` result, and does not write a test key. Redirects are not followed, response size and request time are bounded, and the status response never includes the URL or token.

`UPSTASH_REDIS_REST_TOKEN` is the cache's read/write credential. `UPSTASH_REDIS_REST_READONLY_TOKEN` is optional and used only for an independent health `PING` when it is nonblank. If it is missing or blank after trimming, the read probe reuses the read/write token and reports `readTokenMode: "fallback_rw"`; it reuses the read/write probe result rather than making a duplicate request. A separately configured read-only probe never makes the cache healthy if its read/write token is absent or rejected. The owner-only health route trims all three Worker bindings before validation/use, measures fetch-to-response round-trip time, and returns allowlisted diagnostics (`stage`, HTTP status, Worker-binding credential source, stable safe reason, and read-token mode). Fetch exception text and upstream response bodies are discarded. Upstash values are resolved from Worker environment bindings only; this code has no D1 settings, masking, or decryption fallback.

Official provider references:

- [Upstash Redis REST API](https://upstash.com/docs/redis/features/restapi) — REST URL/token, bearer authorization, and JSON command requests.
- [PING command](https://upstash.com/docs/redis/commands/connection/ping) — an argument-free health check returns `PONG`.

The repository verifies the URL shape and request/response contract with mocked tests. A live connection is confirmed only when the owner Settings panel reports `PING` connected after the Worker secrets are configured; repository tests do not read or reveal those secret values.

## Shared cache reads, writes, and zero-usage diagnostics

Only `worker/lib/cache.ts`'s shared read-through helpers use Upstash. Eligible route fills write JSON through REST `SET <scoped-key> <value> EX <ttl-seconds>`; the TTL is clamped by the cache helper (generally 120–3600 seconds for route caches, up to 24 hours for settings). A missing `cache:gen` key intentionally means generation 1, so the first cache fill can write immediately. Business mutations invalidate generations through an atomic Redis `EVAL` that advances `cache:gen`.

The current cache-fill routes/features include stable `/api/products` list variants; `/api/clients`, `/api/vendors`, `/api/invoices`, `/api/bills`, `/api/receipts`, `/api/employees`, `/api/inventory/locations`, `/api/categories`, `/api/units`, and `/api/expenses`; `/api/dashboard`, `/api/nav-badges`, `/api/metrics/daily`, and `/api/settings`; and `/api/mobile-actions`, `/api/mobile-actions/stats`, and `/api/hub/snapshot`. Some list routes bypass caching for searches, fresh reads, unsupported roles, or other non-cacheable query shapes. Successful fills use `SET`; invalidations use `EVAL`. Other direct `CACHE` binding consumers—including rate-limit counters, restore handoff/job state, assist proposal state, function-specific caches such as `auditExplain`, and cache diagnostics—remain on Cloudflare KV and are not redirected to Upstash.

There is no unconditional cache write and the provider-health PING is read-only. Consequently, zero Upstash writes/storage can be normal before eligible API traffic has filled keys, when no mutation has invalidated a generation, or after short TTLs expire. More importantly, if the required read/write URL/token are missing/invalid or the compiled Rust/WASM protocol core is absent, the explicitly selected Upstash backend becomes memory-only; many guarded cache routes then skip the shared cache entirely. A read-only token alone cannot enable cache writes. `CACHE_BACKEND=upstash` is already in `wrangler.jsonc`; deploy the Worker with `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` set and build/deploy through `npm run deploy` (which compiles/verifies the Rust/WASM artifact). Keep the Cloudflare KV binding for its direct operational users; no additional Upstash Worker binding is needed.

The owner-only `/api/admin/providers-health` response exposes aggregate hits, misses, errors, successful/failed/skipped provider writes for the responding Worker isolate only. Successful writes count cache `SET`/generation `EVAL` (or KV `put` when KV is selected); counters are not deployment-wide Upstash totals and include no keys, values, byte counts, tokens, or exception/upstream text. The health PING itself does not change them.

## Data and security boundaries

The Upstash shared cache can contain business read responses. Its health check only issues `PING`; it does not write a test key. Cache failures remain cache misses and do not switch direct Cloudflare KV operations to Redis.

Rivet receives encrypted `AJR1` journal envelopes, stable event keys, and destination metadata for the journal buffer. Its `authQr` Actor separately stores QR tokens, status, expiry, request IDs, and the claiming device's fingerprint/user-agent/IP, plus a short desktop-exchange reservation. It does not receive D1 DPoP replay records or desktop session tokens; those remain in D1. QR rows are pruned opportunistically when new QR sessions are created, after at least one hour past expiry (so an idle Actor may retain old rows longer). The Worker keeps journal encryption keys and Supabase credentials server-side, decrypts events only in the Worker, and acknowledges journal records only after sink confirmation. Rivet and Upstash are separate providers with separate credentials.

## Credential checklist

| Credential | Where it belongs | What it does | Scope guidance |
| --- | --- | --- | --- |
| `RIVET_CLOUD_TOKEN` | Optional GitHub Actions secret | Used by the manual Rivet Actor deployment workflow when configured | The action accepts a Rivet Cloud deployment credential (not an Engine admin token) with the narrowest build/deploy scope available. If omitted, GitHub OIDC can be used after the cluster trusts the repository/workflow. It is not the Worker's runtime token. |
| `RIVET_TOKEN` | Cloudflare Worker secret | Authenticates server-side Worker RPCs to Rivet | Must permit counter reads, journal queue read/write/ack/status, restore/backup coordination, and `authQr` session actions. Treat it as cluster-privileged if Rivet does not offer a narrower runtime token. |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions secret or local Wrangler auth | Cloudflare Worker deployment, secret configuration, or D1 migration workflows | Separate from Rivet. Workers Scripts edit is for Worker deploy/secret updates; add D1 edit only where a workflow applies D1 migrations. Prefer account-scoped API Tokens, never a Global API Key. |
| `JOURNAL_ENCRYPTION_KEY` | Cloudflare Worker secret | Encrypts/decrypts journal envelopes inside the Worker | Never send it to Rivet, GitHub workflow inputs, or the browser. |
| `SUPABASE_JOURNAL_SECRET` or `SUPABASE_JOURNAL_SECRET_KEY` | Cloudflare Worker secret | Worker-to-Supabase journal sink writes | Not required by the Rivet deploy workflow; never send it to Rivet. |
| `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` | Cloudflare Worker bindings/secrets | REST endpoint and read/write access for shared read-through/settings cache | The write-capable token is required for the selected Upstash cache. Do not store in D1 or expose to the browser. |
| `UPSTASH_REDIS_REST_READONLY_TOKEN` | Optional Cloudflare Worker secret | Independent read-only health `PING` when nonblank | Never used by cache reads/writes; missing/blank uses the read/write token for the read probe (`readTokenMode: "fallback_rw"`). |

The current `.github/workflows/rivet-deploy.yml` passes `RIVET_CLOUD_TOKEN` to the action if that GitHub secret is set; with it unset, the action can use GitHub OIDC because the workflow grants `id-token: write`, provided the cluster trust is configured. The action deploys the Rivet Actor service only; it does not deploy the Cloudflare Worker. The Worker is deployed separately through the configured Cloudflare path. The Settings page does not need provider API keys: the browser calls owner-authenticated Worker routes, and secrets stay server-side.

**Known deployment gate:** the pinned third-party action queries `runner-pools/default` during deployment verification. This Rivet v3 setup has no runner pools, and a previous rollout failed at that step. Do not create a pool or assume credentials fix the incompatibility; keep the workflow manual-only until a no-pool path is verified.

`RIVET_ENDPOINT` and `JOURNAL_BUFFER_BACKEND` are non-secret Worker variables. Configure provider secrets through the secure provider UI or a trusted secret prompt, never in source code, workflow inputs, URLs, or chat. The repository does not read or reveal their values.

## Deployment and operational checks

Deploy the Rivet Actor service and the Cloudflare Worker separately, with the Actor registry containing `authQr` before enabling the Worker QR routes. After both are deployed, verify the registered `counter`, production `journalBuffer`, isolated `demoHub`, `restoreCoordinator`, and Upstash PING in Settings → Database → Rivet & Upstash. The provider-health panel does not currently probe `authQr`; run a staging QR lifecycle (create, claim, approve/deny, desktop exchange, expiry, and D1-failure retry) before production rollout. The Worker returns a bounded failure when the Actor is unavailable and does not use a D1 QR fallback. Confirm journal sink delivery separately; the health panel's journal status is a bounded queue read, not a delivery receipt, and coordinator health does not prove that a restore or backup completed. The Rivet v3 setup used here has no runner pools; do not create or configure one.

The user-facing `202 Accepted` from `/api/cron/backup-execute` is not evidence of a completed backup. Backup snapshots remain encrypted R2 objects; Rivet's `restoreCoordinator` persists the job while the Worker minute trigger executes it. Inspect `/api/cron/backup-status?job_id=<job_id>` or Settings → Database → Sauvegarde & restauration for the matching terminal job state and actual R2 listing.
