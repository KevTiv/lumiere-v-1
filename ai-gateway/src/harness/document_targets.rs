//! Versioned document triage target registry.
//!
//! Aligned with `ALLOWED_RES_MODELS` in `spacetimedb/src/documents/documents.rs`
//! and `api-server/src/routes/import_reviews/capabilities.rs`.
//! This catalog declares discoverable triage destinations and their required
//! native ERP permissions; it never grants permission to execute mutations.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

/// Readiness state of a document triage destination.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetReadiness {
    /// Compiles a reviewed draft plan that requires human review and confirmation.
    DraftOnly,
    /// Read-only / archival indexing path without financial or operational writes.
    Green,
    /// Declared future target; retains source evidence only until its adapter is certified.
    EvidenceOnly,
}

/// Static specification of one governed document triage target.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentTargetSpec {
    pub key: &'static str,
    pub version: u32,
    pub label: &'static str,
    pub module: &'static str,
    pub res_model: Option<&'static str>,
    pub readiness: TargetReadiness,
    pub required_permissions: &'static [(&'static str, &'static str)],
    pub destination_href: &'static str,
    pub blocking_reason: Option<&'static str>,
}

/// Allowed `res_model` values for `attach_existing`, mirroring `ALLOWED_RES_MODELS`
/// in `spacetimedb/src/documents/documents.rs`.
pub const ALLOWED_ATTACH_RES_MODELS: &[&str] = &[
    "sale_order",
    "purchase_order",
    "account_move",
    "hr_employee",
    "hr_contract",
    "contact",
    "product",
    "project_project",
    "project_task",
    "helpdesk_ticket",
    "mrp_production",
    "hr_expense",
    "expense_sheet",
    "subscription",
    "proposal",
    "document_folder",
    "hr_payslip",
];

const TARGET_CATALOG: &[DocumentTargetSpec] = &[
    // ── Active Vertical Slice targets ────────────────────────────────────────
    DocumentTargetSpec {
        key: "vendor_bill",
        version: 1,
        label: "Vendor Bill",
        module: "accounting",
        res_model: Some("account_move"),
        readiness: TargetReadiness::DraftOnly,
        required_permissions: &[
            ("account_move", "create"),
            ("account_move_line", "create"),
            ("document", "write"),
        ],
        destination_href: "/accounting?tab=bills",
        blocking_reason: None,
    },
    DocumentTargetSpec {
        key: "employee_expense",
        version: 1,
        label: "Employee Expense",
        module: "expenses",
        res_model: Some("hr_expense"),
        readiness: TargetReadiness::DraftOnly,
        required_permissions: &[("hr_expense", "create"), ("document", "write")],
        destination_href: "/expenses",
        blocking_reason: None,
    },
    DocumentTargetSpec {
        key: "attach_existing",
        version: 1,
        label: "Attach to Existing Record",
        module: "documents",
        res_model: None,
        readiness: TargetReadiness::DraftOnly,
        required_permissions: &[("document", "write")],
        destination_href: "/documents",
        blocking_reason: None,
    },
    DocumentTargetSpec {
        key: "reference_only",
        version: 1,
        label: "Keep as Reference Document",
        module: "documents",
        res_model: None,
        readiness: TargetReadiness::Green,
        required_permissions: &[("document", "read")],
        destination_href: "/documents",
        blocking_reason: None,
    },
    // ── Phase 3b declared targets (EvidenceOnly) ─────────────────────────────
    DocumentTargetSpec {
        key: "customer_invoice",
        version: 1,
        label: "Customer Invoice",
        module: "accounting",
        res_model: Some("account_move"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[
            ("account_move", "create"),
            ("account_move_line", "create"),
            ("document", "write"),
        ],
        destination_href: "/accounting?tab=invoices",
        blocking_reason: Some(
            "customer invoice triage creation is scheduled for Phase 3b; retain as reference or attach to an existing invoice",
        ),
    },
    DocumentTargetSpec {
        key: "purchase_order",
        version: 1,
        label: "Purchase Order",
        module: "purchasing",
        res_model: Some("purchase_order"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("purchase_order", "create"), ("document", "write")],
        destination_href: "/purchasing",
        blocking_reason: Some(
            "purchase order triage creation is scheduled for Phase 3b; attach to an existing purchase order or keep as reference",
        ),
    },
    DocumentTargetSpec {
        key: "sale_order",
        version: 1,
        label: "Sales Order",
        module: "sales",
        res_model: Some("sale_order"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("sale_order", "create"), ("document", "write")],
        destination_href: "/sales",
        blocking_reason: Some(
            "sales order triage creation is scheduled for Phase 3b; attach to an existing sales order or keep as reference",
        ),
    },
    DocumentTargetSpec {
        key: "delivery_note",
        version: 1,
        label: "Delivery Note",
        module: "warehouse",
        res_model: None,
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("stock_picking", "write"), ("document", "write")],
        destination_href: "/warehouse",
        blocking_reason: Some(
            "delivery note 3-way receiving triage is scheduled for Phase 3b; keep as evidence or attach to the matching purchase order",
        ),
    },
    DocumentTargetSpec {
        key: "bank_statement",
        version: 1,
        label: "Bank Statement",
        module: "accounting",
        res_model: None,
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("account_bank_statement", "create"), ("document", "write")],
        destination_href: "/accounting?tab=bank-statements",
        blocking_reason: Some(
            "use the dedicated bank statement import workflow in Accounting; triage retains source evidence only",
        ),
    },
    DocumentTargetSpec {
        key: "hr_contract",
        version: 1,
        label: "HR Contract",
        module: "hr",
        res_model: Some("hr_contract"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("hr_contract", "create"), ("document", "write")],
        destination_href: "/hr?tab=contracts",
        blocking_reason: Some(
            "HR contract triage creation is scheduled for Phase 3b; attach to an existing employee or contract record",
        ),
    },
    DocumentTargetSpec {
        key: "hr_payslip",
        version: 1,
        label: "HR Payslip",
        module: "hr",
        res_model: Some("hr_payslip"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("hr_payslip", "read"), ("document", "write")],
        destination_href: "/hr?tab=payslips",
        blocking_reason: Some(
            "payslips are computed by Payroll; triage retains scanned payslips as evidence or attaches them to an existing payslip",
        ),
    },
    DocumentTargetSpec {
        key: "helpdesk_ticket",
        version: 1,
        label: "Helpdesk Ticket",
        module: "helpdesk",
        res_model: Some("helpdesk_ticket"),
        readiness: TargetReadiness::EvidenceOnly,
        required_permissions: &[("helpdesk_ticket", "create"), ("document", "write")],
        destination_href: "/helpdesk",
        blocking_reason: Some(
            "helpdesk ticket triage creation is scheduled for Phase 3b; attach to an existing ticket or retain as reference",
        ),
    },
];

/// Return the full static catalog of document triage targets.
pub fn target_catalog() -> &'static [DocumentTargetSpec] {
    TARGET_CATALOG
}

/// Look up a single target specification by its canonical key.
pub fn lookup_target(key: &str) -> Option<&'static DocumentTargetSpec> {
    TARGET_CATALOG.iter().find(|spec| spec.key == key)
}

/// Return whether a target key is active for Vertical Slice plan compilation.
pub fn is_active_target(key: &str) -> bool {
    lookup_target(key).is_some_and(|spec| spec.readiness != TargetReadiness::EvidenceOnly)
}

/// Filter the static target catalog to the caller-permitted target keys,
/// preserving canonical catalog ordering and deduplicating keys.
pub fn filter_allowed_targets(allowed_keys: &[String]) -> Vec<&'static DocumentTargetSpec> {
    let allowed: BTreeSet<&str> = allowed_keys.iter().map(String::as_str).collect();
    TARGET_CATALOG
        .iter()
        .filter(|spec| allowed.contains(spec.key))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_keys_are_unique_and_res_models_match_dms_allowlist() {
        let mut keys = BTreeSet::new();
        for spec in target_catalog() {
            assert!(
                keys.insert(spec.key),
                "duplicate document target key '{}'",
                spec.key
            );
            assert!(spec.version >= 1);
            assert!(!spec.required_permissions.is_empty());
            if let Some(model) = spec.res_model {
                assert!(
                    ALLOWED_ATTACH_RES_MODELS.contains(&model),
                    "target '{}' res_model '{}' must be in ALLOWED_ATTACH_RES_MODELS",
                    spec.key,
                    model
                );
            }
            if spec.readiness == TargetReadiness::EvidenceOnly {
                assert!(
                    spec.blocking_reason.is_some(),
                    "evidence_only target '{}' must explain blocking_reason",
                    spec.key
                );
            } else {
                assert!(spec.blocking_reason.is_none());
            }
        }
    }

    #[test]
    fn lookup_and_filter_enforce_known_targets() {
        assert_eq!(
            lookup_target("vendor_bill").map(|s| s.readiness),
            Some(TargetReadiness::DraftOnly)
        );
        assert_eq!(
            lookup_target("reference_only").map(|s| s.readiness),
            Some(TargetReadiness::Green)
        );
        assert_eq!(
            lookup_target("purchase_order").map(|s| s.readiness),
            Some(TargetReadiness::EvidenceOnly)
        );
        assert!(lookup_target("delete_company").is_none());

        let filtered = filter_allowed_targets(&[
            "reference_only".into(),
            "vendor_bill".into(),
            "unknown_reducer".into(),
            "vendor_bill".into(),
        ]);
        let keys: Vec<&str> = filtered.iter().map(|s| s.key).collect();
        assert_eq!(keys, vec!["vendor_bill", "reference_only"]);
        assert!(is_active_target("vendor_bill"));
        assert!(is_active_target("employee_expense"));
        assert!(is_active_target("attach_existing"));
        assert!(is_active_target("reference_only"));
        assert!(!is_active_target("purchase_order"));
    }
}
