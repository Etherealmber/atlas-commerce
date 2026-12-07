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
retain operations created after that snapshot. The current backup implementation
reads receipt-related tables together when the receipt schema exists, but other
tables are read separately and restore is not atomic. Merge restore can produce
inconsistent receipt, replay and stock state. Restore requires a fresh readable
recovery copy and stops on RestoreHub row errors; a failed or cancelled restore
can still leave earlier tables or later chunks partially changed. Do not rely on it to recover receipt idempotency
or stock accurately without manual reconciliation; a coherent backup/restore
protocol remains a release blocker.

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

The admin restore endpoint requires RestoreHub; it returns
`RESTORE_HUB_REQUIRED` when the binding is unavailable rather than attempting
the legacy non-atomic merge. RestoreHub uses one bounded D1 batch for selected
tables and validates a complete receipt group; larger snapshots are refused.
The pre-restore recovery copy reads existing allowlisted D1 tables, exact table
creation SQL and account tombstones in one bounded batch (maximum 5,000 total rows and 8 MiB
of table data); schema changes or incomplete results fail the restore. This
limit includes log tables and can block restores on larger databases. Manual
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

RestoreHub replacement is deliberately bounded to 5,000 rows and 8 MiB per
snapshot. It rejects selected tables with SQLite triggers other than the exact Atlas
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
tables cannot currently be restored. A reviewed recovery flow must preserve
revocations and idempotency and require appropriate reauthentication.

Account deletion records the username tombstone in the same D1 batch as the
user row deletion. Concurrent tombstone appends do not overwrite each other,
and the previous 500-entry truncation is no longer applied. Invalid stored
lists stop the deletion batch. This cannot recover tombstones previously lost,
and tombstones are still username-based. Normal account creation refuses reuse
of any recorded deleted username, including on the quota-onboarding path; this
is a conservative safety restriction, not a complete lifetime-retention policy.
Creation fails closed if the tombstone list is malformed or contains a
non-ASCII name, because SQLite cannot match JavaScript Unicode case folding. R2 scrubbing remains best-effort and is not
atomic with D1 or concurrent backup publication.

The GitHub Actions **Backup and restore simulation (local workerd)** check
runs synthetic fixtures using ephemeral Miniflare D1, R2 and a real workerd
RestoreHub instance. The synthetic API round trip uses stubbed authorization
and auditing; it also verifies that an oversized pre-restore copy blocks the
restore and preserves the latest backup. Its green result means the listed
simulated cases passed;
it does not certify remote Cloudflare behavior, production backups, write
fencing or atomicity across D1 and R2. It uses no Cloudflare credentials and
does not deploy or connect to production resources.
The integration harness uses compatibility date `2026-01-01`; the currently
pinned workerd binary does not support the later date in `wrangler.jsonc`.

A tested selected-table comparison primitive can reject a replacement if table
rows or schema differ from a supplied captured snapshot. It is **not connected
to RestoreHub yet**. Safety copies now include authenticated table schema and
typed evidence for tables other than account-scrubbed or security-sensitive
tables. Integers are recorded as decimal strings, text and blobs as hex bytes,
and reals as SQLite's 26-significant-digit rendering. Typed evidence counts
toward the same 8 MiB limit and can cause safety copies to fail on smaller data.
It is excluded for account-scrubbed/security tables to avoid duplicating
sensitive or deleted-account data. A separate, lower-level prototype can compare
typed evidence transactionally with replacement; neither comparison is connected
to RestoreHub. Float edge cases, privacy boundaries, resource limits and the
authenticated RestoreHub handoff need review before it can protect restore
requests from concurrent writes. Neither prototype fences unselected tables, R2,
or writes performed after the replacement transaction.

The restore job records the digest of its verified safety copy. A fail-closed
reader for retrieving that exact encrypted copy is available for the future
guard handoff; the current RestoreHub does not yet consume that reader or
enforce the digest. A scrubbed, deleted or replaced copy must be rejected when
the handoff is connected, rather than treated as the original snapshot.
