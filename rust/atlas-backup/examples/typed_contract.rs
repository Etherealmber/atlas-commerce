//! Native test adapter for a single typed SQLite cell.
use atlas_backup::{valid_typed_row, TypedCell};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let value = if a[2] == "none" { None } else { Some(a[3].as_str()) };
    println!("{}", valid_typed_row(&[TypedCell { kind: &a[1], value }], 1));
}
