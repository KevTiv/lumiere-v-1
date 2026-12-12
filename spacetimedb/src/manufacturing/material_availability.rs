//! Quantity checks shared by component planning and inventory release.

/// Only this order may count its own previously reserved units as available.
/// Check both physical stock and the cached balance. Never trust a stale high ATP.
pub(super) fn available(on_hand: f64, reserved: f64, cached: f64, own: f64) -> Result<f64, String> {
    if [on_hand, reserved, cached, own]
        .iter()
        .any(|q| !q.is_finite() || *q < 0.0)
        || reserved > on_hand
        || own > reserved
    {
        return Err("Invalid component stock or reservation balance".into());
    }
    Ok((on_hand - reserved).min(cached) + own)
}

pub(super) fn require_stock(product_id: u64, required: f64, available: f64) -> Result<(), String> {
    if !required.is_finite() || required <= 0.0 || !available.is_finite() {
        return Err("Invalid material quantity".into());
    }
    if required > available {
        return Err(format!(
            "Material {product_id}: required {required}, available {available}, shortage {}",
            required - available
        ));
    }
    Ok(())
}

/// Subtract only a releasable reservation. Avoid stranding the last order
/// when floating-point subtraction rounds a fractional aggregate down.
pub(crate) fn remaining_reserved(current: f64, release: f64, floor: f64) -> Result<f64, String> {
    let remaining = (current - release).max(0.0);
    if !current.is_finite()
        || !floor.is_finite()
        || !release.is_finite()
        || floor - remaining > f64::EPSILON * current * 4.0
    {
        return Err("Cannot release stock reserved by a manufacturing order".into());
    }
    Ok(remaining.max(floor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_owner_can_reuse_reserved_stock() {
        let first = available(100.0, 0.0, 100.0, 0.0).unwrap();
        require_stock(1, 60.0, first).unwrap();
        require_stock(1, 60.0, available(100.0, 60.0, 40.0, 60.0).unwrap()).unwrap();
        let other = available(100.0, 60.0, 40.0, 0.0).unwrap();
        assert!(require_stock(1, 60.0, other)
            .unwrap_err()
            .contains("shortage 20"));
        assert!(remaining_reserved(60.0, 1.0, 60.0).is_err());
        let released = remaining_reserved(60.0, 60.0, 0.0).unwrap();
        require_stock(1, 60.0, available(100.0, released, 100.0, 0.0).unwrap()).unwrap();
        assert!(require_stock(1, 60.0, available(40.0, 0.0, 40.0, 0.0).unwrap()).is_err());
    }

    #[test]
    fn stale_balances_and_invalid_quantities_cannot_inflate_availability() {
        assert_eq!(available(100.0, 60.0, 100.0, 0.0).unwrap(), 40.0);
        assert!(available(100.0, 0.0, 100.0, 60.0).is_err());
        assert!(available(100.0, f64::NAN, 100.0, 0.0).is_err());
        assert!(require_stock(1, f64::INFINITY, 100.0).is_err());
        assert_eq!(remaining_reserved(0.3, 0.2, 0.1).unwrap(), 0.1);
        assert_eq!(remaining_reserved(70.0, 10.0, 60.0).unwrap(), 60.0);
    }
}
