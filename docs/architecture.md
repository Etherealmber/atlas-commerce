# Backend Rust migration plan

## Current boundary

The React frontend remains TypeScript. The Cloudflare Worker TypeScript backend is currently authoritative for authentication, sessions, DPoP verification, WebAuthn, rate limits, D1 access, backups and authorization. `rust/atlas-auth-core` is a **desktop client** protocol library, not a Worker login engine. `atlas-finance-core` and `atlas-upstash-core` provide optional WASM computational/protocol components. None of these facts means that server authentication has been migrated.

## Target workspace

Introduce a `rust/Cargo.toml` workspace with versioned crates `atlas-core` (shared bounded types and errors), `atlas-auth` (authentication and proof verification), `atlas-finance`, `atlas-upstash`, and `atlas-backup` (backup validation/planning). Preserve the existing crate names or provide compatible package aliases while moving code; coordinate any changes to the WASM build scripts, artifact locations, CI caches and lockfiles. Worker-specific I/O (D1 transactions, R2, Web Crypto, outbound HTTP and clocks) must stay behind explicit host adapters; do not give WASM secrets through logs or persistent globals.

## Phases and gates

1. Inventory the Worker contracts and their integration tests, including account scoping, demo isolation, password hashes and upgrades, session expiry/rotation/revocation, OTP, rate limits, CSRF, Turnstile, DPoP replay/nonces, WebAuthn origin/RP/challenge checks and fail-closed behavior. Freeze compatibility vectors and add test fixtures with synthetic keys only.
2. Create the workspace and shared error/type crate without changing production execution. Build existing finance and Upstash WASM in CI and verify existing artifacts and fallback behavior remain compatible. Add deterministic native and workerd ABI tests before moving any code.
3. Implement server-side auth primitives in Rust using audited algorithms and an explicit versioned WASM ABI. Preserve the current password-hash format and upgrade policy; use a cryptographically secure host RNG, bounded inputs and constant-time verification. DPoP must validate signature, JWK, method, canonical URI, token hash, time, nonce and durable replay state. WebAuthn must validate the complete ceremony, relying-party/origin and persistent one-time challenge. The client-side `atlas-auth-core` cannot substitute for these server checks.
4. Add thin TypeScript host adapters and a disabled-by-default shadow path. Keep the existing Worker as the sole authority until Rust and TypeScript agree on valid, invalid, expired, concurrent and replay vectors, and verify D1 atomicity and recovery under workerd. Shadow mode must never issue or accept a second credential, alter state, bypass security controls or log secret-bearing inputs.
5. Commission an independent security review and stage a small cohort behind a server-controlled flag. Monitor only bounded diagnostic codes. Retain the TypeScript path and a tested rollback; switch one operation at a time only after compatibility, load, migration and incident-response gates pass. Never fall back to a weaker check when Rust is unavailable.
6. Migrate finance, cache protocol, backup validation and remaining domains incrementally. For each, define data ownership, versioned inputs/outputs, transactional host calls, idempotency, compatibility tests, performance budgets, rollout and rollback. Do not move security-critical or destructive work solely by translating handlers without preserving their atomicity.

## Release criteria

Require `cargo test` for all workspace members, reproducible WASM builds, TypeScript type checking and lint, complete Worker and frontend tests, real workerd/D1 integration tests, independent auth review, and staging exercises before production cutover. Until those gates are met, auth and login remain on the existing Worker implementation.

## Phase 3 status and exit checklist

Phase 3 is **not complete** and is not yet a Phase 4 authorization for backend
cutover. The following checks must pass on the exact release artifact:

- [x] Frontend remains TypeScript/React; Worker TypeScript remains authoritative
  for auth, replay, D1 transactions and responses.
- [x] Default-off sampled Worker inventory shadow compares the existing Rust
  numerical ABI to actual receive, issue and count route results and rejection
  statuses. It is read-only, catches candidate failures, and logs no inputs.
  ABI v1 only accepts u32 revisions; larger or invalid revisions are not sampled.
- [ ] Build and run the actual WASM in CI and workerd, including the browser
  Speed Test asset and live inventory route tests, and verify the deployed build.
  A native-only test, an injected mock, or a skipped artifact test is not proof.
- [x] Backup evidence shadows equality of the live WebCrypto SHA-256 digest
  against the claimed digest for canonical lowercase 64-hex values. Only digest
  words enter WASM; results do not affect verification. This is equality only,
  not hashing, authentication, format validation or restore planning.
- [x] Managed restore shadows its initial legacy/v2 compatibility predicate
  and preferred-list ordering of selected tables using numeric ranks and snapshot
  indices; atomic preflight also shadows row shape against live columns.
  Managed selection checks also shadow allowlist, identifiers, array presence,
  security tables and receipt-group error precedence, and compare atomic/staged
  row and serialized-byte limits. Pre-restore evidence structure and staged
  ABK1/ABK2 envelope prefix, surrogate/row-byte/run bounds, partial-scope sentinel and managed table
  filtering are also shadowed. These do not validate all
  snapshot formats, restore paths or FKs. Raw JSON-representable snapshot
  scrubbing is also shadowed in a fresh, wiped WASM instance. The candidate is
  bounded to one million UTF-16 units and parser depth 128; non-JSON JavaScript
  values and Unicode-version differences are not established as full parity.
- [x] Auth shadows DPoP timestamp skew and desktop session expiry on safe
  integer inputs, plus the stored-session lifetime-cap policy using numeric
  inputs; canonical DPoP JTI shape is also compared character by character.
  DPoP method/target/ath string comparisons are shadowed, using the host URL
  canonicality and WebCrypto digest; QR exchange read-side status/expiry
  branches are shadowed, not actor transitions. QR actor create-input and
  terminal-code, status-only eligibility, reservation grace, fingerprint and
  reviewer predicates are compared without
  predicting actor writes. DPoP required/optional payload keys and parser depth/
  node budgets are shadowed. The default-off raw UTF-16 proof JSON shadow
  (`strict_proof_json` / `auth_json_*_v1`) temporarily copies sampled proof
  strings into a zero-initialized WASM input buffer, which is wiped on free
  after each comparison; inputs are not logged. The parser also creates
  temporary string copies, which are not explicitly wiped, and the instance is
  reused. Compiled-WASM verification has passed locally but remains a CI gate.
  Stored session revoked/origin/username/role strict-equality bindings are also
  compared via boolean flags. DPoP header/JWK key shape, nonce/transaction
  equality and challenge request decision, browser confirmation and token-length
  rules are sampled without logging values.
- [ ] Backup: define a versioned live-snapshot ABI and compare the real Worker
  format, digest rules, selected tables, authoritative schema/FK graph and
  ordering without changing any restore operation. The current Rust experimental
  manifest is not the Worker backup format: per-table digests and FK sort are
  not equivalent to the Worker's full snapshot hash and preferred table order.
- [ ] Auth: extend beyond timestamp and expiry comparisons: define and test
  an audited live-input ABI matching the Worker
  session, DPoP and challenge contracts. The candidate checks decoded claims and
  a separate state machine; it does not verify signatures, persistent replay,
  actual Worker challenge transitions or complete authorization. Never pass raw
  tokens into logs or long-lived WASM memory. Preserve atomic consumption.
- [ ] Prove parity across malformed inputs, boundaries, versioned snapshots,
  schema drift and real D1 FK graphs, including failures and concurrent replay;
  validate safe memory handling, bounded resource use and secret-free logs.
- [ ] Reproduce locked builds, artifact hashes, and workerd loading for every
  required deployed ABI. `atlas-core` is currently an rlib dependency, not a
  standalone loadable WASM module; `atlas-upstash-core` and desktop
  `atlas-auth-core` are separate workspaces. Define explicit ABI/packaging
  before asserting standalone readiness.
- [ ] Exercise real staging restores and failure diagnostics, get independent
  security review, and document monitoring, rollout and rollback evidence.

## Phase 4 backend migration gates

After the above checklist is evidenced, migrate one pure backend operation at a
time behind server-controlled flags and explicit versioned host interfaces.
Keep D1/R2, WebCrypto, clocks and replay/restore coordination authoritative in
TypeScript until equivalent transactional behavior is proven in workerd. Evaluate
`workers-rs` with a minimal isolated service and explicit host bindings rather
than assuming a library ABI is a deployable Worker. Require performance and
resource budgets, cross-version compatibility, staging and rollback tests, and
independent auth review before any security-sensitive or destructive cutover.
