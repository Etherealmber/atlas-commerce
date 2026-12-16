//! Pure calculations for offline stock movements.
//!
//! This crate does not read or write stock. A caller must obtain the current
//! quantity and revision atomically and perform its existing transactional CAS
//! when persisting the result. A successful calculation is not a reservation.

/// The quantity for a receive or issue is a positive magnitude, not a delta.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Movement {
    Receive { quantity: f64 },
    Issue { quantity: f64 },
    Count { quantity: f64, observed_revision: u64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MovementType {
    In,
    Out,
    CycleCount,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Calculation {
    pub delta: f64,
    pub new_location_quantity: f64,
    pub movement_type: MovementType,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalculationError {
    InvalidQuantity,
    InsufficientStock,
    CountConflict,
}

/// Calculate the location change using the offline stock route's rules.
///
/// Input parsing, revision validity, user permissions, error messages, product
/// totals, and database concurrency remain the host's responsibility. Inputs
/// must come from a valid current stock snapshot. The 1e-9 tolerance mirrors
/// the existing issue check and is deliberately not used for count conflicts.
pub fn calculate_movement(
    previous_quantity: f64,
    current_revision: u64,
    allow_negative: bool,
    movement: Movement,
) -> Result<Calculation, CalculationError> {
    match movement {
        Movement::Receive { quantity } => {
            if !quantity.is_finite() || quantity <= 0.0 {
                return Err(CalculationError::InvalidQuantity);
            }
            Ok(Calculation { delta: quantity, new_location_quantity: previous_quantity + quantity, movement_type: MovementType::In })
        }
        Movement::Issue { quantity } => {
            if !quantity.is_finite() || quantity <= 0.0 {
                return Err(CalculationError::InvalidQuantity);
            }
            if !allow_negative && previous_quantity - quantity < -1e-9 {
                return Err(CalculationError::InsufficientStock);
            }
            let delta = -quantity;
            let new_quantity = previous_quantity + delta;
            Ok(Calculation { delta, new_location_quantity: if allow_negative { new_quantity } else { new_quantity.max(0.0) }, movement_type: MovementType::Out })
        }
        Movement::Count { quantity, observed_revision } => {
            if !quantity.is_finite() || quantity < 0.0 {
                return Err(CalculationError::InvalidQuantity);
            }
            if observed_revision != current_revision {
                return Err(CalculationError::CountConflict);
            }
            Ok(Calculation { delta: quantity - previous_quantity, new_location_quantity: quantity, movement_type: MovementType::CycleCount })
        }
    }
}

// Test/embedding ABI v1. The host must validate and parse its own inputs and
// enforce CAS. Revisions here are u32; do not use this narrow ABI for live
// requests without a versioned contract covering JS safe-integer revisions.
fn abi_calculate(previous: f64, revision: u32, negative: u32, kind: u32, quantity: f64, observed: u32) -> Result<Calculation, CalculationError> {
    let movement = match kind {
        0 => Movement::Receive { quantity },
        1 => Movement::Issue { quantity },
        2 => Movement::Count { quantity, observed_revision: observed as u64 },
        _ => return Err(CalculationError::InvalidQuantity),
    };
    calculate_movement(previous, revision as u64, negative != 0, movement)
}

#[no_mangle]
pub extern "C" fn inventory_abi_version() -> u32 { 1 }

#[no_mangle]
pub extern "C" fn inventory_status(previous: f64, revision: u32, negative: u32, kind: u32, quantity: f64, observed: u32) -> u32 {
    match abi_calculate(previous, revision, negative, kind, quantity, observed) {
        Ok(_) => 0,
        Err(CalculationError::InvalidQuantity) => 1,
        Err(CalculationError::InsufficientStock) => 2,
        Err(CalculationError::CountConflict) => 3,
    }
}

#[no_mangle]
pub extern "C" fn inventory_delta(previous: f64, revision: u32, negative: u32, kind: u32, quantity: f64, observed: u32) -> f64 {
    abi_calculate(previous, revision, negative, kind, quantity, observed).map_or(f64::NAN, |r| r.delta)
}

#[no_mangle]
pub extern "C" fn inventory_quantity(previous: f64, revision: u32, negative: u32, kind: u32, quantity: f64, observed: u32) -> f64 {
    abi_calculate(previous, revision, negative, kind, quantity, observed).map_or(f64::NAN, |r| r.new_location_quantity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receive_and_issue() {
        assert_eq!(calculate_movement(10.0, 3, false, Movement::Receive { quantity: 2.5 }), Ok(Calculation { delta: 2.5, new_location_quantity: 12.5, movement_type: MovementType::In }));
        assert_eq!(calculate_movement(10.0, 3, false, Movement::Issue { quantity: 2.5 }), Ok(Calculation { delta: -2.5, new_location_quantity: 7.5, movement_type: MovementType::Out }));
        assert_eq!(calculate_movement(1.0, 3, false, Movement::Issue { quantity: 2.0 }), Err(CalculationError::InsufficientStock));
        assert_eq!(calculate_movement(1.0, 3, true, Movement::Issue { quantity: 2.0 }).unwrap().new_location_quantity, -1.0);
    }

    #[test]
    fn issue_tolerance_clamps_small_negative_result() {
        assert_eq!(calculate_movement(1.0, 0, false, Movement::Issue { quantity: 1.0 + 5e-10 }).unwrap().new_location_quantity, 0.0);
        assert_eq!(calculate_movement(1.0, 0, false, Movement::Issue { quantity: 1.0 + 2e-9 }), Err(CalculationError::InsufficientStock));
    }

    #[test]
    fn count_requires_matching_revision_and_allows_zero() {
        assert_eq!(calculate_movement(4.0, 9, false, Movement::Count { quantity: 0.0, observed_revision: 9 }), Ok(Calculation { delta: -4.0, new_location_quantity: 0.0, movement_type: MovementType::CycleCount }));
        assert_eq!(calculate_movement(4.0, 9, false, Movement::Count { quantity: 5.0, observed_revision: 8 }), Err(CalculationError::CountConflict));
    }

    #[test]
    fn invalid_quantities_are_rejected_before_revision_conflict() {
        for quantity in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.0] {
            assert_eq!(calculate_movement(1.0, 1, false, Movement::Receive { quantity }), Err(CalculationError::InvalidQuantity));
            assert_eq!(calculate_movement(1.0, 1, false, Movement::Issue { quantity }), Err(CalculationError::InvalidQuantity));
            assert_eq!(calculate_movement(1.0, 1, false, Movement::Count { quantity, observed_revision: 0 }), Err(CalculationError::InvalidQuantity));
        }
        for quantity in [0.0, -0.0] {
            assert_eq!(calculate_movement(1.0, 1, false, Movement::Receive { quantity }), Err(CalculationError::InvalidQuantity));
            assert_eq!(calculate_movement(1.0, 1, false, Movement::Issue { quantity }), Err(CalculationError::InvalidQuantity));
        }
    }
}
