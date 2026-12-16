//! Rust protocol core for the Upstash Redis REST adapter.
//!
//! The Cloudflare Worker owns HTTPS `fetch` because it is the platform network
//! API. This crate owns the Redis command wire format, bounds, result contract,
//! and sanitized upstream error classification. The Worker calls this core via
//! a zero-import WebAssembly C ABI when the optional artifact is bundled; a
//! TypeScript/JSON protocol fallback is available when it is absent.

use core::slice;

pub const ABI_VERSION: u32 = 1;
pub const OP_PING: u32 = 1;
pub const OP_GET: u32 = 2;
pub const OP_SET: u32 = 3;
pub const OP_BUMP: u32 = 4;

pub const RESULT_OK: i32 = 0;
pub const RESULT_AUTH_REJECTED: i32 = 1;
pub const RESULT_REDIRECT_REJECTED: i32 = 2;
pub const RESULT_HTTP_ERROR: i32 = 3;
pub const RESULT_COMMAND_ERROR: i32 = 4;
pub const RESULT_INVALID_RESPONSE: i32 = 5;

const ERR_NULL_PTR: i32 = -1;
const ERR_BOUNDS: i32 = -2;
const ERR_INVALID_INPUT: i32 = -3;
const MAX_KEY_BYTES: usize = 4_096;
const MAX_VALUE_BYTES: usize = 2_000_000;
const MAX_COMMAND_BYTES: usize = 12_100_000;
const MAX_ALLOC_BYTES: usize = 16_000_000;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_TTL_SECONDS: u64 = 86_400;

const BUMP_SCRIPT: &str = "local current = tonumber(redis.call('GET', KEYS[1]) or '1'); local minimum = tonumber(ARGV[1]) or 1; if current < minimum then current = minimum end; current = current + 1; redis.call('SET', KEYS[1], tostring(current)); return current";

fn read_bytes<'a>(ptr: *const u8, len: usize, max_len: usize) -> Result<&'a [u8], i32> {
    if len > max_len {
        return Err(ERR_BOUNDS);
    }
    if len == 0 {
        return Ok(&[]);
    }
    if ptr.is_null() {
        return Err(ERR_NULL_PTR);
    }
    if (ptr as usize).checked_add(len).is_none() {
        return Err(ERR_BOUNDS);
    }
    Ok(unsafe { slice::from_raw_parts(ptr, len) })
}

fn push_json_string(out: &mut Vec<u8>, value: &[u8]) -> Result<(), i32> {
    core::str::from_utf8(value).map_err(|_| ERR_INVALID_INPUT)?;
    out.push(b'"');
    for &byte in value {
        match byte {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'\x08' => out.extend_from_slice(b"\\b"),
            b'\x0c' => out.extend_from_slice(b"\\f"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            0x00..=0x1f => {
                const HEX: &[u8; 16] = b"0123456789abcdef";
                out.extend_from_slice(b"\\u00");
                out.push(HEX[(byte >> 4) as usize]);
                out.push(HEX[(byte & 0x0f) as usize]);
            }
            _ => out.push(byte),
        }
    }
    out.push(b'"');
    Ok(())
}

fn append_string(out: &mut Vec<u8>, value: &[u8]) -> Result<(), i32> {
    out.push(b',');
    push_json_string(out, value)
}

fn build_command(
    op: u32,
    key: &[u8],
    value: &[u8],
    ttl_seconds: f64,
    minimum: f64,
) -> Result<Vec<u8>, i32> {
    if key.len() > MAX_KEY_BYTES || value.len() > MAX_VALUE_BYTES {
        return Err(ERR_BOUNDS);
    }
    core::str::from_utf8(key).map_err(|_| ERR_INVALID_INPUT)?;
    core::str::from_utf8(value).map_err(|_| ERR_INVALID_INPUT)?;

    let mut out = Vec::with_capacity(64 + key.len().saturating_mul(6) + value.len().saturating_mul(6));
    out.push(b'[');
    match op {
        OP_PING => {
            push_json_string(&mut out, b"PING")?;
        }
        OP_GET => {
            push_json_string(&mut out, b"GET")?;
            append_string(&mut out, key)?;
        }
        OP_SET => {
            if !ttl_seconds.is_finite() || ttl_seconds < 0.0 {
                return Err(ERR_INVALID_INPUT);
            }
            let ttl = (ttl_seconds.floor() as u64).clamp(1, MAX_TTL_SECONDS);
            push_json_string(&mut out, b"SET")?;
            append_string(&mut out, key)?;
            append_string(&mut out, value)?;
            append_string(&mut out, b"EX")?;
            out.extend_from_slice(format!(",{ttl}").as_bytes());
        }
        OP_BUMP => {
            if !minimum.is_finite() || minimum < 0.0 || minimum > MAX_SAFE_INTEGER as f64 {
                return Err(ERR_INVALID_INPUT);
            }
            let min = (minimum.floor() as u64).max(1);
            push_json_string(&mut out, b"EVAL")?;
            append_string(&mut out, BUMP_SCRIPT.as_bytes())?;
            out.extend_from_slice(b",1");
            append_string(&mut out, key)?;
            out.extend_from_slice(format!(",{min}").as_bytes());
        }
        _ => return Err(ERR_INVALID_INPUT),
    }
    out.push(b']');
    if out.len() > MAX_COMMAND_BYTES {
        return Err(ERR_BOUNDS);
    }
    Ok(out)
}

fn validate_response(
    op: u32,
    status: u32,
    parsed_object: bool,
    has_result: bool,
    has_error: bool,
    result_kind: u32,
    result: &[u8],
) -> i32 {
    if status == 401 || status == 403 {
        return RESULT_AUTH_REJECTED;
    }
    if (300..400).contains(&status) {
        return RESULT_REDIRECT_REJECTED;
    }
    if !(200..300).contains(&status) {
        return RESULT_HTTP_ERROR;
    }
    if !parsed_object {
        return RESULT_INVALID_RESPONSE;
    }
    // Upstash command errors commonly contain only `{ "error": ... }` and
    // omit `result`; the presence of the error field takes precedence over
    // result-shape validation (including when its value is null).
    if has_error {
        return RESULT_COMMAND_ERROR;
    }
    if !has_result {
        return RESULT_INVALID_RESPONSE;
    }

    match op {
        OP_PING if result_kind == 1 && result == b"PONG" => RESULT_OK,
        OP_GET if result_kind == 0 || result_kind == 1 => RESULT_OK,
        OP_SET if result_kind == 1 && result == b"OK" => RESULT_OK,
        OP_BUMP if result_kind == 2 => match core::str::from_utf8(result)
            .ok()
            .and_then(|raw| raw.parse::<u64>().ok())
        {
            Some(number) if (1..=MAX_SAFE_INTEGER).contains(&number) => RESULT_OK,
            _ => RESULT_INVALID_RESPONSE,
        },
        _ => RESULT_INVALID_RESPONSE,
    }
}

#[no_mangle]
pub extern "C" fn ur_abi_version() -> u32 {
    ABI_VERSION
}

/// Allocate an 8-byte-aligned input/output buffer in WASM linear memory.
#[no_mangle]
pub extern "C" fn ur_alloc(byte_len: usize) -> *mut u8 {
    if byte_len == 0 || byte_len > MAX_ALLOC_BYTES {
        return core::ptr::null_mut();
    }
    let units = byte_len.saturating_add(7) / 8;
    let words = vec![0u64; units].into_boxed_slice();
    Box::into_raw(words) as *mut u64 as *mut u8
}

#[no_mangle]
pub extern "C" fn ur_dealloc(ptr: *mut u8, byte_len: usize) {
    if ptr.is_null() || byte_len == 0 || byte_len > MAX_ALLOC_BYTES || (ptr as usize) % 8 != 0 {
        return;
    }
    let units = byte_len.saturating_add(7) / 8;
    let boxed = core::ptr::slice_from_raw_parts_mut(ptr as *mut u64, units);
    unsafe { drop(Box::from_raw(boxed)); }
}

/// Build one canonical Upstash REST command body. A positive return value is
/// the required output size when the caller's output buffer is too small.
#[no_mangle]
pub extern "C" fn ur_build_command(
    op: u32,
    key_ptr: *const u8,
    key_len: usize,
    value_ptr: *const u8,
    value_len: usize,
    ttl_seconds: f64,
    minimum: f64,
    out_ptr: *mut u8,
    out_capacity: usize,
) -> i32 {
    let key = match read_bytes(key_ptr, key_len, MAX_KEY_BYTES) {
        Ok(value) => value,
        Err(code) => return code,
    };
    let value = match read_bytes(value_ptr, value_len, MAX_VALUE_BYTES) {
        Ok(value) => value,
        Err(code) => return code,
    };
    let body = match build_command(op, key, value, ttl_seconds, minimum) {
        Ok(body) => body,
        Err(code) => return code,
    };
    if body.len() > i32::MAX as usize {
        return ERR_BOUNDS;
    }
    if out_capacity < body.len() {
        return body.len() as i32;
    }
    if out_ptr.is_null() {
        return ERR_NULL_PTR;
    }
    if (out_ptr as usize).checked_add(body.len()).is_none() {
        return ERR_BOUNDS;
    }
    unsafe { slice::from_raw_parts_mut(out_ptr, body.len()).copy_from_slice(&body); }
    body.len() as i32
}

/// Classify HTTP and JSON result metadata without including upstream text or
/// credentials in an error. `result_kind`: 0=null, 1=string, 2=number, 3=other.
#[no_mangle]
pub extern "C" fn ur_validate_response(
    op: u32,
    status: u32,
    parsed_object: u32,
    has_result: u32,
    has_error: u32,
    result_kind: u32,
    result_ptr: *const u8,
    result_len: usize,
) -> i32 {
    if parsed_object > 1 || has_result > 1 || has_error > 1 || result_kind > 3 {
        return RESULT_INVALID_RESPONSE;
    }
    let result = match read_bytes(result_ptr, result_len, MAX_VALUE_BYTES) {
        Ok(value) => value,
        Err(_) => return RESULT_INVALID_RESPONSE,
    };
    validate_response(
        op,
        status,
        parsed_object == 1,
        has_result == 1,
        has_error == 1,
        result_kind,
        result,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_ping_and_get_commands() {
        assert_eq!(build_command(OP_PING, b"", b"", 0.0, 0.0).unwrap(), br#"["PING"]"#);
        assert_eq!(build_command(OP_GET, b"scope|a:key", b"", 0.0, 0.0).unwrap(), br#"["GET","scope|a:key"]"#);
    }

    #[test]
    fn builds_set_with_json_escaping_and_bounded_expiry() {
        let body = build_command(OP_SET, b"k\"\\", "line\n\u{0001}🙂".as_bytes(), 0.0, 0.0).unwrap();
        assert_eq!(String::from_utf8(body).unwrap(), r#"["SET","k\"\\","line\n\u0001🙂","EX",1]"#);
        assert_eq!(build_command(OP_SET, b"key", b"value", 99_999.0, 0.0).unwrap(), br#"["SET","key","value","EX",86400]"#);
    }

    #[test]
    fn builds_generation_script_command() {
        let body = build_command(OP_BUMP, b"scope|cache:gen", b"", 0.0, 41.0).unwrap();
        let text = String::from_utf8(body).unwrap();
        assert!(text.starts_with("[\"EVAL\",\"local current = tonumber(redis.call('GET', KEYS[1]) or '1');"));
        assert!(text.ends_with(",1,\"scope|cache:gen\",41]"));
    }

    #[test]
    fn rejects_invalid_commands_and_oversized_values() {
        assert_eq!(build_command(99, b"", b"", 0.0, 0.0), Err(ERR_INVALID_INPUT));
        assert_eq!(build_command(OP_SET, b"", b"", f64::NAN, 0.0), Err(ERR_INVALID_INPUT));
        assert_eq!(build_command(OP_BUMP, b"", b"", 0.0, MAX_SAFE_INTEGER as f64 + 2.0), Err(ERR_INVALID_INPUT));
        assert_eq!(build_command(OP_SET, b"", &vec![b'x'; MAX_VALUE_BYTES + 1], 1.0, 0.0), Err(ERR_BOUNDS));
        assert_eq!(build_command(OP_GET, b"\xff", b"", 0.0, 0.0), Err(ERR_INVALID_INPUT));
    }

    #[test]
    fn validates_payload_shapes_and_sanitized_failure_classes() {
        assert_eq!(validate_response(OP_PING, 200, true, true, false, 1, b"PONG"), RESULT_OK);
        assert_eq!(validate_response(OP_GET, 200, true, true, false, 0, b""), RESULT_OK);
        assert_eq!(validate_response(OP_SET, 200, true, true, false, 1, b"OK"), RESULT_OK);
        assert_eq!(validate_response(OP_BUMP, 200, true, true, false, 2, b"9007199254740991"), RESULT_OK);
        assert_eq!(validate_response(OP_BUMP, 200, true, true, false, 2, b"9007199254740992"), RESULT_INVALID_RESPONSE);
        assert_eq!(validate_response(OP_GET, 401, false, false, false, 3, b""), RESULT_AUTH_REJECTED);
        assert_eq!(validate_response(OP_GET, 302, false, false, false, 3, b""), RESULT_REDIRECT_REJECTED);
        assert_eq!(validate_response(OP_GET, 503, false, false, false, 3, b""), RESULT_HTTP_ERROR);
        assert_eq!(validate_response(OP_GET, 200, true, true, true, 1, b""), RESULT_COMMAND_ERROR);
        assert_eq!(validate_response(OP_GET, 200, true, false, true, 3, b""), RESULT_COMMAND_ERROR);
        assert_eq!(validate_response(OP_PING, 200, true, true, false, 1, b"NOPE"), RESULT_INVALID_RESPONSE);
        assert_eq!(validate_response(OP_GET, 200, false, true, false, 1, b"value"), RESULT_INVALID_RESPONSE);
    }
}
