//! Canonical string formats used at API boundaries.

pub(crate) fn decimal_id(value: &str) -> Option<u64> {
    if value.is_empty()
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return None;
    }
    value.parse().ok()
}

pub(crate) fn positive_decimal_id(value: &str) -> Option<u64> {
    decimal_id(value).filter(|id| *id > 0)
}

pub(crate) fn lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A bare digest. Callers must explicitly handle any required algorithm prefix.
pub(crate) fn sha256_hex(value: &str) -> bool {
    lower_hex(value, 64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decimal_ids_distinguish_zero_and_preserve_full_precision() {
        assert_eq!(decimal_id("0"), Some(0));
        assert_eq!(positive_decimal_id("0"), None);
        assert_eq!(positive_decimal_id(&u64::MAX.to_string()), Some(u64::MAX));
        for invalid in [
            "",
            "01",
            "00",
            "+7",
            "-1",
            " 7",
            "1.0",
            "7 ",
            "18446744073709551616",
        ] {
            assert_eq!(decimal_id(invalid), None);
        }
    }

    #[test]
    fn lower_hex_requires_exact_width_without_a_prefix() {
        let digest = "f012".repeat(16);
        assert!(sha256_hex(&digest));
        assert!(lower_hex(&digest[..32], 32));
        assert!(!sha256_hex(&digest[..63]));
        assert!(!sha256_hex(&format!("{digest}1")));
        assert!(!sha256_hex(&digest.to_uppercase()));
        assert!(!sha256_hex(&"z".repeat(64)));
        assert!(!sha256_hex(&format!("sha256:{digest}")));
        assert!(!lower_hex(&"é".repeat(16), 32));
    }
}
