use sha2::{Digest, Sha256};

/// Frame ordered UTF-8 fields with the original big-endian byte lengths.
pub(super) fn hash_fields(fields: &[String]) -> String {
    let mut hasher = Sha256::new();
    for field in fields {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    format!("sha256:{:x}", hasher.finalize())
}

pub(super) fn exact_scaled_integer(value: f64, scale: u32, label: &str) -> Result<i64, String> {
    if !value.is_finite() {
        return Err(format!("{label} must be finite"));
    }
    let multiplier = 10_u64
        .checked_pow(scale)
        .ok_or_else(|| format!("{label} scale is outside fixed-point range"))?;
    let scaled = value * multiplier as f64;
    if scaled < i64::MIN as f64 || scaled > i64::MAX as f64 {
        return Err(format!("{label} is outside fixed-point range"));
    }
    let rounded = scaled.round();
    let tolerance = f64::EPSILON * scaled.abs().max(1.0) * 4.0;
    if (scaled - rounded).abs() > tolerance {
        return Err(format!("{label} is not exact at scale {scale}"));
    }
    Ok(rounded as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_preserve_lengths_and_field_boundaries() {
        for (fields, expected) in [
            (
                vec![],
                "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            ),
            (
                vec!["7", "11", "41", "3", "9", "approve", "reviewed é"],
                "sha256:725f6a3b6a8a02c80e5442f6bf52aa862140d248fb73e4d027a0d32d1af40a0b",
            ),
            (
                vec!["confirm:7", "12", "8"],
                "sha256:1e7ee9fa61744081a9b0ba2be3108a0a69f5dac01ef158a10b2405a4c207245d",
            ),
        ] {
            let fields: Vec<_> = fields.into_iter().map(String::from).collect();
            assert_eq!(hash_fields(&fields), expected);
        }
        assert_ne!(
            hash_fields(&["ab".into(), "c".into()]),
            hash_fields(&["a".into(), "bc".into()])
        );
    }

    #[test]
    fn scaled_values_keep_rounding_tolerance_and_errors() {
        assert_eq!(exact_scaled_integer(0.1 + 0.2, 2, "tax"), Ok(30));
        assert_eq!(exact_scaled_integer(-12.34, 2, "tax"), Ok(-1234));
        assert_eq!(
            exact_scaled_integer(1.001, 2, "tax").unwrap_err(),
            "tax is not exact at scale 2"
        );
        assert_eq!(
            exact_scaled_integer(f64::NAN, 2, "tax").unwrap_err(),
            "tax must be finite"
        );
        assert_eq!(
            exact_scaled_integer(1.0, 20, "tax").unwrap_err(),
            "tax scale is outside fixed-point range"
        );
        assert_eq!(
            exact_scaled_integer(1e30, 2, "tax").unwrap_err(),
            "tax is outside fixed-point range"
        );
    }
}
