//! Native-only contract driver for Vitest; host supplies actual SHA-256 bytes.
use atlas_backup::{validate_restore_plan, Manifest, TableEntry};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mut digest = [0u8; 32];
    for (i, out) in digest.iter_mut().enumerate() { *out = u8::from_str_radix(&a[4][2*i..2*i+2], 16).unwrap(); }
    let mut parent_digest = [0u8; 32];
    for (i, out) in parent_digest.iter_mut().enumerate() { *out = u8::from_str_radix(&a[9][2*i..2*i+2], 16).unwrap(); }
    let entries = [TableEntry { name: &a[2], canonical_rows: a[1].as_bytes(), sha256_hex: &a[3] }, TableEntry { name: "parent", canonical_rows: a[7].as_bytes(), sha256_hex: &a[8] }];
    let manifest = Manifest { format: "atlas-snapshot", version: a[5].parse().unwrap(), tables: &entries };
    let dep: Vec<(&str, &str)> = match a[6].as_str() {
        "cycle" => vec![(&a[2], "parent"), ("parent", &a[2])],
        "missing" => vec![(&a[2], "missing")],
        _ => vec![(&a[2], "parent")],
    };
    match validate_restore_plan(&manifest, &["child", "parent"], &dep, |payload| {
        if payload == a[1].as_bytes() { digest }
        else if payload == a[7].as_bytes() { parent_digest }
        else { panic!("unexpected payload") }
    }) {
        Ok(order) => println!("{}", order.join(",")),
        Err(_) => println!("error"),
    }
}
