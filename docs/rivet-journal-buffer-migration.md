# JournalBuffer → Rivet migration (staging prototype)

The separate optional Upstash shared-cache groundwork and staging-only setup are documented in [`rivet-upstash-staging-plan.md`](./rivet-upstash-staging-plan.md). Upstash is not part of the journal queue or migration path.

## Agreed scope

- Prototype a migration of the existing encrypted `JournalBuffer` queue to a RivetKit Actor.
- Keep the standalone Rivet counter demo as-is; it is not a production data migration.
- Do not migrate `NumberHub`, `RestoreHub`, `MobileHub`, `DemoHub`, or any other production Durable Object.

## Current checkpoint

A local-only `journalBuffer` Actor is registered beside the counter demo in `services/rivet-actors/`. It stores `AJR1` ciphertext and the existing stable event path/destination; actions implement bounded/idempotent batch enqueue, cursor-based reads, explicit per-event acknowledgement, failure-category metadata, and a metadata-only status response. `worker/__tests__/rivet-journal-buffer.test.ts` is an opt-in integration test against the local Rivet engine.

This does **not** move any queue record, change a Worker binding, configure a secret, call a Supabase project, deploy to Rivet, or send production events to the Actor. The existing Cloudflare `JOURNAL_BUFFER` class, object name `journal-v1`, and its alarm remain authoritative and unchanged. The local Actor has not yet been given a production consumer or the Rivet API access controls needed for rollout.

## Security boundary

The Rivet prototype stores opaque encrypted envelopes only. It must not receive `JOURNAL_ENCRYPTION_KEY`, `SUPABASE_JOURNAL_SECRET(_KEY)`, or journal plaintext. The Cloudflare Worker should remain the only component that decrypts events and calls `journalRpc`. Rivet access tokens must stay server-side and must never be exposed to the browser; the currently documented cluster token is highly privileged. The prototype contains no production credentials.

## Remaining work before any staging cutover

1. **Confirm the live source/destination contract.** Resolve existing Supabase schema, credential, retention, and queue-delivery issues first. Verify the dedicated journal RPCs and the 30-day cleanup job in a separate test project. The repository's mocked or local tests do not establish that a live project is ready.
2. **Finish the Worker adapter without changing production selection.** Add a server-only Rivet client path for enqueue/read/ack. Keep the current Durable Object path selectable and fail closed. Validate request/response size limits, authentication, stable event-key deduplication, partial acknowledgements, concurrent consumers, and sanitized errors.
3. **Design durable retry scheduling.** The current Durable Object owns a native alarm; this spike has no durable alarm. Choose and test a bounded Worker schedule/consumer (or another explicitly durable trigger), including fairness past poison events, retry backoff, lost acknowledgements, restarts, and backlog recovery. Do not use an in-process timer as a replacement for the alarm.
4. **Build and test a reversible queue export/import.** Preserve each pending path, ciphertext, destination, cursor, last-failure diagnostic, and the original encryption key. Compare exported/imported item counts and ciphertext hashes. Test migration while producers are active and while a sink acknowledgement is lost. Keep the original DO and its alarm intact for rollback; never recreate it under a different identity.
5. **Run isolated staging only.** Use a separate Rivet cluster/pool, Worker environment, encryption key, and dedicated Supabase project, with no production events. Exercise API and audit events, both destinations where applicable, batch limits, duplicate/conflicting IDs, outages, 401/403, 404/422 fallback, 429, partial sink acknowledgements, retention, alarms/schedule, restarts, and export/rollback. Monitor queue age/count, delivery latency, errors, cost, and duplicate policy.
6. **Obtain explicit cutover approval.** Define backlog-drain conditions, success/error thresholds, rollback triggers, operator ownership, and a tested reverse path. Only then consider routing new production events to Rivet. Keep the old queue and its key until every pending item is reconciled and the rollback window is closed.

## Local test

Start the service from `services/rivet-actors/`:

```sh
npm start
```

Then, from the repository root:

```sh
RIVET_LOCAL_ENDPOINT=http://127.0.0.1:6420 npx vitest run worker/__tests__/rivet-journal-buffer.test.ts
```

The test uses a throwaway Actor key and synthetic AES-GCM ciphertext. It verifies local persistence, idempotent retry, rejection of conflicting reuse without partial enqueue, cursor reads that do not implicitly acknowledge, explicit acknowledgement, and sanitized failure cleanup. It does not call Supabase or prove cluster durability, production isolation, alarm/retry delivery, or state migration.
