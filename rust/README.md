# Rust backend migration workspace

Run `cargo test --manifest-path rust/Cargo.toml --workspace --locked` and
`cargo build --manifest-path rust/Cargo.toml --workspace --locked --release --target wasm32-unknown-unknown`.
The root toolchain file pins Rust and the WASM target. `atlas-finance-core`
retains its existing package name and ABI; its WASM build now uses the workspace
`rust/target` directory. The independent desktop auth and Upstash crates remain
outside the workspace to preserve their existing builds.

This is an incremental migration, not a switch of live Worker routes:

- `atlas-core` currently validates canonical ULIDs; common DTOs, error codes and
  shared money helpers have not yet been extracted.
- `atlas-finance-core` retains its existing finance, invoice and payroll logic.
- `atlas-inventory` contains pure location calculations and an experimental,
  narrow-revision ABI for tests. The Worker still owns stock calculations and
  atomic updates. Its parity test compares a numerical TypeScript mirror, not
  the entire Worker route contract.
- `atlas-auth` contains candidate session/DPoP claim checks and challenge state
  transitions, not an authenticator. Password verification, token signatures,
  URL normalization, DPoP signature and atomic replay protection, and QR
  actor state must remain in the Worker until audited full-contract parity exists.
- `atlas-backup` validates an experimental typed v1 manifest and table digests
  using a trusted host-supplied SHA-256 function and sorts a complete FK graph.
  It is not the existing backup format, a JSON parser/canonicalizer, a manifest
  authenticator or a restore engine. Worker transactions, schema and row-level
  checks, security policy, and restore diagnostics remain authoritative.

CI builds the workspace for WASM and requires both the existing finance parity
suite and the inventory numerical parity test. Local WASM tests require an
installed target and built artifacts; absence of a binary skips the inventory
parity test unless `ATLAS_REQUIRE_WASM=1`.

Phase 2 native contract tests call actual Rust example drivers from Vitest. The
backup test supplies SHA-256 from Node crypto. They test selected candidate
semantics, not complete parity with the live Worker; the examples are not a
production interface. Set `ATLAS_REQUIRE_AUTH_CORE_CONTRACT=1` to fail rather
than skip when Cargo is unavailable.

The `check_v2_recovery` experiment and its Vitest contract cover a subset of
real Worker recovery evidence (v2 app marker, full JSON digest, captured DDL
and typed-row counts). A test adapter parses the JSON and supplies the SHA-256;
Rust does not parse or authenticate the snapshot itself. The Worker accepts
some historical forms this experiment rejects, and its safety checks and atomic
restore remain authoritative. Never use the test adapter for live restores.
