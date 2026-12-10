# Restore write fence: integration prerequisites

Status: **experimental primitive only; not enabled**. `RestoreHub` exposes an
internal `/write-fence/*` API, but no application or restore path uses it. A
successful drain of this primitive today does **not** prove that the website or
any storage is write-free. Do not enable a maintenance notice or treat this as
an operational lock until the following work and end-to-end tests are complete.

The primitive serializes durable admission and drain decisions. Closing it stops
new participating writers; pre-existing permits must be explicitly released.
There is no expiry: an unavailable client, lost admission response, or crashed
writer can leave the fence stuck. A timeout or an old permit is not proof of
quiescence. A storage error fails closed at the API, but the surrounding system
must also treat an unavailable coordinator as closed. Loss of coordinator state
is not distinguishable from first initialization and needs an operational
recovery procedure before production use.

## Integration gates

- All handlers with possible writes must acquire a permit *before* their first
  side effect. This includes GET handlers that lazily initialize schemas or
  snapshots, as well as R2, KV, Durable Object and Supabase writes. Read-only
  requests may need to be blocked too if they can initialize schema or change
  caches. A method-only filter is insufficient.
- Background alarms, scheduled jobs, queue consumers, outbox processing,
  API journals and every `waitUntil` task must participate. A permit must stay
  held until all work it covers has actually settled; handing off work requires
  explicit ownership and crash-safe acknowledgement. Runtime termination is
  not proof that an external write was cancelled.
- Restore must close admission, wait for every pre-existing permit to drain,
  then acquire and retain exclusive ownership across safety-copy capture,
  publication and post-publication reconciliation. Never reopen on an ambiguous
  D1 or external-storage outcome; require an evidence-based operator recovery
  path. The primitive's `end` operation does not independently prove that a
  restore committed or that external side effects settled.
- D1 primary/target cutover must be coordinated alongside independent R2, KV,
  Supabase and Durable Object writes. Check each external consumer and direct
  access path; out-of-band writers cannot be fenced by Worker middleware alone.
- The restore status endpoint must stay reachable to authorized administrators,
  while every other user receives a non-cacheable maintenance response and the
  frontend displays a translated try-again message. The service worker and
  browser offline outbox must not replay writes while the fence is held.
- Test real workerd/D1 concurrency, admission-vs-close races, delayed async
  work, old in-flight requests, D1 cutover, alarm/queue overlap, coordinator
  outages, crashed/lost permits, duplicate messages, uncertain commit and
  restart/recovery. Test that no write reaches each storage system after the
  drain and before verified release.

## Archived personnel, attendance, payroll and cash tables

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

New restore work objects are stored as binary encrypted `.abk` payloads using the configured backup key. Their authenticated content includes the restore job ID; the Durable Object rejects plaintext, tampered data, and objects copied from another job before issuing D1 replacement statements. For rolling-upgrade compatibility only, jobs already handed off with the legacy `.json` key format can still be read as plaintext. Existing legacy objects are not retroactively encrypted and remain subject to the stale-work cleanup window.

## Platform references

- [Durable Object state](https://developers.cloudflare.com/durable-objects/api/state/): `blockConcurrencyWhile` blocks event delivery but has a 30-second timeout and an uncaught callback error resets the object. Keep the critical section short and never wait for external services inside it.
- [D1 batch API](https://developers.cloudflare.com/d1/worker-api/d1-database/): a failed batched statement rolls back the batch; that database transaction does not include R2 or other services.
- [Durable Object alarms](https://developers.cloudflare.com/durable-objects/api/alarms/): alarm execution is at least once and uncaught failures can be retried. Future background integrations must tolerate duplicate execution.
