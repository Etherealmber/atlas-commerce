//! Experimental pure restore planning; no writes or manifest authentication.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, PartialEq, Eq)]
pub enum OrderError {
    EmptyName,
    DuplicateTable(String),
    UnknownTable(String),
    Cycle,
}

/// Sort a complete list of tables using `(child, parent)` foreign-key edges.
/// Names and edges must come from the actual restore schema, not untrusted
/// snapshot claims. Unknown tables and cycles fail closed; no constraints are
/// disabled. Self-referential FKs are cycles and require a separate strategy.
/// An order alone does not validate row references or ensure atomicity.
pub fn order_tables<'a>(tables: &[&'a str], dependencies: &[(&str, &str)]) -> Result<Vec<&'a str>, OrderError> {
    let mut pending = BTreeMap::<&str, usize>::new();
    let mut children = BTreeMap::<&str, BTreeSet<&str>>::new();
    for &table in tables {
        if table.is_empty() { return Err(OrderError::EmptyName); }
        if pending.insert(table, 0).is_some() { return Err(OrderError::DuplicateTable(table.to_owned())); }
        children.insert(table, BTreeSet::new());
    }
    for &(child, parent) in dependencies {
        let child = *pending.get_key_value(child).ok_or_else(|| OrderError::UnknownTable(child.to_owned()))?.0;
        if !pending.contains_key(parent) { return Err(OrderError::UnknownTable(parent.to_owned())); }
        if children.get_mut(parent).expect("known parent").insert(child) {
            *pending.get_mut(child).expect("known child") += 1;
        }
    }
    let mut ready: BTreeSet<&str> = pending.iter().filter_map(|(&name, &n)| (n == 0).then_some(name)).collect();
    let mut ordered = Vec::with_capacity(tables.len());
    while let Some(name) = ready.pop_first() {
        ordered.push(name);
        for child in &children[name] {
            let remaining = pending.get_mut(child).expect("known child");
            *remaining -= 1;
            if *remaining == 0 { ready.insert(child); }
        }
    }
    if ordered.len() != tables.len() { return Err(OrderError::Cycle); }
    Ok(ordered)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parents_first_and_stable_with_duplicate_edges() {
        assert_eq!(order_tables(&["lines", "orders", "customers", "audit"], &[("lines", "orders"), ("orders", "customers"), ("lines", "orders")]), Ok(vec!["audit", "customers", "orders", "lines"]));
    }
    #[test]
    fn rejects_incomplete_or_cyclic_graphs() {
        assert_eq!(order_tables(&["a"], &[("a", "b")]), Err(OrderError::UnknownTable("b".into())));
        assert_eq!(order_tables(&["a", "a"], &[]), Err(OrderError::DuplicateTable("a".into())));
        assert_eq!(order_tables(&["a", "b"], &[("a", "b"), ("b", "a")]), Err(OrderError::Cycle));
        assert_eq!(order_tables(&["a"], &[("a", "a")]), Err(OrderError::Cycle));
        assert_eq!(order_tables(&[""], &[]), Err(OrderError::EmptyName));
    }
}

/// Experimental manifest v1. `canonical_rows` must be produced by a trusted,
/// versioned canonicalizer; this crate neither parses JSON nor claims that raw
/// bytes are canonical. This is not the format used by existing Worker backups.
#[derive(Debug)]
pub struct TableEntry<'a> {
    pub name: &'a str,
    pub canonical_rows: &'a [u8],
    pub sha256_hex: &'a str,
}

#[derive(Debug)]
pub struct Manifest<'a> {
    pub format: &'a str,
    pub version: u32,
    pub tables: &'a [TableEntry<'a>],
}

#[derive(Debug, PartialEq, Eq)]
pub enum PlanError {
    UnsupportedManifest,
    EmptySnapshot,
    LimitsExceeded,
    InvalidTable(String),
    EmptyPayload(String),
    InvalidChecksum(String),
    ChecksumMismatch(String),
    Order(OrderError),
}

fn valid_ident(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z' | b'A'..=b'Z' | b'_'))
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn blocked_table(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("sqlite_") || name.starts_with("_cf_") || name.starts_with("restore_")
        || matches!(name.as_str(), "app_users" | "app_config" | "trusted_devices" | "webauthn_credentials" | "api_keys" | "webhooks" | "push_tokens" | "idempotency_keys" | "login_attempts" | "ip_reputation")
}

/// Validate an experimental manifest and return a parent-first plan.
///
/// `sha256` MUST be a trusted SHA-256 implementation (for example WebCrypto in
/// the host); a caller-supplied claimed digest is not sufficient. Checksums
/// detect corruption only: authenticate the manifest separately. `allowed` and
/// FK edges must come from authoritative live schema/policy, not the snapshot.
/// This function performs no writes and cannot replace transaction, schema,
/// row-level FK, receipt-group, or safety-evidence checks in the Worker.
pub fn validate_restore_plan<'a>(
    manifest: &'a Manifest<'a>,
    allowed: &[&str],
    dependencies: &[(&str, &str)],
    sha256: impl Fn(&[u8]) -> [u8; 32],
) -> Result<Vec<&'a str>, PlanError> {
    if manifest.format != "atlas-snapshot" || manifest.version != 1 {
        return Err(PlanError::UnsupportedManifest);
    }
    if manifest.tables.is_empty() { return Err(PlanError::EmptySnapshot); }
    if manifest.tables.len() > 256 { return Err(PlanError::LimitsExceeded); }
    let mut payload_bytes = 0usize;
    let mut names = Vec::with_capacity(manifest.tables.len());
    for table in manifest.tables {
        let name = table.name;
        if name.len() > 128 || !valid_ident(name) || blocked_table(name) || !allowed.contains(&name) {
            return Err(PlanError::InvalidTable(name.to_owned()));
        }
        if table.canonical_rows.is_empty() { return Err(PlanError::EmptyPayload(name.to_owned())); }
        payload_bytes = payload_bytes.checked_add(table.canonical_rows.len()).ok_or(PlanError::LimitsExceeded)?;
        if payload_bytes > 8 * 1024 * 1024 { return Err(PlanError::LimitsExceeded); }
        let digest = table.sha256_hex.as_bytes();
        if digest.len() != 64 || !digest.iter().all(|&b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
            return Err(PlanError::InvalidChecksum(name.to_owned()));
        }
        let actual = sha256(table.canonical_rows);
        const HEX: &[u8; 16] = b"0123456789abcdef";
        if actual.iter().enumerate().any(|(i, &b)| digest[i * 2] != HEX[(b >> 4) as usize] || digest[i * 2 + 1] != HEX[(b & 15) as usize]) {
            return Err(PlanError::ChecksumMismatch(name.to_owned()));
        }
        names.push(name);
    }
    order_tables(&names, dependencies).map_err(PlanError::Order)
}

#[cfg(test)]
mod plan_tests {
    use super::*;
    const EMPTY_ARRAY_HASH: &str = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
    // Test seam: a real implementation must be supplied by the host.
    fn fixture_hash(bytes: &[u8]) -> [u8; 32] {
        assert_eq!(bytes, b"[]");
        let mut out = [0u8; 32];
        for (i, pair) in EMPTY_ARRAY_HASH.as_bytes().chunks_exact(2).enumerate() {
            out[i] = u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap();
        }
        out
    }
    #[test]
    fn valid_parent_first_plan_and_empty_table() {
        let entries = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }, TableEntry { name: "parent", canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }];
        let m = Manifest { format: "atlas-snapshot", version: 1, tables: &entries };
        assert_eq!(validate_restore_plan(&m, &["parent", "child"], &[("child", "parent")], fixture_hash), Ok(vec!["parent", "child"]));
        assert_eq!(validate_restore_plan(&m, &["parent", "child"], &[("child", "missing")], fixture_hash), Err(PlanError::Order(OrderError::UnknownTable("missing".into()))));
        assert_eq!(validate_restore_plan(&m, &["parent", "child"], &[("child", "parent"), ("parent", "child")], fixture_hash), Err(PlanError::Order(OrderError::Cycle)));
    }
    #[test]
    fn malformed_and_unsafe_manifests_fail_closed() {
        let empty = Manifest { format: "atlas-snapshot", version: 1, tables: &[] };
        assert_eq!(validate_restore_plan(&empty, &[], &[], fixture_hash), Err(PlanError::EmptySnapshot));
        let wrong = Manifest { format: "atlas-snapshot", version: 2, tables: &[] };
        assert_eq!(validate_restore_plan(&wrong, &[], &[], fixture_hash), Err(PlanError::UnsupportedManifest));
        for name in ["_cf_meta", "sqlite_master", "restore_atomic_commits", "app_users", "x;drop", "unknown"] {
            let entries = [TableEntry { name, canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }];
            let m = Manifest { format: "atlas-snapshot", version: 1, tables: &entries };
            assert_eq!(validate_restore_plan(&m, &[name], &[], fixture_hash), if name == "unknown" { Ok(vec!["unknown"]) } else { Err(PlanError::InvalidTable(name.into())) });
            if name == "unknown" { assert_eq!(validate_restore_plan(&m, &[], &[], fixture_hash), Err(PlanError::InvalidTable(name.into()))); }
        }
        let entries = [TableEntry { name: "child", canonical_rows: b"", sha256_hex: EMPTY_ARRAY_HASH }];
        assert_eq!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &entries }, &["child"], &[], fixture_hash), Err(PlanError::EmptyPayload("child".into())));
        for hash in ["", "zz", "4F53CDA18C2BAA0C0354BB5F9A3ECBE5ED12AB4D8E11BA873C2F11161202B945"] {
            let entries = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: hash }];
            assert_eq!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &entries }, &["child"], &[], fixture_hash), Err(PlanError::InvalidChecksum("child".into())));
        }
        let duplicate = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }, TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }];
        assert_eq!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &duplicate }, &["child"], &[], fixture_hash), Err(PlanError::Order(OrderError::DuplicateTable("child".into()))));
        let too_many: Vec<_> = (0..257).map(|_| TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: EMPTY_ARRAY_HASH }).collect();
        assert_eq!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &too_many }, &["child"], &[], fixture_hash), Err(PlanError::LimitsExceeded));
        let entries = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: "0000000000000000000000000000000000000000000000000000000000000000" }];
        assert_eq!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &entries }, &["child"], &[], fixture_hash), Err(PlanError::ChecksumMismatch("child".into())));
    }
}

/// Host-decoded metadata for a version-2 Worker recovery payload. The host
/// must derive these fields from the exact authenticated JSON bytes supplied
/// below, reject malformed/duplicate JSON keys, and use the Worker's original
/// JSON serialization. This adapter is not a JSON parser or a restore fence.
#[derive(Debug)]
pub struct RecoveryTable<'a> {
    pub name: &'a str,
    pub row_count: usize,
    pub schema: &'a str,
    /// None for tables the host's authoritative policy excludes from typed evidence.
    pub typed: Option<(usize, bool)>, // (row count, columns and rows are arrays)
    pub typed_required: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryError {
    Format,
    Empty,
    Shape,
    Checksum,
    Order(OrderError),
}

/// Check the limited recovery-evidence subset modeled above and obtain a
/// parent-first order for selected tables. SHA-256 is provided by a trusted
/// host, never by the snapshot. The actual Worker accepts additional historical
/// forms and has further transaction-time checks; this stricter v2 helper is
/// experimental and must not be used as a replacement for them.
pub fn check_v2_recovery<'a>(
    app: &str,
    version: u32,
    serialized_payload: &[u8],
    expected_sha256: &str,
    tables: &'a [RecoveryTable<'a>],
    schema_entry_count: usize,
    typed_entry_count: usize,
    dependencies: &[(&str, &str)],
    sha256: impl Fn(&[u8]) -> [u8; 32],
) -> Result<Vec<&'a str>, RecoveryError> {
    if app != "atlas-commerce" || version != 2 { return Err(RecoveryError::Format); }
    if tables.is_empty() { return Err(RecoveryError::Empty); }
    if schema_entry_count != tables.len() || typed_entry_count != tables.iter().filter(|table| table.typed_required).count() { return Err(RecoveryError::Shape); }
    if expected_sha256.len() != 64 || !expected_sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err(RecoveryError::Checksum); }
    let digest = sha256(serialized_payload);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let expected = expected_sha256.as_bytes();
    if digest.iter().enumerate().any(|(i, &v)| expected[2*i] != HEX[(v >> 4) as usize] || expected[2*i + 1] != HEX[(v & 15) as usize]) { return Err(RecoveryError::Checksum); }
    let mut names = Vec::with_capacity(tables.len());
    for table in tables {
        if !valid_ident(table.name) || table.schema.is_empty() { return Err(RecoveryError::Shape); }
        match (table.typed_required, table.typed) {
            (true, Some((n, true))) if n == table.row_count => (),
            (false, None) => (),
            _ => return Err(RecoveryError::Shape),
        }
        names.push(table.name);
    }
    order_tables(&names, dependencies).map_err(RecoveryError::Order)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    const ZERO_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
    #[test]
    fn worker_v2_subset_shape_and_hash() {
        let tables = [
            RecoveryTable { name: "invoices", row_count: 1, schema: "CREATE TABLE invoices(id)", typed: Some((1, true)), typed_required: true },
            RecoveryTable { name: "clients", row_count: 0, schema: "CREATE TABLE clients(id)", typed: Some((0, true)), typed_required: true },
        ];
        let hash = |_: &[u8]| [0; 32];
        let call = |version, expected, schema_count, typed_count| check_v2_recovery("atlas-commerce", version, b"{}", expected, &tables, schema_count, typed_count, &[("invoices", "clients")], hash);
        assert_eq!(call(2, ZERO_HASH, 2, 2), Ok(vec!["clients", "invoices"]));
        assert_eq!(call(1, ZERO_HASH, 2, 2), Err(RecoveryError::Format));
        assert_eq!(call(2, ZERO_HASH, 3, 2), Err(RecoveryError::Shape));
        assert_eq!(call(2, ZERO_HASH, 2, 3), Err(RecoveryError::Shape));
        assert_eq!(call(2, "bad", 2, 2), Err(RecoveryError::Checksum));
        assert_eq!(call(2, &"a".repeat(64), 2, 2), Err(RecoveryError::Checksum));
        assert_eq!(check_v2_recovery("atlas-commerce", 2, b"{}", ZERO_HASH, &tables, 2, 2, &[("invoices", "missing")], hash), Err(RecoveryError::Order(OrderError::UnknownTable("missing".into()))));
    }
}

/// Encoded SQLite value from `typedRestoreSnapshot.ts`. Pure shape checking;
/// it does not validate schema provenance, row equality, or database state.
pub struct TypedCell<'a> { pub kind: &'a str, pub value: Option<&'a str> }

fn decimal_real(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = usize::from(bytes.first() == Some(&b'-'));
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
    let before = i - start;
    let mut after = 0;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        let start_after = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
        after = i - start_after;
    }
    if before == 0 && after == 0 { return false; }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(bytes.get(i), Some(b'+' | b'-')) { i += 1; }
        let start_exp = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
        if i == start_exp { return false; }
    }
    i == bytes.len()
}

/// Mirrors the Worker's typed cell format for an already-decoded row.
pub fn valid_typed_row(cells: &[TypedCell<'_>], column_count: usize) -> bool {
    cells.len() == column_count && cells.iter().all(|cell| match (cell.kind, cell.value) {
        ("null", None) => true,
        ("integer", Some(v)) => {
            let digits = v.strip_prefix('-').unwrap_or(v);
            !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
        },
        ("real", Some(v)) => decimal_real(v),
        ("text" | "blob", Some(v)) => v.len() % 2 == 0 && v.bytes().all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b)),
        _ => false,
    })
}

#[cfg(test)]
mod typed_row_tests {
    use super::*;
    #[test]
    fn checks_sqlite_value_encodings() {
        for real in ["1", "-1.25", ".5", "1.", "1e-3", "-2E+4"] { assert!(valid_typed_row(&[TypedCell { kind: "real", value: Some(real) }], 1), "{real}"); }
        for real in ["", ".", "+1", "NaN", "1e", "1.2.3", " 1"] { assert!(!valid_typed_row(&[TypedCell { kind: "real", value: Some(real) }], 1), "{real}"); }
        let row = [TypedCell { kind: "integer", value: Some("9007199254740993") }, TypedCell { kind: "text", value: Some("610062") }, TypedCell { kind: "blob", value: Some("00FF") }, TypedCell { kind: "null", value: None }];
        assert!(valid_typed_row(&row, 4));
        assert!(!valid_typed_row(&row, 3));
        assert!(!valid_typed_row(&[TypedCell { kind: "blob", value: Some("aa") }], 1));
        assert!(!valid_typed_row(&[TypedCell { kind: "null", value: Some("") }], 1));
        assert!(!valid_typed_row(&[TypedCell { kind: "integer", value: Some("-") }], 1));
    }
}

/// Fixed public manifest vectors for diagnostics only; never authenticates or restores data.
#[no_mangle]
pub extern "C" fn backup_shadow_probe_v1() -> u32 {
    const HASH: &str = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
    const DIGEST: [u8; 32] = [0x4f,0x53,0xcd,0xa1,0x8c,0x2b,0xaa,0x0c,0x03,0x54,0xbb,0x5f,0x9a,0x3e,0xcb,0xe5,0xed,0x12,0xab,0x4d,0x8e,0x11,0xba,0x87,0x3c,0x2f,0x11,0x16,0x12,0x02,0xb9,0x45];
    let entries = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: HASH }, TableEntry { name: "parent", canonical_rows: b"[]", sha256_hex: HASH }];
    let m = Manifest { format: "atlas-snapshot", version: 1, tables: &entries };
    let hash = |bytes: &[u8]| if bytes == b"[]" { DIGEST } else { [0; 32] };
    let allowed = ["child", "parent"];
    let mut result = 0;
    if validate_restore_plan(&m, &allowed, &[("child", "parent")], hash) == Ok(vec!["parent", "child"]) { result |= 1; }
    if validate_restore_plan(&m, &allowed, &[("child", "parent"), ("parent", "child")], hash) == Err(PlanError::Order(OrderError::Cycle)) { result |= 2; }
    let bad = [TableEntry { name: "child", canonical_rows: b"[]", sha256_hex: "0000000000000000000000000000000000000000000000000000000000000000" }];
    if matches!(validate_restore_plan(&Manifest { format: "atlas-snapshot", version: 1, tables: &bad }, &allowed, &[], hash), Err(PlanError::ChecksumMismatch(_))) { result |= 4; }
    result
}

#[cfg(test)]
mod phase3_shadow_tests {
    #[test] fn synthetic_manifest_checksum_and_fk_probe() { assert_eq!(super::backup_shadow_probe_v1(), 7); }
}
