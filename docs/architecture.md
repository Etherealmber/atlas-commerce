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
