# Purchase-bill receipt API

`POST /api/bills/:id/receive` requires the existing business-mutation permission
and a UUID v4 `operation_id` in its JSON body, plus 1–50 unique bill lines:

```json
{"operation_id":"d9b08164-7bb6-4c29-a9eb-594956c985f4","items":[{"bill_item_id":42,"qty_received":2}]}
```

`location_id` is optional; otherwise the existing default-location selection is
used. A selected location must be active. Clients must keep the operation ID and
identical request body until the outcome is known: retrying the same request as
the same authenticated user returns a replay without adding stock. Reusing the
ID with a different user, bill or body returns a conflict. Records do not expire
and are included in snapshots. A backup restored to an earlier point cannot
retain operations created after that snapshot. Restore jobs are reserved and
supervised by Rivet's `restoreCoordinator`; selected D1 tables, including the
complete receipt group, are replaced in one transaction in either bounded or
staged mode. Incomplete receipt groups and failed safety/schema/constraint checks
are rejected without partially replacing earlier tables. Every restore requires
a readable pre-restore safety copy (or a staged D1 pre-image that remains until
its encrypted R2 export is verified). This is not a site-wide write fence:
ordinary writers and external R2 systems do not participate in the coordinator,
and staged replacement may supersede writes to selected tables made before its
publication transaction. Do not treat D1 transaction atomicity as a transaction
across R2 or other services.

The receipt quantity, tracked-product stock total, location quantity, stock
movement, placement revision and replay record are written in one D1 batch.
Stale bill lines and inactive locations cause the batch to roll back. Untracked
or unlinked products do not create stock movements. This endpoint does not
implement a purchase order, three-way match, lot/serial traceability or an
accounting entry. For newly recorded receipts, cancellation and single deletion reverse tracked
stock at each original location in one transaction, recording reversal history.
They fail closed if stock is insufficient, payments exist, or the received
quantities cannot be fully accounted for by location-aware receipt records.
Older receipts without this history require manual investigation; there is no
automatic migration or unsafe guess of the original location. A new receipt on
a partially received legacy line records the opening quantity for retry checks,
but cancellation and deletion remain blocked while that opening quantity lacks
location history. New reversals link each receipt line to its specific reversal;
older reversed lines without such a link cannot be verified for replay. No supplier
payment or ledger reversal is performed. Bulk deletion is limited to 50 bills
and rejects bills with receipts or payments.
The web UI retains a retry key only while its receipt dialog stays open; after
closing or reloading, verify the bill and stock before starting a new receipt.
Existing external clients must add `operation_id` before using this endpoint.

Reversing a receipt that originally changed stock deducts the recorded stock even
if inventory tracking was subsequently disabled. The product and sufficient
global and original-location stock must still exist; otherwise it fails closed.

Receipt reversals tolerate shortages up to 0.000000001 units. The transaction
allocates the actual available deduction across locations in location order,
limited by both original-location and global stock, and records those same
allocated quantities in stock movements. Larger shortages and negative or
missing stock are refused. The allocations are transaction-local scratch rows;
they are removed before commit. This tolerance does not make floating-point
inventory generally exact.

The admin restore endpoint requires a reachable Rivet `restoreCoordinator`; it returns
`RESTORE_COORDINATOR_REQUIRED` with HTTP 503 when unavailable rather than attempting
a legacy merge. The Worker processor validates the complete receipt group and
publishes selected tables in one bounded D1 transaction; larger snapshots use
the staged mode described below.
The pre-restore recovery copy reads existing allowlisted D1 tables, exact table
creation SQL and account tombstones in one bounded batch (maximum 5,000 total rows and 8 MiB
of table data); schema changes or incomplete results fail the restore. This
limit includes log tables; restores on larger databases use the staged mode. Manual
backups use the same bounded D1 capture and can fail on larger databases.
Scheduled backups also read existing allowlisted D1 tables and schema in one
batch, with a 50,000-row / 32 MiB table-data limit. Selected log tables remain
capped at their newest 5,000 rows. Larger scheduled backups fail instead of
falling back to separate reads; reading all captured rows increases D1 cost.
These limits are checked after D1 returns results and do not guarantee that a
remote batch will fit Cloudflare's runtime limits. R2 content is outside the D1
snapshot. Writes after the recovery copy are not fenced; it is not a complete
or proven disaster-recovery mechanism. The recovery copy is written under a
unique pre-revert key and does not change latest or incremental backup files.
Before restore starts, the copy must be retrievable, encrypted and match the
captured plaintext hash.

The direct Rivet-coordinated replacement is deliberately bounded to 5,000 rows and 8 MiB per
snapshot. Larger selected payloads, or live databases whose bounded recovery
copy would exceed 5,000 rows, use the staged mode instead (up to 50,000 rows and
32 MiB for both the selected payload and the current selected rows). Staged
rows are written to the job-scoped `restore_stage_rows` table, which live code
does not read. Publication is still one D1 transaction: it verifies staged row
counts and UTF-8 byte totals, captures the current selected rows as a typed
pre-image (`restore_preimage_*`), replaces the selected tables from staging and
records the commit marker. Any failed check or constraint rolls back the whole
transaction, including the marker and pre-image. The job reports success only
after that pre-image is exported as an encrypted
`backups/pre-revert/atlas-prerevert-staged-<job>.abk` object and read back; until
then it remains running with `RESTORE_SAFETY_EXPORT_PENDING`, retries every
minute and blocks new restores. The exported object can itself be restored.
Staging does not fence external writers or older deployed code: their writes to
selected tables before commit are replaced and survive only in the pre-image.
Blob values and integers beyond JavaScript's safe range are exported exactly in
`d1_typed` but marked in `lossy_tables` because the restorable `tables` form is
not exact for them. Beyond the staged limits, restores fail with
`RESTORE_TOO_LARGE` before any write. The staged limits are tested only with
local SQLite and Miniflare D1; remote D1 transaction duration and size for the
largest permitted payloads are unverified.

Both modes reject selected tables with SQLite triggers other than the exact Atlas
product-search triggers (all three must be present when the index exists) and
the exact invoice delivery-note cleanup trigger when invoices and both delivery
tables are selected. Delivery-note links are checked before commit. It rejects
selected parents with cascading actions into unselected tables, rather than risking collateral
data loss. Some normal Atlas databases have such triggers, so those restores
require further design and cannot currently use this replacement path. A D1
commit marker prevents retries from reapplying a successful replacement; an
unreadable outcome remains uncertain and cannot be cancelled as if it failed.
Local SQLite and Miniflare D1 tests do not certify remote production D1 behavior
or snapshot integrity.

Security-sensitive tables (`app_users`, `app_config`, `trusted_devices`,
`webauthn_credentials`, `api_keys`, `webhooks`, `push_tokens`,
`idempotency_keys`, `login_attempts`, `ip_reputation`) are explicitly refused,
even where revocation triggers were never initialized or a supplied array is
empty. A snapshot containing any of them fails as a whole rather than silently
skipping security data. As a result ordinary full backups containing these
tables cannot currently be restored in full. The API offers an explicit partial
scope, `business_preserving_security`, which preserves current security and
account-scrubbed tables rather than restoring them. Send it as `scope` in the
owner-authorized restore request, or explicitly select the business-only option
in Settings for R2 or file restores. The default remains full scope.
The job reports `restore_scope`, `preserved_tables` and `unavailable_tables`, and
the success message identifies the operation as partial. Tables missing from
the source are asserted absent inside the transaction if they are business
tables; otherwise the operation fails rather than combining an incomplete
backup with existing business data. Normal trigger, FK, receipt and selected-row
guards still apply. This is not account recovery: it preserves current accounts,
revocations, security settings and audit history. A reviewed account-recovery
flow must also preserve revocations and idempotency and require appropriate
reauthentication.

Account deletion records the username tombstone in the same D1 batch as the
user row deletion. Concurrent tombstone appends do not overwrite each other,
and the previous 500-entry truncation is no longer applied. Invalid stored
lists stop the deletion batch. This cannot recover tombstones previously lost,
and tombstones are still username-based. Normal account creation refuses reuse
of any recorded deleted username, including on the quota-onboarding path; this
is a conservative safety restriction, not a complete lifetime-retention policy.
Creation fails closed if the tombstone list is malformed or contains a
non-ASCII name, because SQLite cannot match JavaScript Unicode case folding.
R2 backup scrubbing uses per-object ETag conditional writes and retries conflicts
up to three times, so a scrubber cannot replace a newer backup with the stale
version it read. Exhausted or unreadable objects are counted and logged as
`backup_account_scrub_incomplete`. Scrubbing remains best-effort: a backup
D1 and multiple R2 objects do not share a transaction. The backup publisher now
acquires a non-expiring D1 gate before capture; both account-deletion paths
check the gate in the same transaction as the tombstone and deletion. A deletion
is refused while a backup is in flight, and the gate is released only after
acknowledged writes finish. A failed or uncertain R2 write leaves the gate held:
subsequent backups and account deletions fail closed, requiring operator
investigation. Owners can inspect `GET /api/admin/backups/publication-status`
for whether a gate is held and when it began; this is informational and does not
distinguish an active writer from an uncertain one. Never clear a gate based
only on elapsed time: an old write may still complete. This protocol only covers publishers and deletions using the
new code, and cannot make independent R2 keys atomic. R2 scrubbing itself
remains best-effort and reports incomplete objects.

The GitHub Actions **Backup and restore simulation (local workerd)** check
runs synthetic fixtures with ephemeral Miniflare D1 and R2 plus an in-memory
coordinator adapter; it exercises the Worker restore processor and its Rivet
job protocol without a live Rivet service. The synthetic API round trip uses
stubbed authorization and auditing; tests also verify that an oversized
pre-restore copy blocks replacement and preserves the latest backup. A green
result means the listed simulated cases passed. It does not certify remote
Cloudflare behavior, production backups, a site-wide write fence, or atomicity
across D1 and R2. It uses no Cloudflare credentials and does not deploy or
connect to production resources.
The integration harness uses compatibility date `2026-01-01`; the currently
pinned workerd binary does not support the later date in `wrangler.jsonc`.

The Rivet-coordinated Worker processor requires the verified pre-restore safety copy and its recorded digest.
It compares typed rows and exact table DDL for every selected table inside the
same D1 transaction as replacement. Selected-table edits after capture and before
the replacement transaction therefore cause that transaction to fail. A missing,
changed, or unreadable safety copy fails closed; an uncertain prior commit stays
uncertain instead of being reported as failed. Safety copies intentionally do not
include typed evidence for account-scrubbed or security-sensitive tables, so
restores selecting those tables are refused rather than bypassing the guard.
A selected table absent from the safety snapshot is also refused, including lazy
schemas first created after capture. Integers are recorded as decimal strings,
text and blobs as hex bytes, and reals as SQLite's 26-significant-digit rendering.
Typed evidence counts toward the 8 MiB safety-copy limit, so the guard can make
some smaller snapshots ineligible. This is not a fence for unselected D1 tables,
R2 objects, or external systems. Account recovery, writes after the transaction,
and multi-object D1/R2 coordination remain separate problems.
