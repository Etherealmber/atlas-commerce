# Bank statement associations

The Balance screen can save a manually confirmed association between one row
of an uploaded CSV and one already-loaded bank/virement ledger expense. It does
not import a bank feed, post or alter ledger entries, calculate a reconciled
bank balance, or certify that a bank statement is complete.

The exact decoded CSV text is hashed locally. Only the digest, row index, date,
signed cents, company currency and selected ledger ID are sent; the uploaded
statement and its descriptions stay in the browser. Reopen the exact same file
to see its associations. A changed file is a different statement, even if it
contains the same operations. Identical operations in different files are not
identified as duplicates automatically; review them carefully. Each ledger
entry and each row of a given statement can have at most one active association.

The server rechecks the ledger entry, sign, date, amount, payment method and
company currency in the transaction. It stores a hash of the ledger description
and a creation timestamp so subsequent reads can flag an altered or deleted
entry. These checks do not establish the external authenticity of a CSV, and
amounts and dates alone do not prove two transactions are the same. There is no
multi-bank-account or multi-currency matching model. Owner/admin authorization
and session revalidation are required. Association and removal events are
recorded transactionally and are included in backups; actor identifiers in this
feature's event records are pseudonymous hashes, not encrypted identities.
