//! Test adapter: values are independently derived from parsed Worker payloads.
use atlas_backup::{check_v2_recovery, RecoveryTable};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mut digest = [0u8; 32];
    for (i, v) in digest.iter_mut().enumerate() { *v = u8::from_str_radix(&a[4][i*2..i*2+2], 16).unwrap(); }
    let tables = [
        RecoveryTable { name: "invoices", row_count: a[5].parse().unwrap(), schema: &a[6], typed: Some((a[7].parse().unwrap(), a[8] == "true")), typed_required: true },
        RecoveryTable { name: "clients", row_count: a[9].parse().unwrap(), schema: &a[10], typed: Some((a[11].parse().unwrap(), a[12] == "true")), typed_required: true },
    ];
    let dependencies: Vec<(&str, &str)> = match a[13].as_str() { "cycle" => vec![("invoices", "clients"), ("clients", "invoices")], "missing" => vec![("invoices", "missing")], _ => vec![("invoices", "clients")] };
    match check_v2_recovery(&a[1], a[2].parse().unwrap(), a[14].as_bytes(), &a[3], &tables, a[15].parse().unwrap(), a[16].parse().unwrap(), &dependencies, |bytes| { assert_eq!(bytes, a[14].as_bytes()); digest }) {
        Ok(order) => println!("{}", order.join(",")), Err(_) => println!("error"),
    }
}
