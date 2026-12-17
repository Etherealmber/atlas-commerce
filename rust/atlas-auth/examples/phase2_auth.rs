//! Native-only contract driver for Vitest; not a Worker interface.
use atlas_auth::{check_dpop_claims, check_session_claims, DpopClaims, DpopExpected, SessionClaims};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.get(1).map(String::as_str) == Some("session") {
        let c = SessionClaims { issuer: &a[2], subject: &a[3], scopes: &["read"], not_before: 10, expires_at: 100 };
        let result = check_session_claims(&c, "issuer", "user", &[&a[4]], a[5].parse().unwrap(), 5);
        println!("{}", result.is_ok());
    } else if a.get(1).map(String::as_str) == Some("dpop") {
        let nonce = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let mut digest = [0u8; 32];
        if a[9] != "-" {
            for (i, out) in digest.iter_mut().enumerate() { *out = u8::from_str_radix(&a[9][2*i..2*i+2], 16).unwrap(); }
        }
        let proof = DpopClaims { typ: "dpop+jwt", alg: "ES256", jti: &a[2], htm: &a[3], htu: &a[4], nonce: &a[5], iat: a[6].parse().unwrap(), ath: if a[7] == "-" { None } else { Some(&a[7]) }, transaction_id: None };
        let expected = DpopExpected { method: "POST", canonical_target: "https://example.test/x", nonce, now: 100, jti_seen: a[8] == "true", access_token_sha256: if a[9] != "-" { Some(&digest) } else { None }, transaction_id: None };
        println!("{}", check_dpop_claims(&proof, &expected).is_ok());
    } else if a.get(1).map(String::as_str) == Some("ath") {
        let mut digest = [0u8; 32];
        for (i, out) in digest.iter_mut().enumerate() { *out = u8::from_str_radix(&a[4][2*i..2*i+2], 16).unwrap(); }
        println!("{}", atlas_auth::check_ath(&a[2], &a[3], |_| digest));
    } else { std::process::exit(2); }
}
