//! Tenant-owned limits for harness processing and reviewed derived results.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub mod recipient;

/// Reserved entry in the existing organization settings row. Reserve the
/// whole namespace so an unsupported version fails closed.
pub const POLICY_FLAG_PREFIX: &str = "ai_harness_privacy_";
const POLICY_V1_PREFIX: &str = "ai_harness_privacy_v1:";
const MAX_POLICY_BYTES: usize = 32_768;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

const BALANCED_FIELDS: &[&str] = &[
    "contact.email",
    "contact.phone",
    "hr_employee.work_email",
    "product.standard_price",
    "product_supplier_info.price",
    "purchase_order_line.price_unit",
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrivacyPreset {
    #[default]
    LessRestrictive,
    Balanced,
    Strict,
}

/// Variant order describes increasing restrictions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderMode {
    #[default]
    TenantApproved,
    ApprovedZeroRetention,
    PrivateOnly,
}

/// An operation ID pins its calculation and permitted result projection.
/// A change to either requires a new ID and a fresh tenant grant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtectedOperation {
    ProductDiscountComparisonV1,
    ExpensePostingReviewV1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtectedResult {
    ProductWinner,
    ExpensePostingSummary,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtectedRelease {
    InitiatingActor,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedOperationDescriptor {
    pub id: ProtectedOperation,
    pub input_fields: &'static [&'static str],
    pub result: ProtectedResult,
    pub release: ProtectedRelease,
}

pub const PROTECTED_OPERATIONS: &[ProtectedOperationDescriptor] = &[
    ProtectedOperationDescriptor {
        id: ProtectedOperation::ProductDiscountComparisonV1,
        input_fields: &[
            "product.id",
            "product.organization_id",
            "product.name",
            "product.list_price",
            "product.standard_price",
            "product.currency_id",
            "product.uom_id",
            "product.uom_po_id",
            "product.active",
            "product.sale_ok",
        ],
        result: ProtectedResult::ProductWinner,
        release: ProtectedRelease::InitiatingActor,
    },
    ProtectedOperationDescriptor {
        id: ProtectedOperation::ExpensePostingReviewV1,
        input_fields: &[
            "company.id",
            "company.organization_id",
            "company.name",
            "company.currency_id",
            "company.deleted_at",
            "currency.id",
            "currency.organization_id",
            "currency.active",
            "currency.decimal_places",
            "hr_expense.id",
            "hr_expense.organization_id",
            "hr_expense.company_id",
            "hr_expense.date",
            "hr_expense.state",
            "hr_expense.line_kind",
            "hr_expense.total_amount",
            "hr_expense.currency_id",
            "hr_expense.sheet_id",
            "hr_expense.has_receipt",
            "hr_expense.policy_hold",
            "hr_expense.fraud_hold",
            "expense_sheet.id",
            "expense_sheet.organization_id",
            "expense_sheet.company_id",
            "expense_sheet.account_move_id",
            "account_move.id",
            "account_move.organization_id",
            "account_move.company_id",
            "account_move.state",
        ],
        result: ProtectedResult::ExpensePostingSummary,
        release: ProtectedRelease::InitiatingActor,
    },
];

impl ProtectedOperation {
    pub fn descriptor(self) -> &'static ProtectedOperationDescriptor {
        match self {
            Self::ProductDiscountComparisonV1 => &PROTECTED_OPERATIONS[0],
            Self::ExpensePostingReviewV1 => &PROTECTED_OPERATIONS[1],
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PrivacyOverride {
    #[serde(default)]
    pub fields: BTreeMap<String, bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_margin_comparison: Option<bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub operation_grants: BTreeMap<ProtectedOperation, bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_mode: Option<ProviderMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_search: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TenantPrivacyPolicy {
    pub preset: PrivacyPreset,
    pub provider_mode: ProviderMode,
    pub external_search: bool,
    pub fields: BTreeMap<String, bool>,
    pub allow_margin_comparison: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub operation_grants: BTreeMap<ProtectedOperation, bool>,
    pub roles: BTreeMap<String, PrivacyOverride>,
    pub users: BTreeMap<String, PrivacyOverride>,
}

impl Default for TenantPrivacyPolicy {
    fn default() -> Self {
        Self {
            preset: PrivacyPreset::LessRestrictive,
            provider_mode: ProviderMode::TenantApproved,
            external_search: true,
            fields: BTreeMap::new(),
            allow_margin_comparison: false,
            operation_grants: BTreeMap::new(),
            roles: BTreeMap::new(),
            users: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PrivacyPolicyDocument {
    pub revision: u64,
    pub policy: TenantPrivacyPolicy,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EffectivePrivacy {
    pub configured: bool,
    pub revision: u64,
    pub provider_mode: ProviderMode,
    pub external_search: bool,
    pub allow_margin_comparison: bool,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub allowed_operations: BTreeSet<ProtectedOperation>,
    pub sensitive_fields: BTreeSet<String>,
}

fn canonical_actor_identity(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && !value.bytes().all(|byte| byte == b'0')
}

impl TenantPrivacyPolicy {
    pub fn fields(&self) -> impl Iterator<Item = &str> {
        self.fields
            .keys()
            .chain(self.roles.values().flat_map(|rule| rule.fields.keys()))
            .chain(self.users.values().flat_map(|rule| rule.fields.keys()))
            .map(String::as_str)
    }

    fn validate(&self) -> Result<(), &'static str> {
        fn identifier(value: &str) -> bool {
            !value.is_empty()
                && value.len() <= 64
                && value
                    .as_bytes()
                    .first()
                    .is_some_and(|byte| byte.is_ascii_lowercase())
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        }
        if self.fields().count() > 512
            || self.fields().any(|key| {
                key.split_once('.')
                    .is_none_or(|(table, field)| !identifier(table) || !identifier(field))
            })
            || self.roles.len() > 128
            || self.roles.keys().any(|key| {
                key.parse::<u64>()
                    .map_or(true, |id| id == 0 || id.to_string() != *key)
            })
            || self.users.len() > 128
            || self.users.keys().any(|key| !canonical_actor_identity(key))
        {
            return Err("Invalid harness privacy field, role, or user");
        }
        Ok(())
    }
}

fn operation_grant(
    grants: &BTreeMap<ProtectedOperation, bool>,
    legacy_margin_grant: Option<bool>,
    operation: ProtectedOperation,
) -> Option<bool> {
    grants.get(&operation).copied().or_else(|| {
        if operation == ProtectedOperation::ProductDiscountComparisonV1 {
            legacy_margin_grant
        } else {
            None
        }
    })
}

impl PrivacyPolicyDocument {
    fn base(&self) -> EffectivePrivacy {
        let policy = &self.policy;
        let strict = policy.preset == PrivacyPreset::Strict;
        let mut sensitive_fields = BTreeSet::new();
        if policy.preset != PrivacyPreset::LessRestrictive {
            sensitive_fields.extend(BALANCED_FIELDS.iter().map(|field| (*field).to_string()));
        }
        for (field, sensitive) in &policy.fields {
            if *sensitive {
                sensitive_fields.insert(field.clone());
            } else {
                sensitive_fields.remove(field);
            }
        }
        EffectivePrivacy {
            configured: self.revision != 0,
            revision: self.revision,
            provider_mode: if strict {
                ProviderMode::PrivateOnly
            } else {
                policy.provider_mode
            },
            external_search: !strict && policy.external_search,
            allow_margin_comparison: false,
            allowed_operations: BTreeSet::new(),
            sensitive_fields,
        }
    }

    pub fn for_actor(&self, role_ids: &[u64], identity: &str) -> EffectivePrivacy {
        let mut effective = self.base();
        let roles = role_ids
            .iter()
            .filter_map(|id| self.policy.roles.get(&id.to_string()))
            .collect::<Vec<_>>();
        let identity = identity.to_ascii_lowercase();
        let user = self.policy.users.get(identity.trim_start_matches("0x"));
        for rule in roles.iter().copied().chain(user) {
            effective.tighten(rule);
        }
        if effective.configured {
            for descriptor in PROTECTED_OPERATIONS {
                let operation = descriptor.id;
                let rule_grant = |rule: &PrivacyOverride| {
                    operation_grant(
                        &rule.operation_grants,
                        rule.allow_margin_comparison,
                        operation,
                    )
                };
                let allowed = user
                    .and_then(rule_grant)
                    .or_else(|| {
                        roles
                            .iter()
                            .filter_map(|rule| rule_grant(rule))
                            .reduce(|a, b| a && b)
                    })
                    .or_else(|| {
                        operation_grant(
                            &self.policy.operation_grants,
                            Some(self.policy.allow_margin_comparison),
                            operation,
                        )
                    })
                    .unwrap_or(false);
                if allowed {
                    effective.allowed_operations.insert(operation);
                }
            }
        }
        effective.allow_margin_comparison =
            effective.allows(ProtectedOperation::ProductDiscountComparisonV1);
        effective
    }

    /// Background calls have no current actor. Apply every subject restriction
    /// and withhold authority to release a protected result.
    pub fn for_service(&self) -> EffectivePrivacy {
        let mut effective = self.base();
        for rule in self.policy.roles.values().chain(self.policy.users.values()) {
            effective.tighten(rule);
        }
        effective
    }

    pub fn encode_flag(&self) -> Result<String, &'static str> {
        self.policy.validate()?;
        if self.revision == 0 || self.revision > MAX_REVISION {
            return Err("Invalid harness privacy revision");
        }
        let text = serde_json::to_string(self).map_err(|_| "Invalid harness privacy policy")?;
        if text.len() > MAX_POLICY_BYTES {
            return Err("Harness privacy policy is too large");
        }
        Ok(format!("{POLICY_V1_PREFIX}{text}"))
    }

    pub fn from_flags(flags: &[String]) -> Result<Self, &'static str> {
        let mut reserved = flags
            .iter()
            .filter(|flag| flag.starts_with(POLICY_FLAG_PREFIX));
        let Some(flag) = reserved.next() else {
            return Ok(Self::default());
        };
        if reserved.next().is_some() {
            return Err("Ambiguous harness privacy policy");
        }
        let body = flag
            .strip_prefix(POLICY_V1_PREFIX)
            .filter(|body| body.len() <= MAX_POLICY_BYTES)
            .ok_or("Unsupported harness privacy policy")?;
        let document: Self =
            serde_json::from_str(body).map_err(|_| "Invalid harness privacy policy")?;
        document.policy.validate()?;
        if document.revision == 0 || document.revision > MAX_REVISION {
            return Err("Invalid harness privacy revision");
        }
        Ok(document)
    }
}

impl EffectivePrivacy {
    /// An unstructured payload may contain protected fields, including pasted
    /// free text, search terms and data encoded into a user-supplied URL.
    pub fn permits_unstructured_egress(&self) -> bool {
        !self.configured
            || (self.provider_mode != ProviderMode::PrivateOnly && self.sensitive_fields.is_empty())
    }

    /// The external web path has no independently verified retention coverage.
    pub fn permits_external_web(&self) -> bool {
        self.permits_unstructured_egress()
            && self.provider_mode == ProviderMode::TenantApproved
            && self.external_search
    }

    pub fn allows(&self, operation: ProtectedOperation) -> bool {
        self.allowed_operations.contains(&operation)
    }

    fn tighten(&mut self, rule: &PrivacyOverride) {
        if let Some(mode) = rule.provider_mode {
            self.provider_mode = self.provider_mode.max(mode);
        }
        self.external_search &= rule.external_search.unwrap_or(true);
        self.sensitive_fields.extend(
            rule.fields
                .iter()
                .filter(|(_, sensitive)| **sensitive)
                .map(|(field, _)| field.clone()),
        );
    }
}

/// Seed both new-tenant entry points without changing preexisting policies.
pub fn new_organization_flags(mut flags: Vec<String>) -> Result<Vec<String>, &'static str> {
    if flags
        .iter()
        .any(|flag| flag.starts_with(POLICY_FLAG_PREFIX))
    {
        return Err("Configure harness privacy after organization creation");
    }
    let initial = PrivacyPolicyDocument {
        revision: 1,
        policy: TenantPrivacyPolicy {
            preset: PrivacyPreset::Balanced,
            provider_mode: ProviderMode::ApprovedZeroRetention,
            external_search: false,
            ..Default::default()
        },
    };
    flags.push(initial.encode_flag()?);
    Ok(flags)
}

/// Preserve privacy policy, including any unsupported version, during an
/// unrelated feature flag update. Storage errors remain visible to the reader.
pub fn retain_policy_flags(current: &[String], mut new_flags: Vec<String>) -> Vec<String> {
    new_flags.extend(
        current
            .iter()
            .filter(|flag| flag.starts_with(POLICY_FLAG_PREFIX))
            .cloned(),
    );
    new_flags
}

/// Compare and swap inside the native transaction. The caller must separately
/// authorize an organization-wide settings update.
pub fn replace_policy_flag(
    current: &[String],
    requested: &[String],
) -> Result<Vec<String>, &'static str> {
    if requested.len() != 1 {
        return Err("Harness privacy update must be saved independently");
    }
    let previous = PrivacyPolicyDocument::from_flags(current)?;
    let next = PrivacyPolicyDocument::from_flags(requested)?;
    if previous.revision.checked_add(1) != Some(next.revision) {
        return Err("Harness privacy policy revision changed");
    }
    let mut flags = current
        .iter()
        .filter(|flag| !flag.starts_with(POLICY_FLAG_PREFIX))
        .cloned()
        .collect::<Vec<_>>();
    flags.push(next.encode_flag()?);
    Ok(flags)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_tenants_require_private_calculation_until_settings_are_reviewed() {
        let flags = new_organization_flags(vec!["other_feature".into()]).unwrap();
        assert_eq!(flags[0], "other_feature");
        let seeded = PrivacyPolicyDocument::from_flags(&flags).unwrap();
        assert_eq!(seeded.revision, 1);
        assert_eq!(seeded.policy.preset, PrivacyPreset::Balanced);
        let actor = seeded.for_actor(&[], "");
        assert!(!actor.permits_unstructured_egress());
        assert!(!actor.permits_external_web());
        assert!(actor.allowed_operations.is_empty());
        assert!(!seeded.for_service().permits_unstructured_egress());
        assert!(new_organization_flags(flags).is_err());
        assert_eq!(PrivacyPolicyDocument::from_flags(&[]).unwrap().revision, 0);
    }

    #[test]
    fn strict_and_subject_restrictions_cannot_widen_org_egress() {
        let mut document = PrivacyPolicyDocument {
            revision: 1,
            policy: TenantPrivacyPolicy {
                preset: PrivacyPreset::Strict,
                ..TenantPrivacyPolicy::default()
            },
        };
        document.policy.roles.insert(
            "2".into(),
            PrivacyOverride {
                provider_mode: Some(ProviderMode::TenantApproved),
                external_search: Some(true),
                allow_margin_comparison: Some(true),
                operation_grants: BTreeMap::new(),
                fields: BTreeMap::from([("product.standard_price".into(), false)]),
            },
        );
        let effective = document.for_actor(&[2], &"1".repeat(64));
        assert_eq!(effective.provider_mode, ProviderMode::PrivateOnly);
        assert!(!effective.external_search);
        assert!(effective
            .sensitive_fields
            .contains("product.standard_price"));
        assert!(effective.allow_margin_comparison);
        assert!(!document.for_service().allow_margin_comparison);
    }

    #[test]
    fn policy_flags_are_retained_and_stale_updates_fail() {
        let initial_flags = vec!["plan_demo".into()];
        let first = PrivacyPolicyDocument {
            revision: 1,
            ..PrivacyPolicyDocument::default()
        };
        let request = vec![first.encode_flag().unwrap()];
        let flags = replace_policy_flag(&initial_flags, &request).unwrap();
        assert_eq!(flags[0], "plan_demo");
        let flags = retain_policy_flags(&flags, vec!["plan_paid".into()]);
        assert_eq!(PrivacyPolicyDocument::from_flags(&flags).unwrap(), first);
        assert!(replace_policy_flag(&flags, &request).is_err());
    }

    #[test]
    fn unsupported_or_invalid_data_cannot_reset_policy() {
        assert!(PrivacyPolicyDocument::from_flags(&["ai_harness_privacy_v2:{}".into()]).is_err());
        assert!(PrivacyPolicyDocument::from_flags(&["ai_harness_privacy_v1:{}".into()]).is_err());
    }

    #[test]
    fn role_denies_win_and_user_operation_override_is_explicit() {
        let allow = PrivacyOverride {
            allow_margin_comparison: Some(true),
            ..PrivacyOverride::default()
        };
        let deny = PrivacyOverride {
            allow_margin_comparison: Some(false),
            ..PrivacyOverride::default()
        };
        let identity = "1".repeat(64);
        let document = PrivacyPolicyDocument {
            revision: 1,
            policy: TenantPrivacyPolicy {
                roles: BTreeMap::from([("2".into(), allow.clone()), ("3".into(), deny)]),
                users: BTreeMap::from([(identity.clone(), allow)]),
                ..TenantPrivacyPolicy::default()
            },
        };
        assert!(
            !document
                .for_actor(&[2, 3], &"2".repeat(64))
                .allow_margin_comparison
        );
        assert!(
            document
                .for_actor(&[2, 3], &identity)
                .allow_margin_comparison
        );
    }

    #[test]
    fn legacy_margin_grant_never_grants_new_review() {
        let flags = vec![format!(
            "{POLICY_V1_PREFIX}{}",
            r#"{"revision":7,"policy":{"preset":"strict","providerMode":"privateOnly","externalSearch":false,"fields":{},"allowMarginComparison":true,"roles":{},"users":{}}}"#
        )];
        let document = PrivacyPolicyDocument::from_flags(&flags).unwrap();
        let effective = document.for_actor(&[], "");
        assert!(effective.allows(ProtectedOperation::ProductDiscountComparisonV1));
        assert!(!effective.allows(ProtectedOperation::ExpensePostingReviewV1));
        assert!(document.for_service().allowed_operations.is_empty());
        assert_eq!(
            serde_json::to_value(ProtectedOperation::ExpensePostingReviewV1).unwrap(),
            "expense_posting_review_v1"
        );
    }

    #[test]
    fn versioned_operation_grants_are_independent_and_resolve_per_subject() {
        let margin = ProtectedOperation::ProductDiscountComparisonV1;
        let expenses = ProtectedOperation::ExpensePostingReviewV1;
        let denied_actor = "a".repeat(64);
        let document = PrivacyPolicyDocument {
            revision: 1,
            policy: TenantPrivacyPolicy {
                allow_margin_comparison: true,
                operation_grants: BTreeMap::from([(margin, false)]),
                roles: BTreeMap::from([
                    (
                        "2".into(),
                        PrivacyOverride {
                            operation_grants: BTreeMap::from([(expenses, true)]),
                            ..Default::default()
                        },
                    ),
                    (
                        "3".into(),
                        PrivacyOverride {
                            operation_grants: BTreeMap::from([(expenses, false)]),
                            ..Default::default()
                        },
                    ),
                ]),
                users: BTreeMap::from([(
                    denied_actor.clone(),
                    PrivacyOverride {
                        operation_grants: BTreeMap::from([(expenses, false)]),
                        ..Default::default()
                    },
                )]),
                ..Default::default()
            },
        };
        assert!(!document.for_actor(&[], "").allows(margin));
        assert!(!document.for_actor(&[], "").allows(expenses));
        assert!(document.for_actor(&[2], "").allows(expenses));
        assert!(!document.for_actor(&[3, 2], "").allows(expenses));
        assert!(!document.for_actor(&[2], &denied_actor).allows(expenses));
        let serialized = document.encode_flag().unwrap();
        assert_eq!(
            PrivacyPolicyDocument::from_flags(&[serialized]).unwrap(),
            document
        );
    }
}
