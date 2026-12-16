# Inventory pure compute (Phase 1, initial slice)

This crate implements the receive, issue and cycle-count location calculation
from the offline stock route. It has no external dependencies or I/O. Run
`cargo test --manifest-path rust/atlas-inventory/Cargo.toml` and
`cargo build --manifest-path rust/atlas-inventory/Cargo.toml --target wasm32-unknown-unknown`
with the repository's pinned Rust toolchain and WASM target installed.

The experimental ABI v1 supports numerical parity tests only; its revision
arguments are limited to u32. It is **not wired into the Worker**. Input coercion and validation, product totals, authorization,
transaction boundaries and compare-and-swap remain in the Worker. A matching
revision at calculation time does not replace an atomic database update. Before
integration, extend cross-language parity tests to cover the route's full input
and output contract and replace the test-only WASM interface.

Existing `atlas-finance-core` already contains finance, invoice, and payroll
obligation calculations. The proposed core, finance, payroll and sales crate
boundaries and the remainder of inventory are still migration work; no existing
production implementation has been removed or switched over.
