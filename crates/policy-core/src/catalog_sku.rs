//! Shared, side-effect-free product identity and catalog SKU policy.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Historical and fixture labels remain searchable as evidence only.
pub fn reserved(text: &str) -> bool {
    let first = text
        .trim()
        .split(['-', '_', ':', ' '])
        .next()
        .unwrap_or_default();
    ["HIST", "FIXTURE"]
        .iter()
        .any(|prefix| first.eq_ignore_ascii_case(prefix))
}

pub fn usable(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty()
        && value.len() <= 160
        && !value.eq_ignore_ascii_case("unknown")
        && !value.chars().any(char::is_control)
        && !reserved(value)
}

/// Normalized for comparison only. Keep the original value for evidence and storage.
pub fn unit_key(unit: &str) -> String {
    let unit = unit.trim().to_uppercase();
    match unit.as_str() {
        "KILO" | "KILOS" | "KILOGRAM" | "KILOGRAMS" | "KILOGRAMME" | "KILOGRAMMES" => "KG".into(),
        "LITRE" | "LITRES" | "LITER" | "LITERS" => "L".into(),
        "GRAM" | "GRAMS" | "GRAMME" | "GRAMMES" => "G".into(),
        _ => unit,
    }
}

/// Preserve non-ASCII names. Never infer a species, cut, translated label or unit.
pub fn candidate(product: &str, variant: Option<&str>, unit: &str) -> Option<String> {
    fn token(text: &str) -> Option<String> {
        if !usable(text) {
            return None;
        }
        let slug = text
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_uppercase)
            .collect::<Vec<_>>()
            .join("-");
        (!slug.is_empty()).then_some(slug)
    }
    let mut name = token(product)?;
    if let Some(variant) = variant {
        let variant = token(variant)?;
        if variant.starts_with(&format!("{name}-")) {
            name = variant;
        } else if variant != name {
            name.push('-');
            name.push_str(&variant);
        }
    }
    let unit = token(&unit_key(unit))?;
    if !name.ends_with(&format!("-{unit}")) {
        name.push('-');
        name.push_str(&unit);
    }
    usable(&name).then_some(name)
}

/// A revision of the identity-bearing fields. An unrelated price edit has no effect.
/// Assignment separately requires all existing code columns on the target to be empty.
#[derive(Clone, Debug, Serialize)]
pub struct Identity<'a> {
    pub organization: u64,
    pub company: u64,
    pub product: u64,
    pub name: &'a str,
    pub barcode: Option<&'a str>,
    pub category: u64,
    pub uom: u64,
    pub unit: &'a str,
    pub variant: Option<(u64, &'a str, Option<&'a str>)>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Assignment {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub sku: String,
    pub revision: String,
}

impl Identity<'_> {
    /// Resolve a collision deterministically for *preview*. The owner compares
    /// the complete result to the approved plan, never substituting another code.
    pub fn propose(&self, occupied: impl Fn(&str) -> bool) -> Option<Assignment> {
        let mut sku = candidate(self.name, self.variant.map(|v| v.1), self.unit)?;
        if occupied(&sku) {
            let suffix = self
                .variant
                .map_or_else(|| format!("P{}", self.product), |v| format!("V{}", v.0));
            sku = format!("{sku}-{suffix}");
            if !usable(&sku) || occupied(&sku) {
                return None;
            }
        }
        let revision = hex::encode(Sha256::digest(serde_json::to_vec(self).ok()?));
        Some(Assignment {
            product_id: self.product.to_string(),
            variant_id: self.variant.map(|v| v.0.to_string()),
            sku,
            revision,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wings() -> Identity<'static> {
        Identity {
            organization: 4097,
            company: 497,
            product: 10,
            name: "Chicken",
            barcode: Some("0001"),
            category: 4,
            uom: 2,
            unit: "kg",
            variant: Some((7, "Wings", None)),
        }
    }

    #[test]
    fn derives_once_per_identity_and_requires_refresh_after_collision() {
        let identity = wings();
        let base = identity.propose(|_| false).unwrap();
        assert_eq!(base.sku, "CHICKEN-WINGS-KG");
        let collision = identity.propose(|s| s == base.sku).unwrap();
        assert_eq!(collision.sku, "CHICKEN-WINGS-KG-V7");
        assert_ne!(base, collision);
        assert!(identity.propose(|_| true).is_none());
        assert_eq!(base, identity.propose(|_| false).unwrap());
        for other in [
            Identity {
                company: 498,
                ..wings()
            },
            Identity {
                organization: 4098,
                ..wings()
            },
            Identity {
                barcode: Some("1"),
                ..wings()
            },
            Identity { uom: 5, ..wings() },
            Identity {
                category: 5,
                ..wings()
            },
            Identity {
                variant: Some((8, "Wings", None)),
                ..wings()
            },
        ] {
            assert_ne!(base.revision, other.propose(|_| false).unwrap().revision);
        }
    }

    #[test]
    fn preserves_labels_and_rejects_archive_or_missing_inputs() {
        assert_eq!(
            candidate("Poulet", Some("Poulet entier"), "kilogrammes").as_deref(),
            Some("POULET-ENTIER-KG")
        );
        assert_ne!(
            candidate("Chicken", Some("Breast"), "kg"),
            candidate("Chicken", Some("Wings"), "kg")
        );
        assert!(candidate("Wings", None, "").is_none());
        for label in [
            "",
            "UNKNOWN",
            "HIST-1",
            "hist_2",
            "Hist:3",
            "fixture demo",
            "--",
        ] {
            assert!(candidate(label, None, "kg").is_none());
        }
        assert!(usable("0007-A"));
    }
}
