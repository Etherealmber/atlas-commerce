# Restore write fencing: deferred design

Status: **not implemented or enabled**. The former RestoreHub-only fence primitive was never integrated with application writers and is not part of the active Worker. Restore and scheduled-backup jobs now use Rivet's `restoreCoordinator` for durable job state and execution leases; those leases serialize coordinator jobs, not ordinary business mutations, D1 clients, R2, KV, Supabase, or other external writers. A successful restore or staged pre-image export is not evidence that the entire application was quiescent. Do not display a maintenance notice or describe the coordinator as a site-wide lock.

Any future global fence needs a separate end-to-end design and operational recovery procedure. It must define durable admission, drain, exclusive ownership, ambiguous outcomes, and how operators distinguish a lost response from a completed write. It must fail closed on coordinator errors without allowing an unavailable coordinator to look like a clean initialization. It must not infer quiescence from elapsed time, a Worker termination, or an old permit.

## Integration gates

- Every handler with possible writes must acquire a permit *before* its first
  side effect. This includes GET handlers that lazily initialize schemas or
  snapshots, as well as D1, R2, KV, and Supabase writes. Read-only requests may
  also need to be blocked if they initialize schema or mutate caches. A
  method-only filter is insufficient.
- Background scheduled jobs, queue consumers, outbox processing, API journals,
  and every `waitUntil` task must participate. A permit must stay held until
  all work it covers has actually settled; handing off work requires explicit
  ownership and crash-safe acknowledgement. Runtime termination is not proof
  that an external write was cancelled.
- Restore would need to close admission, wait for every pre-existing permit to
  drain, then retain exclusive ownership across safety-copy capture,
  publication, and post-publication reconciliation. Never reopen on an
  ambiguous D1 or external-storage outcome; require an evidence-based operator
  recovery path. The current Rivet job lease does not provide these semantics.
- D1 primary/target cutover must be coordinated alongside independent R2, KV,
  Supabase, and any remaining external storage writes. Check each consumer and
  direct access path; out-of-band writers cannot be fenced by Worker
  middleware alone.
- The restore status endpoint must stay reachable to authorized administrators,
  while other users receive a non-cacheable maintenance response and the
  frontend displays a translated try-again message. The service worker and
  browser offline outbox must not replay writes while a fence is held.
- Test real workerd/D1 concurrency, admission-vs-close races, delayed async
  work, old in-flight requests, D1 cutover, scheduled-job overlap, coordinator
  outages, crashed/lost permits, duplicate messages, uncertain commit, and
  restart/recovery. Verify no write reaches each storage system after drain
  and before verified release.

## Archived personnel, attendance, payroll, and cash tables

These remain archive-only. Do not add them to the restore allowlist alone.
Employee records contain account links and badges, so restore must not resurrect
revoked access. Model parent/child groups (including application-level links
that lack SQL foreign keys), payroll corrective self-references, current-only
rows, old snapshots missing tables, and lazy/mismatched schemas. Preserve a
complete encrypted pre-image within explicit size bounds before replacing any
newly supported table. Verify ordering, content and relationships atomically,
for both bounded and staged paths, and test failure rollback and old backups.
The existing pre-restore safety copy deliberately excludes archive-only tables;
it is not sufficient protection if those tables become restorable.

## Temporary restore payload confidentiality

New restore work objects are binary encrypted `.abk` payloads using the configured backup key. Their authenticated content includes the restore job ID; the Worker processor rejects plaintext or tampered `.abk` data and objects copied from another job before issuing D1 replacement statements. For compatibility, an existing job that already refers to the legacy `.json` key format can still be read as plaintext. New uploads are encrypted, and old temporary objects are not retroactively encrypted; the bounded cleanup pass removes stale work objects.

## Platform reference

- [D1 batch API](https://developers.cloudflare.com/d1/worker-api/d1-database/): a failed batched statement rolls back the batch; that database transaction does not include R2 or other services.
