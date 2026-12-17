//! Pure validation building blocks, **not an authenticator**.
//!
//! A successful result does not validate signatures, tokens, keys, nonce
//! freshness, atomic replay consumption, account state, or authorization. The
//! caller must perform all of those checks using authoritative server state.

pub fn is_before_expiry(now: i64, expires_at: i64) -> bool { now < expires_at }

#[derive(Debug, PartialEq, Eq)]
pub enum ClaimError { InvalidPolicy, Issuer, Subject, Scope, Expired, NotYetValid }

pub struct SessionClaims<'a> {
    pub issuer: &'a str,
    pub subject: &'a str,
    pub scopes: &'a [&'a str],
    pub expires_at: i64,
    pub not_before: i64,
}

/// Checks already-decoded, already-signature-verified claims against trusted
/// policy. Times are seconds. This generic policy is not the Worker session
/// contract and must not be used as a substitute for the Worker verifier.
pub fn check_session_claims(claims: &SessionClaims<'_>, expected_issuer: &str, expected_subject: &str, required_scopes: &[&str], now: i64, skew_seconds: i64) -> Result<(), ClaimError> {
    if skew_seconds < 0 || skew_seconds > 300 || expected_issuer.is_empty() || expected_subject.is_empty() || required_scopes.iter().any(|scope| scope.is_empty()) || claims.expires_at <= claims.not_before {
        return Err(ClaimError::InvalidPolicy);
    }
    if claims.issuer != expected_issuer { return Err(ClaimError::Issuer); }
    if claims.subject != expected_subject { return Err(ClaimError::Subject); }
    if required_scopes.iter().any(|scope| !claims.scopes.contains(scope)) { return Err(ClaimError::Scope); }
    let now = now as i128;
    let skew = skew_seconds as i128;
    if now >= claims.expires_at as i128 + skew { return Err(ClaimError::Expired); }
    if now + skew < claims.not_before as i128 { return Err(ClaimError::NotYetValid); }
    Ok(())
}

fn b64_value(b: u8) -> Option<u8> {
    match b { b'A'..=b'Z' => Some(b - b'A'), b'a'..=b'z' => Some(b - b'a' + 26), b'0'..=b'9' => Some(b - b'0' + 52), b'-' => Some(62), b'_' => Some(63), _ => None }
}

/// Length of strictly canonical, unpadded base64url data.
fn canonical_b64_len(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 == 1 || !bytes.iter().all(|&b| b64_value(b).is_some()) { return None; }
    let last = b64_value(*bytes.last()?)?;
    if (bytes.len() % 4 == 2 && last & 15 != 0) || (bytes.len() % 4 == 3 && last & 3 != 0) { return None; }
    (bytes.len() / 4).checked_mul(3)?.checked_add(match bytes.len() % 4 { 2 => 1, 3 => 2, _ => 0 })
}

/// Base64url encoding for an already computed SHA-256 access-token digest.
pub fn encode_sha256_base64url(digest: &[u8; 32]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(43);
    for chunk in digest.chunks(3) {
        let n = ((chunk[0] as u32) << 16) | ((chunk.get(1).copied().unwrap_or(0) as u32) << 8) | chunk.get(2).copied().unwrap_or(0) as u32;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 { out.push(TABLE[((n >> 6) & 63) as usize] as char); }
        if chunk.len() > 2 { out.push(TABLE[(n & 63) as usize] as char); }
    }
    out
}

pub struct DpopClaims<'a> {
    pub typ: &'a str,
    pub alg: &'a str,
    pub jti: &'a str,
    pub htm: &'a str,
    pub htu: &'a str,
    pub nonce: &'a str,
    pub iat: i64,
    pub ath: Option<&'a str>,
    pub transaction_id: Option<&'a str>,
}

pub struct DpopExpected<'a> {
    pub method: &'a str,
    /// Must already be the trusted, canonical HTTPS URL validated by the host.
    pub canonical_target: &'a str,
    pub nonce: &'a str,
    pub now: i64,
    /// True if the authoritative replay store has observed this JTI.
    pub jti_seen: bool,
    /// Digest computed by trusted host SHA-256 from the actual access token.
    pub access_token_sha256: Option<&'a [u8; 32]>,
    pub transaction_id: Option<&'a str>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum DpopError { Structure, Replay, Nonce, Time, Method, Target, AccessToken, Transaction }

/// Checks a parsed proof's claims, not its JWS or key. The host must strictly
/// parse the JWS, reject duplicate/unknown fields, verify ES256 and JWK binding,
/// validate the canonical HTTPS target, and consume nonce/JTI atomically with
/// the protected operation. A `jti_seen` snapshot alone cannot prevent races.
pub fn check_dpop_claims(proof: &DpopClaims<'_>, expected: &DpopExpected<'_>) -> Result<(), DpopError> {
    if proof.typ != "dpop+jwt" || proof.alg != "ES256" || !matches!(canonical_b64_len(proof.jti), Some(16..=64)) { return Err(DpopError::Structure); }
    if expected.jti_seen { return Err(DpopError::Replay); }
    if canonical_b64_len(proof.nonce) != Some(32) || canonical_b64_len(expected.nonce) != Some(32) || proof.nonce != expected.nonce { return Err(DpopError::Nonce); }
    if (expected.now as i128 - proof.iat as i128).abs() > 60 { return Err(DpopError::Time); }
    if expected.method.is_empty() || !expected.method.bytes().all(|b| b.is_ascii_uppercase()) || proof.htm != expected.method { return Err(DpopError::Method); }
    if expected.canonical_target.is_empty() || proof.htu != expected.canonical_target { return Err(DpopError::Target); }
    if proof.transaction_id != expected.transaction_id { return Err(DpopError::Transaction); }
    match expected.access_token_sha256 {
        Some(digest) if proof.ath == Some(encode_sha256_base64url(digest).as_str()) => {},
        None if proof.ath.is_none() => {},
        _ => return Err(DpopError::AccessToken),
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChallengeState { Pending, Approved, Denied, Expired, Consumed }
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChallengeAction { Approve, Deny, Expire, Consume }
/// Isolated candidate state machine, not the existing QR actor contract.
pub fn transition(state: ChallengeState, action: ChallengeAction) -> Option<ChallengeState> {
    match (state, action) {
        (ChallengeState::Pending, ChallengeAction::Approve) => Some(ChallengeState::Approved),
        (ChallengeState::Pending, ChallengeAction::Deny) => Some(ChallengeState::Denied),
        (ChallengeState::Pending | ChallengeState::Approved, ChallengeAction::Expire) => Some(ChallengeState::Expired),
        (ChallengeState::Approved, ChallengeAction::Consume) => Some(ChallengeState::Consumed),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expiration_and_claim_boundaries() {
        assert!(is_before_expiry(99, 100)); assert!(!is_before_expiry(100, 100));
        let c = SessionClaims { issuer: "issuer", subject: "user", scopes: &["read", "write"], expires_at: 100, not_before: 10 };
        assert_eq!(check_session_claims(&c, "issuer", "user", &["read"], 104, 5), Ok(()));
        assert_eq!(check_session_claims(&c, "issuer", "user", &["read"], 105, 5), Err(ClaimError::Expired));
        assert_eq!(check_session_claims(&c, "issuer", "user", &[], 4, 5), Err(ClaimError::NotYetValid));
        assert_eq!(check_session_claims(&c, "wrong", "user", &[], 11, 0), Err(ClaimError::Issuer));
        assert_eq!(check_session_claims(&c, "issuer", "other", &[], 11, 0), Err(ClaimError::Subject));
        assert_eq!(check_session_claims(&c, "issuer", "user", &["admin"], 11, 0), Err(ClaimError::Scope));
        assert_eq!(check_session_claims(&c, "issuer", "user", &[], 11, -1), Err(ClaimError::InvalidPolicy));
        assert_eq!(check_session_claims(&c, "issuer", "user", &[], i64::MAX, 300), Err(ClaimError::Expired));
    }
    #[test]
    fn dpop_claims_fail_closed() {
        let nonce = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let mut p = DpopClaims { typ: "dpop+jwt", alg: "ES256", jti: "AAAAAAAAAAAAAAAAAAAAAA", htm: "POST", htu: "https://example.test/x", nonce, iat: 100, ath: None, transaction_id: None };
        let mut e = DpopExpected { method: "POST", canonical_target: "https://example.test/x", nonce, now: 160, jti_seen: false, access_token_sha256: None, transaction_id: None };
        assert_eq!(check_dpop_claims(&p, &e), Ok(()));
        e.now = 161; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Time)); e.now = 100;
        e.jti_seen = true; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Replay)); e.jti_seen = false;
        p.jti = "AAAAAAAAAAAAAAAAAAAAAB"; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Structure)); p.jti = "AAAAAAAAAAAAAAAAAAAAAA";
        p.htm = "GET"; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Method)); p.htm = "POST";
        p.htu = "https://example.test/y"; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Target)); p.htu = e.canonical_target;
        p.nonce = "bad"; assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Nonce)); p.nonce = nonce;
        let digest = [0u8; 32]; e.access_token_sha256 = Some(&digest);
        assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::AccessToken));
        let ath = encode_sha256_base64url(&digest); p.ath = Some(&ath); assert_eq!(check_dpop_claims(&p, &e), Ok(()));
        p.transaction_id = Some("x"); assert_eq!(check_dpop_claims(&p, &e), Err(DpopError::Transaction));
    }
    #[test]
    fn state_machine_never_reopens_terminal_states() {
        use ChallengeAction::*; use ChallengeState::*;
        assert_eq!(transition(Pending, Approve), Some(Approved));
        assert_eq!(transition(Approved, Consume), Some(Consumed));
        for state in [Denied, Expired, Consumed] { for action in [Approve, Deny, Expire, Consume] { assert_eq!(transition(state, action), None); } }
    }
}

/// Desktop-v3 token input shape used before hashing in the Worker. This is not
/// token verification. SHA-256 must be supplied by a trusted host implementation.
pub fn valid_access_token_input(token: &str) -> bool {
    !token.is_empty() && token.len() <= 4096 && token.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

/// Compare `ath` with a trusted hash of the exact access token. This performs
/// no signature, expiry, token ownership, or replay verification.
pub fn check_ath(token: &str, ath: &str, sha256: impl Fn(&[u8]) -> [u8; 32]) -> bool {
    valid_access_token_input(token) && ath == encode_sha256_base64url(&sha256(token.as_bytes()))
}

#[cfg(test)]
mod token_tests {
    use super::*;
    #[test]
    fn access_token_shape_and_hash_binding() {
        for value in ["", "with space", "a\nb", "é"] { assert!(!valid_access_token_input(value)); }
        assert!(valid_access_token_input("token-123._"));
        assert!(valid_access_token_input(&"a".repeat(4096)));
        assert!(!valid_access_token_input(&"a".repeat(4097)));
        let hash = |bytes: &[u8]| { assert_eq!(bytes, b"token"); [42; 32] };
        let ath = encode_sha256_base64url(&[42; 32]);
        assert!(check_ath("token", &ath, hash));
        assert!(!check_ath("token", "incorrect", hash));
        assert!(!check_ath("bad token", &ath, |_| panic!("invalid input must not be hashed")));
    }
}

/// Synthetic diagnostic only: no live tokens, claims, replay state or secrets.
/// Bits describe results for fixed public test vectors, not authorization.
#[no_mangle]
pub extern "C" fn auth_shadow_probe_v1() -> u32 {
    let claims = SessionClaims { issuer: "fixture", subject: "user", scopes: &["read"], expires_at: 100, not_before: 10 };
    let nonce = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    let proof = DpopClaims { typ: "dpop+jwt", alg: "ES256", jti: "AAAAAAAAAAAAAAAAAAAAAA", htm: "POST", htu: "https://example.test/", nonce, iat: 100, ath: None, transaction_id: None };
    let mut expected = DpopExpected { method: "POST", canonical_target: "https://example.test/", nonce, now: 100, jti_seen: false, access_token_sha256: None, transaction_id: None };
    let mut result = 0;
    if check_session_claims(&claims, "fixture", "user", &["read"], 99, 0).is_ok() { result |= 1; }
    if check_session_claims(&claims, "fixture", "user", &["read"], 100, 0).is_err() { result |= 2; }
    if check_dpop_claims(&proof, &expected).is_ok() { result |= 4; }
    expected.jti_seen = true;
    if check_dpop_claims(&proof, &expected) == Err(DpopError::Replay) { result |= 8; }
    if transition(ChallengeState::Approved, ChallengeAction::Consume) == Some(ChallengeState::Consumed) { result |= 16; }
    if transition(ChallengeState::Consumed, ChallengeAction::Approve).is_none() { result |= 32; }
    result
}

#[cfg(test)]
mod phase3_shadow_tests {
    #[test] fn synthetic_claims_dpop_and_challenge_probe() { assert_eq!(super::auth_shadow_probe_v1(), 63); }
}

/// Numeric diagnostic ABI only. JavaScript-safe integer seconds, not an
/// authenticator; host remains responsible for nonce, signatures and replay.
#[no_mangle]
pub extern "C" fn auth_dpop_time_shadow_v1(now: f64, issued: f64) -> i32 {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    if !now.is_finite() || !issued.is_finite() || now.fract() != 0.0 || issued.fract() != 0.0 || now.abs() > MAX_SAFE || issued.abs() > MAX_SAFE { return -1; }
    i32::from((now - issued).abs() <= 60.0)
}

/// Time-only diagnostic; no session identity, credentials or state are passed.
#[no_mangle]
pub extern "C" fn auth_expiry_shadow_v1(now: f64, expiry: f64) -> i32 {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    if !now.is_finite() || !expiry.is_finite() || now.fract() != 0.0 || expiry.fract() != 0.0 || now.abs() > MAX_SAFE || expiry.abs() > MAX_SAFE { return -1; }
    i32::from(is_before_expiry(now as i64, expiry as i64))
}

#[cfg(test)]
mod live_time_shadow_tests {
    use super::*;
    #[test] fn dpop_skew_and_session_expiry_boundaries() {
        assert_eq!(auth_dpop_time_shadow_v1(100.0, 40.0), 1);
        assert_eq!(auth_dpop_time_shadow_v1(100.0, 39.0), 0);
        assert_eq!(auth_dpop_time_shadow_v1(f64::NAN, 0.0), -1);
        assert_eq!(auth_expiry_shadow_v1(99.0, 100.0), 1);
        assert_eq!(auth_expiry_shadow_v1(100.0, 100.0), 0);
        assert_eq!(auth_expiry_shadow_v1(0.5, 1.0), -1);
    }
}

/// Numeric subset of the desktop v3 stored-session lifetime policy. The host
/// supplies JS-coerced values and determines whether issued_at is finite.
#[no_mangle]
pub extern "C" fn auth_session_policy_shadow_v1(now: f64, cap: f64, absolute: f64, issued: f64, has_issued: u32) -> u32 {
    u32::from(absolute.is_finite() && !(absolute <= now) && !(absolute - now > cap)
        && (has_issued == 0 || !(absolute - issued > cap)))
}

#[cfg(test)]
mod live_session_policy_shadow_tests {
    use super::auth_session_policy_shadow_v1 as check;
    #[test]
    fn policy_boundaries() {
        assert_eq!(check(100.0, 10.0, 110.0, 100.0, 1), 1);
        assert_eq!(check(100.0, 10.0, 111.0, 100.0, 1), 0);
        assert_eq!(check(100.0, 10.0, 100.0, 100.0, 1), 0);
        assert_eq!(check(100.0, 10.0, 110.0, 99.0, 1), 0);
        assert_eq!(check(100.0, 10.0, 110.0, 0.0, 0), 1);
        assert_eq!(check(100.0, 10.0, f64::NAN, 0.0, 0), 0);
    }
}

/// Classify one ASCII base64url code unit. 255 denotes an invalid character.
#[no_mangle]
pub extern "C" fn auth_base64url_value_shadow_v1(code: u32) -> u32 {
    if code > 127 { return 255; }
    b64_value(code as u8).map(u32::from).unwrap_or(255)
}

/// Finish canonical unpadded base64url JTI validation with 16..=64 decoded bytes.
#[no_mangle]
pub extern "C" fn auth_jti_shape_shadow_v1(length: u32, last: u32, invalid: u32) -> u32 {
    if invalid != 0 || length == 0 || last >= 64 || length % 4 == 1 { return 0; }
    if (length % 4 == 2 && last & 15 != 0) || (length % 4 == 3 && last & 3 != 0) { return 0; }
    let decoded = (length as u64 / 4) * 3 + match length % 4 { 2 => 1, 3 => 2, _ => 0 };
    u32::from((16..=64).contains(&decoded))
}

#[cfg(test)]
mod live_jti_shape_tests {
    use super::*;
    #[test]
    fn canonical_and_bounded() {
        assert_eq!(auth_base64url_value_shadow_v1(b'A' as u32), 0);
        assert_eq!(auth_base64url_value_shadow_v1(b'_' as u32), 63);
        assert_eq!(auth_base64url_value_shadow_v1(b'=' as u32), 255);
        assert_eq!(auth_base64url_value_shadow_v1(256), 255);
        assert_eq!(auth_jti_shape_shadow_v1(22, 0, 0), 1);
        assert_eq!(auth_jti_shape_shadow_v1(22, 1, 0), 0);
        assert_eq!(auth_jti_shape_shadow_v1(86, 0, 0), 1);
        assert_eq!(auth_jti_shape_shadow_v1(87, 0, 0), 0);
        assert_eq!(auth_jti_shape_shadow_v1(22, 0, 1), 0);
    }
}

/// Classify the QR exchange read-side branch, not an actor state transition.
/// 0=other, 1=consumed, 2=denied, 3=expired, 4=approved, 5=claimed.
/// Results: 1=used, 2=denied, 3=expired, 4=scanned, 5=pending, 6=approved.
#[no_mangle]
pub extern "C" fn auth_qr_exchange_branch_shadow_v1(status: u32, expired: u32, reserved: u32) -> u32 {
    if status == 1 { return 1; }
    if status == 2 { return 2; }
    if status == 3 || (expired != 0 && reserved == 0) { return 3; }
    if status == 4 { return 6; }
    if status == 5 { return 4; }
    5
}
#[cfg(test)]
mod live_qr_branch_tests {
    use super::auth_qr_exchange_branch_shadow_v1 as check;
    #[test] fn precedence_and_reservations() {
        assert_eq!(check(1,1,0), 1);
        assert_eq!(check(2,1,0), 2);
        assert_eq!(check(4,1,0), 3);
        assert_eq!(check(4,1,1), 6);
        assert_eq!(check(5,0,0), 4);
        assert_eq!(check(0,0,0), 5);
        assert_eq!(check(3,0,1), 3);
    }
}

/// UTF-16 code-unit comparison for already-decoded DPoP string fields.
#[no_mangle]
pub extern "C" fn auth_dpop_unit_equal_shadow_v1(a: u32, b: u32) -> u32 { u32::from(a == b) }
#[no_mangle]
pub extern "C" fn auth_dpop_method_unit_shadow_v1(code: u32) -> u32 { u32::from((65..=90).contains(&code)) }
/// Host supplies strict presence/type flags, URL canonicality from URL parsing,
/// and equality accumulated from unit comparisons. Kind 2 is optional ath.
#[no_mangle]
pub extern "C" fn auth_dpop_field_shadow_v1(kind: u32, expected_present: u32, actual_present: u32, strings: u32, same_length: u32, equal_units: u32, host_valid: u32, method_valid: u32) -> u32 {
    if (kind == 2 || kind == 3) && expected_present == 0 { return u32::from(actual_present == 0); }
    u32::from(expected_present == 1 && actual_present == 1 && strings == 1 && same_length == 1 && equal_units == 1 && host_valid == 1 && (kind != 0 || method_valid == 1))
}
#[cfg(test)]
mod live_dpop_field_tests {
    use super::*;
    #[test] fn method_and_optional_ath() {
        assert_eq!(auth_dpop_method_unit_shadow_v1(80), 1);
        assert_eq!(auth_dpop_method_unit_shadow_v1(112), 0);
        assert_eq!(auth_dpop_field_shadow_v1(0,1,1,1,1,1,1,1), 1);
        assert_eq!(auth_dpop_field_shadow_v1(0,1,1,1,1,1,1,0), 0);
        assert_eq!(auth_dpop_field_shadow_v1(1,1,1,1,1,1,0,1), 0);
        assert_eq!(auth_dpop_field_shadow_v1(2,0,0,0,0,0,1,1), 1);
        assert_eq!(auth_dpop_field_shadow_v1(2,0,1,1,1,1,1,1), 0);
    }
}

/// Stored-row binding subset; host supplies exact JavaScript strict equality
/// results and remains authoritative for account and credential validation.
#[no_mangle]
pub extern "C" fn auth_session_bindings_shadow_v1(active: u32, origin: u32, username: u32, role: u32) -> u32 {
    u32::from(active == 1 && origin == 1 && username == 1 && role == 1)
}
#[cfg(test)]
mod live_session_binding_tests {
    use super::auth_session_bindings_shadow_v1 as check;
    #[test] fn requires_every_binding() {
        assert_eq!(check(1,1,1,1), 1);
        assert_eq!(check(0,1,1,1), 0);
        assert_eq!(check(1,0,1,1), 0);
        assert_eq!(check(1,1,0,1), 0);
        assert_eq!(check(1,1,1,0), 0);
    }
}

/// Pure request validation before challenge database claims and Turnstile.
/// decision: 0 invalid, 1 deny, 2 approve; token length is JS UTF-16 units.
#[no_mangle]
pub extern "C" fn auth_challenge_request_shadow_v1(decision: u32, browser: u32, confirmed: u32, token_is_string: u32, token_len: u32) -> u32 {
    if decision == 1 { return 1; }
    u32::from(decision == 2 && (browser == 0 || confirmed == 1) && token_is_string == 1 && (1..=2048).contains(&token_len))
}
#[cfg(test)]
mod challenge_request_tests {
    use super::auth_challenge_request_shadow_v1 as check;
    #[test] fn boundaries() {
        assert_eq!(check(1,1,0,0,0), 1);
        assert_eq!(check(0,0,0,1,1), 0);
        assert_eq!(check(2,1,0,1,1), 0);
        assert_eq!(check(2,1,1,1,2048), 1);
        assert_eq!(check(2,0,0,1,2049), 0);
        assert_eq!(check(2,0,0,1,0), 0);
    }
}

/// Header and JWK field-shape checks after strict JSON decoding. Mask bits
/// represent host-observed keys; no proof, key bytes or strings enter WASM.
#[no_mangle]
pub extern "C" fn auth_dpop_header_shadow_v1(header_mask: u32, header_extra: u32, typ_ok: u32, alg_ok: u32, jwk_object: u32, jwk_mask: u32, jwk_extra: u32, key_type_ok: u32, curve_ok: u32) -> u32 {
    u32::from(header_mask == 7 && header_extra == 0 && typ_ok == 1 && alg_ok == 1 && jwk_object == 1 && jwk_mask == 15 && jwk_extra == 0 && key_type_ok == 1 && curve_ok == 1)
}
#[cfg(test)]
mod live_dpop_header_tests {
    use super::auth_dpop_header_shadow_v1 as check;
    #[test] fn header_and_jwk_shape() {
        assert_eq!(check(7,0,1,1,1,15,0,1,1), 1);
        assert_eq!(check(3,0,1,1,1,15,0,1,1), 0);
        assert_eq!(check(7,0,1,0,1,15,0,1,1), 0);
        assert_eq!(check(7,0,1,1,1,15,1,1,1), 0);
        assert_eq!(check(7,0,1,1,0,0,0,0,0), 0);
    }
}

/// Actor create-payload predicate on host-classified types and lengths.
/// Token syntax and JS coercions remain in the host; no identities enter WASM.
#[no_mangle]
pub extern "C" fn auth_qr_create_shadow_v1(token_ok: u32, user_ok: u32, role_ok: u32, creator_ok: u32, request_ok: u32, expiry_ok: u32, creator_kind: u32, user_nonempty: u32, role_nonempty: u32, request_present: u32) -> u32 {
    if token_ok != 1 || user_ok != 1 || role_ok != 1 || creator_ok != 1 || request_ok != 1 || expiry_ok != 1 { return 0; }
    if creator_kind == 1 { return u32::from(user_nonempty == 0 && role_nonempty == 0 && request_present == 0); }
    if creator_kind == 2 { return u32::from(user_nonempty == 0 && role_nonempty == 0 && request_present == 1); }
    u32::from(user_nonempty == 1 && role_nonempty == 1 && request_present == 0)
}
#[cfg(test)]
mod qr_create_shadow_tests {
    use super::auth_qr_create_shadow_v1 as check;
    #[test] fn variants() {
        assert_eq!(check(1,1,1,1,1,1,1,0,0,0), 1);
        assert_eq!(check(1,1,1,1,1,1,2,0,0,1), 1);
        assert_eq!(check(1,1,1,1,1,1,2,1,0,1), 0);
        assert_eq!(check(1,1,1,1,1,1,0,1,1,0), 1);
        assert_eq!(check(1,1,1,1,1,0,0,1,1,0), 0);
    }
}

/// Actor terminal-code mapping: 1 expired, 2 denied, 3 consumed, 0 other.
#[no_mangle]
pub extern "C" fn auth_qr_terminal_shadow_v1(status: u32) -> u32 {
    match status { 1 => 1, 2 => 2, 3 => 3, _ => 0 }
}
#[cfg(test)]
mod qr_terminal_tests {
    use super::auth_qr_terminal_shadow_v1 as check;
    #[test] fn terminal_mapping() { assert_eq!(check(1),1); assert_eq!(check(2),2); assert_eq!(check(3),3); assert_eq!(check(0),0); }
}

/// QR actor status-only eligibility after terminal checks; never predicts CAS.
/// action 0 claim/bind, 1 approve, 2 consume; status 1 pending, 2 claimed,
/// 3 approved, 0 other. Result 0 allowed, 1 used, 2 not claimed, 3 wait.
#[no_mangle]
pub extern "C" fn auth_qr_status_eligibility_shadow_v1(action: u32, status: u32) -> u32 {
    match action {
        0 => if status == 1 || status == 2 { 0 } else { 1 },
        1 => if status == 2 { 0 } else { 2 },
        2 => if status == 3 { 0 } else { 3 },
        _ => 4,
    }
}
#[cfg(test)]
mod qr_eligibility_shadow_tests {
    use super::auth_qr_status_eligibility_shadow_v1 as check;
    #[test] fn actor_status_gates() {
        assert_eq!(check(0,1),0); assert_eq!(check(0,2),0); assert_eq!(check(0,3),1);
        assert_eq!(check(1,2),0); assert_eq!(check(1,1),2);
        assert_eq!(check(2,3),0); assert_eq!(check(2,2),3); assert_eq!(check(3,0),4);
    }
}

/// Required and optional DPoP payload key shape after strict JSON decoding.
#[no_mangle]
pub extern "C" fn auth_dpop_claim_keys_shadow_v1(required_mask: u32, unknown: u32) -> u32 {
    u32::from(required_mask == 31 && unknown == 0)
}
#[cfg(test)]
mod dpop_claim_keys_shadow_tests {
    use super::auth_dpop_claim_keys_shadow_v1 as check;
    #[test] fn key_shape() { assert_eq!(check(31,0),1); assert_eq!(check(30,0),0); assert_eq!(check(31,1),0); }
}

/// QR pure predicates. Host supplies JS-normalized equality/type flags.
#[no_mangle]
pub extern "C" fn auth_qr_reservation_shadow_v1(present: u32, expiry: f64, now: f64) -> u32 {
    u32::from(present == 1 && now <= expiry + 30000.0)
}
#[no_mangle]
pub extern "C" fn auth_qr_device_shadow_v1(kind: u32, relevant: u32, stored: u32, equal: u32) -> u32 {
    u32::from((kind == 0 || kind == 1) && relevant == 1 && stored == 1 && equal == 0)
}
#[no_mangle]
pub extern "C" fn auth_qr_review_shadow_v1(same: u32, owner: u32, admin: u32) -> u32 {
    u32::from(same == 1 || owner == 1 || admin == 1)
}
#[cfg(test)]
mod qr_pure_predicate_tests {
    use super::*;
    #[test] fn boundaries() {
        assert_eq!(auth_qr_reservation_shadow_v1(1,100.0,30100.0),1);
        assert_eq!(auth_qr_reservation_shadow_v1(1,100.0,30101.0),0);
        assert_eq!(auth_qr_reservation_shadow_v1(0,100.0,100.0),0);
        assert_eq!(auth_qr_device_shadow_v1(0,1,1,0),1);
        assert_eq!(auth_qr_device_shadow_v1(0,0,1,0),0);
        assert_eq!(auth_qr_review_shadow_v1(0,1,0),1);
        assert_eq!(auth_qr_review_shadow_v1(0,0,0),0);
    }
}

/// Limits of the Worker's strict JSON parser, not JSON syntax validation.
#[no_mangle]
pub extern "C" fn auth_json_budget_shadow_v1(depth: u32, nodes: u32) -> u32 { u32::from(depth <= 8 && nodes <= 100) }
#[cfg(test)]
mod json_budget_shadow_tests {
    use super::auth_json_budget_shadow_v1 as check;
    #[test] fn boundaries() { assert_eq!(check(8,100),1); assert_eq!(check(9,1),0); assert_eq!(check(1,101),0); }
}

/// Strict JSON syntax and duplicate-key checker operating on JavaScript UTF-16
/// code units, including lone surrogates and escaped aliases. It mirrors the
/// Worker's parser budgets. It does not authenticate or retain a proof.
pub fn strict_proof_json(input: &[u16]) -> bool {
    struct Parser<'a> { text: &'a [u16], pos: usize, nodes: usize }
    impl<'a> Parser<'a> {
        fn peek(&self) -> u16 { self.text.get(self.pos).copied().unwrap_or(0) }
        fn take(&mut self, c: u16) -> bool {
            if self.peek() == c && self.pos < self.text.len() { self.pos += 1; true } else { false }
        }
        fn ws(&mut self) { while matches!(self.peek(), 0x20 | 0x09 | 0x0a | 0x0d) && self.pos < self.text.len() { self.pos += 1; } }
        fn string(&mut self) -> Option<Vec<u16>> {
            if !self.take(34) { return None; }
            let mut out = Vec::new();
            while self.pos < self.text.len() {
                let c = self.peek(); self.pos += 1;
                match c {
                    34 => return Some(out),
                    0..=31 => return None,
                    92 => {
                        if self.pos >= self.text.len() { return None; }
                        let escaped = self.peek(); self.pos += 1;
                        match escaped {
                            34 | 92 | 47 => out.push(escaped),
                            98 => out.push(8), 102 => out.push(12), 110 => out.push(10),
                            114 => out.push(13), 116 => out.push(9),
                            117 => {
                                let mut n: u16 = 0;
                                for _ in 0..4 {
                                    if self.pos >= self.text.len() { return None; }
                                    let digit = match self.peek() {
                                        48..=57 => self.peek() - 48,
                                        65..=70 => self.peek() - 65 + 10,
                                        97..=102 => self.peek() - 97 + 10,
                                        _ => return None,
                                    };
                                    self.pos += 1; n = n * 16 + digit;
                                }
                                out.push(n);
                            },
                            _ => return None,
                        }
                    },
                    _ => out.push(c),
                }
            }
            None
        }
        fn literal(&mut self, word: &[u16]) -> bool {
            if self.text.get(self.pos..self.pos + word.len()) == Some(word) { self.pos += word.len(); true } else { false }
        }
        fn digit(&mut self) -> bool {
            if matches!(self.peek(), 48..=57) && self.pos < self.text.len() { self.pos += 1; true } else { false }
        }
        fn number(&mut self) -> bool {
            self.take(45);
            if !self.take(48) {
                if !matches!(self.peek(), 49..=57) { return false; }
                self.pos += 1; while self.digit() {}
            }
            if self.take(46) { if !self.digit() { return false; } while self.digit() {} }
            if self.take(101) || self.take(69) {
                if !self.take(43) { self.take(45); }
                if !self.digit() { return false; } while self.digit() {}
            }
            true
        }
        fn value(&mut self, depth: usize) -> bool {
            if depth > 8 { return false; }
            self.nodes += 1; if self.nodes > 100 { return false; }
            self.ws();
            match self.peek() {
                34 => self.string().is_some(),
                123 => {
                    self.pos += 1; self.ws(); if self.take(125) { return true; }
                    let mut keys: Vec<Vec<u16>> = Vec::new();
                    loop {
                        self.ws(); let key = match self.string() { Some(k) => k, None => return false };
                        if keys.contains(&key) { return false; } keys.push(key);
                        self.ws(); if !self.take(58) || !self.value(depth + 1) { return false; }
                        self.ws(); if self.take(125) { return true; } if !self.take(44) { return false; }
                    }
                },
                91 => {
                    self.pos += 1; self.ws(); if self.take(93) { return true; }
                    loop {
                        if !self.value(depth + 1) { return false; }
                        self.ws(); if self.take(93) { return true; } if !self.take(44) { return false; }
                    }
                },
                116 => self.literal(&[116,114,117,101]),
                102 => self.literal(&[102,97,108,115,101]),
                110 => self.literal(&[110,117,108,108]),
                45 | 48..=57 => self.number(),
                _ => false,
            }
        }
    }
    let mut parser = Parser { text: input, pos: 0, nodes: 0 };
    if !parser.value(0) { return false; }
    parser.ws(); parser.pos == input.len()
}

/// Caller owns the fixed-length buffer until `auth_json_free_v1`; use only for
/// bounded shadow input. No user-provided pointer is accepted from a network.
#[no_mangle]
pub extern "C" fn auth_json_alloc_v1(len: u32) -> *mut u16 {
    if len > 8192 { return core::ptr::null_mut(); }
    Box::into_raw(vec![0u16; len as usize].into_boxed_slice()) as *mut u16
}
#[no_mangle]
pub unsafe extern "C" fn auth_json_validate_v1(ptr: *const u16, len: u32) -> u32 {
    if ptr.is_null() || len > 8192 { return 0; }
    u32::from(strict_proof_json(core::slice::from_raw_parts(ptr, len as usize)))
}
#[no_mangle]
pub unsafe extern "C" fn auth_json_free_v1(ptr: *mut u16, len: u32) {
    if ptr.is_null() || len > 8192 { return; }
    let slice = core::slice::from_raw_parts_mut(ptr, len as usize);
    slice.fill(0);
    drop(Box::from_raw(slice as *mut [u16]));
}

#[cfg(test)]
mod strict_proof_json_tests {
    use super::*;
    fn check(s: &str) -> bool { strict_proof_json(&s.encode_utf16().collect::<Vec<_>>()) }
    #[test] fn syntax_and_duplicate_aliases() {
        for s in ["{}", "[true,false,null,-1.2e+3]", "{\"a\":{\"b\":2}}", "{\"𝄞\":1}"] { assert!(check(s), "{s}"); }
        for s in ["", "[1,]", "01", "1.", "{\"a\":1,\"a\":2}", "{\"a\":1,\"\\u0061\":2}", "{\"x\":{\"y\":1,\"y\":2}}", "\"\\q\""] { assert!(!check(s), "{s}"); }
        assert!(!check(&format!("[{}]", vec!["0"; 100].join(","))));
        assert!(!check("[[[[[[[[[0]]]]]]]]]"));
    }
}
