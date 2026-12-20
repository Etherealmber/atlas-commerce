//! Independent experimental snapshot JSON and SHA-256 shadow. Never authenticates
//! a backup, makes a restore decision, or substitutes for Worker WebCrypto.
use crate::scrub_shadow::{Parser, V};

fn string(out: &mut String, value: &[u16]) {
    out.push('"');
    let mut i = 0;
    while i < value.len() {
        let c = value[i]; i += 1;
        match c {
            34 => out.push_str("\\\""), 92 => out.push_str("\\\\"),
            8 => out.push_str("\\b"), 9 => out.push_str("\\t"), 10 => out.push_str("\\n"),
            12 => out.push_str("\\f"), 13 => out.push_str("\\r"),
            0..=31 => out.push_str(&format!("\\u{c:04x}")),
            0xd800..=0xdbff if i < value.len() && (0xdc00..=0xdfff).contains(&value[i]) => {
                let cp = 0x10000 + (((c as u32) - 0xd800) << 10) + ((value[i] as u32) - 0xdc00);
                out.push(char::from_u32(cp).unwrap()); i += 1;
            },
            0xd800..=0xdfff => out.push_str(&format!("\\u{c:04x}")),
            _ => out.push(char::from_u32(c as u32).unwrap()),
        }
    }
    out.push('"');
}

// Rust's shortest-roundtrip digits and ECMAScript's exponent thresholds.
// Decimal tie-breaking is a remaining shadow parity risk and never controls restore.
fn number(units: &[u16]) -> Option<String> {
    let n: f64 = String::from_utf16(units).ok()?.parse().ok()?;
    if !n.is_finite() { return Some("null".into()); }
    if n == 0.0 { return Some("0".into()); }
    let raw = n.abs().to_string();
    let (mantissa, exp) = match raw.find(['e', 'E']) {
        Some(i) => (&raw[..i], raw[i+1..].parse::<i32>().ok()?), None => (raw.as_str(), 0),
    };
    let point = mantissa.find('.').unwrap_or(mantissa.len()) as i32;
    let all: String = mantissa.chars().filter(|c| *c != '.').collect();
    let leading = all.bytes().take_while(|&c| c == b'0').count();
    let digits = all[leading..].trim_end_matches('0');
    if digits.is_empty() { return Some("0".into()); }
    let exponent = point + exp - leading as i32 - 1;
    let mut result = if n.is_sign_negative() { "-".to_string() } else { String::new() };
    if !(-6..21).contains(&exponent) {
        result.push(digits.as_bytes()[0] as char);
        if digits.len() > 1 { result.push('.'); result.push_str(&digits[1..]); }
        result.push('e'); if exponent >= 0 { result.push('+'); }
        result.push_str(&exponent.to_string());
    } else {
        let offset = exponent + 1;
        if offset <= 0 { result.push_str("0."); result.push_str(&"0".repeat((-offset) as usize)); result.push_str(digits); }
        else if offset as usize >= digits.len() { result.push_str(digits); result.push_str(&"0".repeat(offset as usize - digits.len())); }
        else { result.push_str(&digits[..offset as usize]); result.push('.'); result.push_str(&digits[offset as usize..]); }
    }
    Some(result)
}
fn index(key: &[u16]) -> Option<u32> {
    if key.is_empty() || key.len() > 10 || (key.len() > 1 && key[0] == 48) { return None; }
    let mut n = 0u64;
    for &c in key { if !(48..=57).contains(&c) { return None; } n = n * 10 + (c - 48) as u64; }
    if n >= u32::MAX as u64 { None } else { Some(n as u32) }
}
fn render(v: &V, out: &mut String) -> Option<()> {
    match v {
        V::Null => out.push_str("null"), V::Bool(b) => out.push_str(if *b {"true"} else {"false"}),
        V::Num(n) => out.push_str(&number(n)?), V::Str(s) => string(out, s),
        V::Arr(a) => { out.push('['); for (i, v) in a.iter().enumerate() { if i > 0 { out.push(','); } render(v, out)?; } out.push(']'); },
        V::Obj(o) => {
            let mut keys: Vec<_> = o.iter().enumerate().collect();
            keys.sort_by_key(|(i, (k, _))| match index(k) { Some(n) => (0, n as usize), None => (1, *i) });
            out.push('{'); for (i, (_, (k, v))) in keys.iter().enumerate() { if i > 0 { out.push(','); } string(out, k); out.push(':'); render(v, out)?; } out.push('}');
        }
    }
    Some(())
}
/// Mirrors JSON.parse followed by JSON.stringify for the shadow candidate.
/// The input is bounded UTF-16 and duplicate keys use the Worker's last value.
pub fn canonicalize_json(input: &[u16]) -> Option<String> {
    if input.len() > 1_000_000 { return None; }
    let mut parser = Parser { s: input, p: 0 };
    let value = parser.value(0)?; parser.ws(); if parser.p != input.len() { return None; }
    let mut out = String::new(); render(&value, &mut out)?; Some(out)
}

// FIPS 180-4 SHA-256 for diagnostic comparison only; Worker WebCrypto remains
// authoritative. Not an authentication primitive and not used for decisions.
fn sha256(bytes: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    let mut data = bytes.to_vec(); let bits = (data.len() as u64) * 8; data.push(0x80);
    while data.len() % 64 != 56 { data.push(0); } data.extend_from_slice(&bits.to_be_bytes());
    for block in data.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in block.chunks_exact(4).enumerate() { w[i] = u32::from_be_bytes([word[0],word[1],word[2],word[3]]); }
        for i in 16..64 { let a = w[i-15]; let b = w[i-2]; w[i] = w[i-16].wrapping_add(a.rotate_right(7)^a.rotate_right(18)^(a>>3)).wrapping_add(w[i-7]).wrapping_add(b.rotate_right(17)^b.rotate_right(19)^(b>>10)); }
        let [mut a,mut b,mut c,mut d,mut e,mut f,mut g,mut z] = h;
        for i in 0..64 {
            let t1 = z.wrapping_add(e.rotate_right(6)^e.rotate_right(11)^e.rotate_right(25)).wrapping_add((e&f)^(!e&g)).wrapping_add(K[i]).wrapping_add(w[i]);
            let t2 = (a.rotate_right(2)^a.rotate_right(13)^a.rotate_right(22)).wrapping_add((a&b)^(a&c)^(b&c));
            z=g; g=f; f=e; e=d.wrapping_add(t1); d=c; c=b; b=a; a=t1.wrapping_add(t2);
        }
        for (v, x) in h.iter_mut().zip([a,b,c,d,e,f,g,z]) { *v = v.wrapping_add(x); }
    }
    let mut out = [0u8;32]; for (chunk, v) in out.chunks_exact_mut(4).zip(h) { chunk.copy_from_slice(&v.to_be_bytes()); } out
}
/// Canonicalize independently, hash the UTF-8 result, and verify lowercase hex.
pub fn canonical_json_digest(input: &[u16], claimed: &str) -> Option<bool> {
    if claimed.len() != 64 || !claimed.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Some(false); }
    let text = canonicalize_json(input)?; let digest = sha256(text.as_bytes());
    const HEX: &[u8;16] = b"0123456789abcdef";
    Some(digest.iter().enumerate().all(|(i, b)| claimed.as_bytes()[i*2] == HEX[(b >> 4) as usize] && claimed.as_bytes()[i*2+1] == HEX[(b & 15) as usize]))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn u(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
    #[test] fn canonical_vectors() {
        for (raw, expected) in [
            (r#"{"z":0,"10":1,"2":2,"01":3,"z":4}"#, r#"{"2":2,"10":1,"z":4,"01":3}"#),
            (r#"["é😀","\ud800","\n",1.2300e-7,-0,1e21,0.000001]"#, r#"["é😀","\ud800","\n",1.23e-7,0,1e+21,0.000001]"#),
        ] { assert_eq!(canonicalize_json(&u(raw)).as_deref(), Some(expected)); }
        for invalid in ["01", "1.", "[1,]", "{\"a\":}"] { assert_eq!(canonicalize_json(&u(invalid)), None); }
    }
    // JSON.parse rounds decimal input to binary64; JSON.stringify prints the
    // shortest round-tripping decimal. This is not financial decimal rounding.
    #[test] fn decimal_rounding_boundaries() {
        for (input, expected) in [
            ("1.00000000000000011102230246251565404236316680908203125", "1"),
            ("1.00000000000000011102230246251565404236316680908203126", "1.0000000000000002"),
            ("1.00000000000000033306690738754696212708950042724609375", "1.0000000000000004"),
            ("-1.00000000000000011102230246251565404236316680908203125", "-1"),
            ("1.23456789012345625", "1.2345678901234562"),
            ("1.23456789012345675", "1.2345678901234567"),
            ("2.675", "2.675"), ("1.005", "1.005"),
            ("9007199254740993", "9007199254740992"),
            ("9007199254740995", "9007199254740996"),
            ("1000000000000000128", "1000000000000000100"),
            ("-0.000", "0"), ("1.23000", "1.23"),
            ("0.0000001", "1e-7"), ("0.0000010", "0.000001"),
            ("2.2250738585072012e-308", "2.2250738585072014e-308"),
            ("2.4703282292062327e-324", "0"),
        ] { assert_eq!(canonicalize_json(&u(input)).as_deref(), Some(expected), "input {input}"); }
    }
    #[test] fn digest_vectors() {
        let abc = sha256(b"abc");
        assert_eq!(abc.iter().map(|x| format!("{x:02x}")).collect::<String>(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(canonical_json_digest(&u("[]"), "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"), Some(true));
        assert_eq!(canonical_json_digest(&u("[ ]"), &"0".repeat(64)), Some(false));
        assert_eq!(canonical_json_digest(&u("[]"), &"F".repeat(64)), Some(false));
        assert_eq!(canonical_json_digest(&u("[]"), "abc"), Some(false));
    }
}

/// UTF-16 ABI. Return 2 when unsupported/invalid; never used to authorize.
#[no_mangle]
pub unsafe extern "C" fn backup_canonical_digest_verify_v1(json: *const u16, len: u32, hash: *const u16, hash_len: u32) -> u32 {
    if json.is_null() || hash.is_null() || len > 1_000_000 || hash_len != 64 { return 2; }
    let input = core::slice::from_raw_parts(json, len as usize);
    let claimed = match String::from_utf16(core::slice::from_raw_parts(hash, hash_len as usize)) { Ok(s) => s, Err(_) => return 2 };
    match canonical_json_digest(input, &claimed) { Some(true) => 1, Some(false) => 0, None => 2 }
}
