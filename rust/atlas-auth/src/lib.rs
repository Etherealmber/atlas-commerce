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
