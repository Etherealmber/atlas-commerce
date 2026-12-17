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

The current Phase 2 additions validate typed SQLite cell encodings and the
shape/hash binding of a desktop access-token input. Native Vitest vectors cover
selected cases against Worker typed-row validation and Node SHA-256; neither
helper verifies a token signature or authenticates a snapshot. Full protocol,
canonicalization, cryptographic, replay, and production-transaction parity
remain prerequisites to cutover. The separate `atlas-auth-core` contract still
needs its third-party crates cached or vendored in restricted environments.

## Opt-in Worker shadow diagnostic

Set `RUST_SHADOW_ENABLED=true` and `RUST_SHADOW_SAMPLE_RATE` to a fraction in
`(0, 1]` (for example `0.05`) in a Worker environment to sample dashboard
cache misses. With both unset, no shadow comparison runs. Finance compares the
live dashboard balance rounding against a TypeScript reference. Sampled offline
inventory movements also compare the live TypeScript numeric outcome with the
Rust ABI, excluding revisions outside u32 range. Backup evidence shadows
equality of already-computed SHA-256 words, initial restore compatibility, and
the managed restore preferred ordering (numeric ranks only, not FK ordering or selection), plus managed atomic
preflight row shape and managed table selection; auth shadows DPoP time skew and
session expiry on JavaScript-safe integers, canonical JTI shape and the numeric
stored-session lifetime-cap policy, DPoP field string comparisons (with host URL
normalization and hashing), and QR exchange read-side status branches. These narrow live checks do not
perform hashing, authenticate a snapshot, verify DPoP fields/signatures or
validate a session. Phase 3 also compares fixed, public synthetic inventory receive/issue/count, backup manifest
checksum/FK, and auth claim/DPoP/challenge vectors. These probes never receive
live stock, snapshot contents, credentials, replay or challenge state and cannot
certify full parity. They do not change the dashboard response. An unavailable
or failing module is reported as `CANDIDATE_ERROR` and otherwise ignored.

`npm run build` and Wrangler require shadow modules in `worker/wasm`; CI uses
`node scripts/build-shadow-wasm.mjs --strict` so missing modules fail the
certification job. The browser Speed Test fetches its own finance WASM asset on
demand, separate from the Worker CompiledWasm binding. Production bundle
verification checks that the browser asset exists, is referenced, and matches
the Worker source artifact. Local builds without the WASM target cannot verify
these paths; strict CI tests must execute the compiled modules. Synthetic
probes are not a substitute for live-input parity or staging restore tests.

Inspect `[rust-shadow]` structured Worker logs for the fixed crate/check name,
match status, duration and fixed code. No balance, token, URL, hash, input or output
is logged. `getRustShadowSummary()` provides non-sensitive isolate-local
counters to server-side callers; it is not a public monitoring endpoint and
counters reset when the isolate restarts.
