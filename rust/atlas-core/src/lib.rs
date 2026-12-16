//! Shared, I/O-free primitives. This initial module is not yet a replacement
//! for the Worker's existing DTOs or the finance core's rounding contract.

/// Validate a canonical uppercase ULID (Crockford base32, 128-bit range).
pub fn is_canonical_ulid(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 26
        && matches!(bytes[0], b'0'..=b'7')
        && bytes[1..].iter().all(|c| matches!(c, b'0'..=b'9' | b'A'..=b'H' | b'J' | b'K' | b'M' | b'N' | b'P'..=b'T' | b'V'..=b'Z'))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_ulids() {
        assert!(is_canonical_ulid("01ARZ3NDEKTSV4RRFFQ69G5FAV"));
        for invalid in ["81ARZ3NDEKTSV4RRFFQ69G5FAV", "01ARZ3NDEKTSV4RRFFQ69G5FAI", "01arz3ndektsv4rrffq69g5fav", "", "01ARZ3NDEKTSV4RRFFQ69G5FA"] {
            assert!(!is_canonical_ulid(invalid));
        }
    }
}
