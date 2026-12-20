//! Rwanda MSISDN and MoMoPay merchant code validation & masking.

use crate::mobile_money::crypto::sha256_hex;

/// Normalized payer/merchant MSISDN with privacy-safe display and hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NormalizedMsisdn {
    /// Digits-only E.164 without leading `+` (e.g. `"250788123456"`).
    pub digits: String,
    /// Masked representation safe for public SpacetimeDB tables (e.g. `"+250****3456"`).
    pub masked: String,
    /// Lowercase 64-hex SHA-256 digest of `digits`.
    pub sha256: String,
}

/// Normalize a Rwanda MTN MoMo MSISDN.
///
/// - In `sandbox` mode, MTN's official simulator uses non-Rwanda magic numbers
///   such as `46733123450`, so any 10..=15 digit string is accepted.
/// - In `live` mode for `RW`, accepts `+25078...`, `25078...`, `078...`,
///   `+25079...`, `25079...`, `079...` (MTN Rwanda prefixes) or generic
///   Rwanda `2507[2389]...` when `allow_any_rw_mobile` is true.
pub fn normalize_rwanda_msisdn(raw: &str, sandbox: bool) -> Result<NormalizedMsisdn, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("phone number is required".to_string());
    }
    let digits_only: String = trimmed.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits_only.is_empty() {
        return Err("phone number must contain digits".to_string());
    }

    let digits = if sandbox {
        if !(10..=15).contains(&digits_only.len()) {
            return Err("sandbox phone number must be 10 to 15 digits".to_string());
        }
        digits_only
    } else if digits_only.starts_with("250") && digits_only.len() == 12 {
        digits_only
    } else if digits_only.starts_with('0') && digits_only.len() == 10 {
        format!("250{}", &digits_only[1..])
    } else if digits_only.len() == 9 && digits_only.starts_with('7') {
        format!("250{digits_only}")
    } else {
        return Err(
            "enter a valid Rwanda mobile number (e.g. +250 788 123 456 or 0788123456)".to_string(),
        );
    };

    if !sandbox && !(digits.starts_with("25078") || digits.starts_with("25079")) {
        return Err(
            "MTN MoMo Rwanda live numbers must start with 078 or 079 (+250 78 / +250 79)"
                .to_string(),
        );
    }

    let masked = if digits.len() >= 8 {
        format!("+{}****{}", &digits[..3], &digits[digits.len() - 4..])
    } else {
        "****".to_string()
    };
    let sha256 = sha256_hex(digits.as_bytes());
    Ok(NormalizedMsisdn {
        digits,
        masked,
        sha256,
    })
}

/// Validate a MoMoPay merchant code (numeric 5..=10 digits).
pub fn normalize_merchant_code(raw: &str) -> Result<String, String> {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if !(5..=10).contains(&digits.len()) {
        return Err("MoMoPay merchant code must be 5 to 10 digits".to_string());
    }
    Ok(digits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_rwanda_mtn_numbers() {
        let a = normalize_rwanda_msisdn("+250 788 123 456", false).unwrap();
        let b = normalize_rwanda_msisdn("0788-123-456", false).unwrap();
        let c = normalize_rwanda_msisdn("788123456", false).unwrap();
        assert_eq!(a.digits, "250788123456");
        assert_eq!(a.digits, b.digits);
        assert_eq!(a.digits, c.digits);
        assert_eq!(a.masked, "+250****3456");
        assert_eq!(a.sha256.len(), 64);

        assert!(normalize_rwanda_msisdn("0791000222", false).is_ok());
        assert!(normalize_rwanda_msisdn("0731000222", false).is_err());
        assert!(normalize_rwanda_msisdn("12345", false).is_err());
    }

    #[test]
    fn accepts_mtn_sandbox_magic_numbers() {
        let s = normalize_rwanda_msisdn("46733123450", true).unwrap();
        assert_eq!(s.digits, "46733123450");
        assert!(normalize_rwanda_msisdn("123", true).is_err());
    }

    #[test]
    fn validates_merchant_codes() {
        assert_eq!(normalize_merchant_code("123456").unwrap(), "123456");
        assert!(normalize_merchant_code("12").is_err());
    }
}
