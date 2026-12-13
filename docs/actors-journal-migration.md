# Historical JournalBuffer Durable Object adapter experiment

## Current production path

The production Worker now sends new API/audit journal events to Rivet's `journalBuffer / journal-v1` Actor after encrypting them in the Worker. A bounded Worker schedule drains the queue to the selected Supabase or private R2 sink and acknowledges only after sink confirmation. See [`rivet-journal-buffer-migration.md`](./rivet-journal-buffer-migration.md) for the active architecture and operational gates.

The active Worker has no binding or request path for the legacy Cloudflare `JournalBuffer` Durable Object, and the Rivet drain does not import its historical queue. Its class remains exported from `worker/index.ts` solely for compatibility with the existing Cloudflare namespace; this is not a live application binding or a queue migration. `worker/durable/JournalBuffer.ts` remains available for that compatibility and local tests/reference. Do not infer that old Cloudflare queue entries are migrated, monitored, or safely available for rollback. Historical D1/R2 journal records are also not imported or deleted.

This file documents an earlier **local-only prototype**. It is not a deployment guide for production and does not describe the current Worker configuration.

## Historical local test

Run `npm ci && npm run test:actors-journal`. The experiment uses a temporary local Miniflare/workerd instance with an isolated local R2 bucket as a deterministic test double. It exercises the old class, swaps the local script to an Actors subclass with the same class name and namespace, then rolls back to the original class. It checks preservation of one queued ciphertext, a pending native alarm, duplicate/conflicting enqueue semantics, and delivery after rollback; it separately tests an alarm firing while the adapter is active. This is not a Supabase integration test or proof of Cloudflare production upgrade/rollback behavior.

The adapter delegates `fetch` and native `alarm` to the existing implementation. It preserves the old storage keys, encryption, queue batching, idempotency, and alarm scheduling. It does not replace those with typed Actors RPC, `@Persist`, multi-alarms, or the retry helper. These experiments do not authorize running Actors tooling against production.

## Legacy queue recovery boundary

If historical Cloudflare Durable Object queue items must be recovered, stop and design a separately reviewed, read-only/export-first procedure. Verify the old object, exact encryption key, destination, deduplication behavior, sink, and retention policy in an isolated environment. Do not delete/recreate the object, change its key, or claim a production migration based on this experiment. There is no automatic fallback, queue-copy, or rollback path in the active Worker.

The local experiment also checked that an undecryptable Supabase-mode item remained queued with a failure diagnostic and retry alarm after adapter rollback, without falling back to R2. This covers only the legacy local DO implementation: it does not exercise a real Supabase RPC, a valid encrypted event, Rivet, or production recovery.
