//! SQL column resolution and org/company-scoped query builders.
//!
//! Registry keys and column metadata: `resource_registry` + `assets/resource_registry.json`.
//! Run `make codegen` after editing the registry to refresh TypeScript.

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::resource_registry::registry_get;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldAccessContext {
    pub organization_id: u64,
    pub role_id: u64,
    pub role_name: String,
    pub is_superuser: bool,
    pub role_permissions: Vec<String>,
    pub identity_hex: String,
    pub field_permissions: Vec<FieldPermissionLike>,
    pub role_ids: Vec<u64>,
    pub org_permissions: Vec<ActionPermission>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionPermission {
    pub resource: String,
    pub action: String,
    pub allow: bool,
}

/// Resolve only declared registry aliases; arbitrary names never confer authority.
fn canonical_policy_resource(resource: &str) -> String {
    static ALIASES: Lazy<HashMap<String, String>> = Lazy::new(|| {
        let mut result = HashMap::new();
        for key in crate::resource_registry::registry_keys() {
            let entry = registry_get(&key).expect("registered resource");
            for alias in std::iter::once(&key)
                .chain(std::iter::once(&entry.table))
                .chain(entry.aliases.iter())
            {
                result.insert(alias.replace('-', "_"), entry.table.clone());
            }
        }
        result
    });
    ALIASES
        .get(&resource.replace('-', "_"))
        .cloned()
        .unwrap_or_else(|| resource.to_owned())
}

fn evaluate_permission(
    access: &FieldAccessContext,
    resource: &str,
    action: &str,
    permissions: &[String],
    superuser: bool,
) -> bool {
    let resource = canonical_policy_resource(resource);
    let resources: Vec<_> = access
        .org_permissions
        .iter()
        .map(|g| canonical_policy_resource(&g.resource))
        .collect();
    let grants: Vec<_> = access
        .org_permissions
        .iter()
        .enumerate()
        .map(|(i, g)| lumiere_policy_core::Grant {
            resource: &resources[i],
            action: &g.action,
            allow: g.allow,
        })
        .collect();
    let permissions: Vec<_> = permissions
        .iter()
        .map(|p| {
            p.rsplit_once(':')
                .map(|(r, a)| format!("{}:{a}", canonical_policy_resource(r)))
                .unwrap_or_else(|| p.clone())
        })
        .collect();
    lumiere_policy_core::allows_in_module(
        superuser,
        &permissions,
        &grants,
        &resource,
        action,
        resource_module(&resource),
    )
}

/// Evaluate only server-scoped grants; role names never confer authority.
pub fn permission_allowed(access: &FieldAccessContext, resource: &str, action: &str) -> bool {
    evaluate_permission(
        access,
        resource,
        action,
        &access.role_permissions,
        access.is_superuser,
    )
}

fn resource_action_denied(access: &FieldAccessContext, resource: &str, action: &str) -> bool {
    static ALL: Lazy<Vec<String>> = Lazy::new(|| vec!["*:*".into()]);
    !access.is_superuser && !evaluate_permission(access, resource, action, &ALL, false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldPermissionLike {
    #[serde(default)]
    pub id: Option<u64>,
    #[serde(default)]
    pub organization_id: Option<u64>,
    #[serde(default)]
    pub role_id: Option<u64>,
    #[serde(default)]
    pub resource: String,
    /// `"read"` or `"write"`
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub allowed_fields: Vec<String>,
    /// When subject is a user, identity hex; otherwise empty.
    #[serde(default)]
    pub subject_user_hex: Option<String>,
    /// When subject is a role, role id as string.
    #[serde(default)]
    pub subject_role_id: Option<u64>,
}

static STDB_GENERATED_SQL_COLUMNS: Lazy<HashMap<String, Vec<String>>> = Lazy::new(|| {
    serde_json::from_str(lumiere_contracts::manifests::STDB_GENERATED_SQL_COLUMNS)
        .expect("stdb-generated-sql-columns.json")
});

static HTTP_SQL_EXCLUDED_COLUMNS: Lazy<HashMap<String, HashSet<String>>> = Lazy::new(|| {
    let mut m = HashMap::new();
    m.insert(
        "activities".to_string(),
        [
            "user_id",
            "assigned_to",
            "created_by",
            "date_deadline",
            "date_done",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
    );
    m.insert(
        "contact-segments".to_string(),
        ["domain"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "opportunity-stages".to_string(),
        ["requirements"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "iot-actions".to_string(),
        ["payload", "result_payload", "error"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "iot-alerts".to_string(),
        ["resolved_by"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "iot-pairing-tokens".to_string(),
        ["created_by"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "iot-telemetry".to_string(),
        ["raw_value"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "roles".to_string(),
        ["permissions"].into_iter().map(String::from).collect(),
    );
    // The legacy registry selects `active`, but released v0.3.129
    // SubscriptionLine has no such column. Keep this compatibility exclusion
    // scoped to that resource rather than dropping arbitrary unknown columns.
    m.insert(
        "subscription-lines".to_string(),
        ["active"].into_iter().map(String::from).collect(),
    );
    m
});

/// Globally stripped from HTTP SQL unless a resource explicitly opts in via `HTTP_SQL_INCLUDED_COLUMNS`.
static GLOBAL_HTTP_SQL_EXCLUDED_COLUMNS: Lazy<HashSet<String>> = Lazy::new(|| {
    [
        "metadata",
        "create_uid",
        "write_uid",
        "create_date",
        "write_date",
        "created_at",
        "updated_at",
        "message_follower_ids",
        "message_ids",
        "activity_ids",
        "tag_ids",
    ]
    .into_iter()
    .map(String::from)
    .collect()
});

// Operational readbacks use these additional fields only when permitted by
// the actor's existing field selection in resolve_http_sql_columns.
const OPERATIONAL_PROJECTIONS: &[(&str, &str, &[&str])] = &[
    (
        "dashboards",
        "Dashboard",
        &["metadata", "share_with", "share_with_groups"],
    ),
    (
        "pos-configs",
        "PosConfig",
        &[
            "currency_id",
            "iface_available_categ_ids",
            "restrict_categ",
            "use_pricelist",
            "payment_method_ids",
            "update_stock_quantities",
            "module_account",
            "metadata",
        ],
    ),
    ("projects", "ProjectProject", &["active"]),
    (
        "project-integration-intents",
        "ProjectIntegrationIntent",
        &["attempt_count", "applied_at"],
    ),
    (
        "pos-payment-methods",
        "PosPaymentMethod",
        &["config_ids", "is_cash_count", "use_payment_terminal"],
    ),
    (
        "pos-sessions",
        "PosSession",
        &[
            "user_id",
            "order_ids",
            "cash_register_total_entry_encoding",
            "metadata",
        ],
    ),
    (
        "products",
        "Product",
        &["available_in_pos", "currency_id", "taxes_id"],
    ),
    // The new-warehouse form copies every operational setting of a template.
    (
        "warehouses",
        "Warehouse",
        &[
            "lot_stock_id",
            "in_type_id",
            "out_type_id",
            "int_type_id",
            "pack_type_id",
            "pick_type_id",
            "qc_type_id",
            "return_type_id",
            "wh_input_stock_loc_id",
            "wh_output_stock_loc_id",
            "wh_pack_stock_loc_id",
            "wh_scrap_loc_id",
            "view_location_id",
            "reception_steps",
            "delivery_steps",
            "manufacture_steps",
            "crossdock",
            "buy_to_resupply",
            "manufacture_to_resupply",
            "resupply_subcontractor_on_order",
            "subcontracting_to_resupply",
            "partner_id",
            "mto_pull_id",
            "buy_pull_id",
            "resupply_wh_ids",
            "resupply_from_ids",
            "pbh_dpm_ids",
        ],
    ),
    // Compare the entire owned BOM against current stock at the source location.
    ("mrp-boms", "MrpBom", &["product_qty", "bom_line_ids"]),
    ("mrp-productions", "MrpProduction", &["reservation_state"]),
    // Source and destination planning must distinguish untracked stock from
    // a masked variant, expired lot, consignment, or unavailable location.
    (
        "stock-quants",
        "StockQuant",
        &["is_outdated", "product_variant_id"],
    ),
    ("stock-locations", "StockLocation", &["scrap_location"]),
    // The wizard matches the plan and an offline observation must carry its
    // exact revision. An explicit field mask still disables capture.
    (
        "stock-cycle-counts",
        "StockCycleCount",
        &[
            "updated_at",
            "product_ids",
            "product_category_ids",
            "count_by",
            "frequency",
            "last_count_date",
            "next_count_date",
            "tolerance_percentage",
            "tolerance_value",
            "user_id",
            "team_id",
            "metadata",
        ],
    ),
    (
        "stock-pickings",
        "StockPicking",
        &[
            "scheduled_date",
            "date_done",
            "user_id",
            "origin",
            "metadata",
        ],
    ),
    (
        "sale-orders",
        "SaleOrder",
        &["confirmation_date", "user_id"],
    ),
    ("expenses", "HrExpense", &["sheet_id"]),
    ("account-moves", "AccountMove", &["invoice_user_id"]),
    (
        "proposals",
        "Proposal",
        &["deadline", "award_approved_at", "create_date"],
    ),
    (
        "resource-capacity-by-employee",
        "ResourceCapacitySnapshot",
        &["period_start", "period_end"],
    ),
    (
        "resource-allocations",
        "ResourceAllocation",
        &["date_from", "date_to"],
    ),
    (
        "leave-requests",
        "HrLeave",
        &["number_of_days", "date_from", "date_to", "deleted_at"],
    ),
    ("activities", "Activity", &["date_done"]),
    (
        "purchase-order-lines",
        "PurchaseOrderLine",
        &["product_variant_id", "display_type"],
    ),
    (
        "sale-order-lines",
        "SaleOrderLine",
        &[
            "product_uom",
            "product_variant_id",
            "currency_id",
            "is_downpayment",
            "is_expense",
            "is_service",
            "is_delivered",
            "state",
        ],
    ),
    (
        "stock-moves",
        "StockMove",
        &[
            "date",
            "date_expected",
            "owner_id",
            "product_variant_id",
            "lot_id",
            "is_blocked",
        ],
    ),
    (
        "stock-production-lots",
        "StockProductionLot",
        &[
            "product_variant_id",
            "owner_id",
            "expiration_date",
            "removal_date",
            "is_scrap",
        ],
    ),
];

/// Per-resource columns allowed to survive global exclusions when selected by field policy.
static HTTP_SQL_INCLUDED_COLUMNS: Lazy<HashMap<String, HashSet<String>>> = Lazy::new(|| {
    let mut m: HashMap<String, HashSet<String>> = HashMap::new();
    // These Alpha views group records by their real creation date. Keep the
    // selected timestamp after field authorization; never synthesize a date.
    for (resource, column) in [
        ("opportunities", "created_at"),
        ("leads", "created_at"),
        ("expense-sheets", "created_at"),
        ("subscriptions", "created_at"),
        ("financial-reports", "create_date"),
        ("document-folders", "create_date"),
        ("knowledge-articles", "create_date"),
        ("knowledge-categories", "create_date"),
    ] {
        m.insert(
            resource.to_string(),
            [column.to_string()].into_iter().collect(),
        );
    }
    m.insert(
        "calendar-events".to_string(),
        ["partner_ids".to_string()].into_iter().collect(),
    );
    m.entry("opportunities".to_string())
        .or_default()
        .insert("updated_at".to_string());
    m.insert(
        "activities".to_string(),
        // Personal queues require authorized ownership fields as well as the
        // deadline. Inclusion preserves selected columns; it grants no fields.
        ["date_deadline", "user_id", "assigned_to"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "tasks".to_string(),
        ["user_ids", "message_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "account-moves".to_string(),
        ["metadata"].into_iter().map(String::from).collect(),
    );
    // Setup receipts and imported reference details need their saved metadata.
    // Field authorization selects columns before this compatibility filter.
    for resource in ["companies", "products", "stock-locations"] {
        m.insert(
            resource.to_string(),
            ["metadata"].into_iter().map(String::from).collect(),
        );
    }
    m.insert(
        "account-accounts".to_string(),
        ["allowed_journal_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "subscription-amendments".to_string(),
        // Exact renewal readback needs its durable idempotency receipt after
        // ordinary field authorization. Explicit masks still decide selection.
        ["metadata"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "expense-allocations".to_string(),
        // The exact allocation baseline includes authorized metadata. A
        // masked field cannot be used to approve a full-row replacement.
        ["metadata"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "account-assets".to_string(),
        ["depreciation_board_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "expenses".to_string(),
        ["attachment_ids", "tax_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "account-payments".to_string(),
        ["reconciled_invoice_ids", "reconciled_bill_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "mail-messages".to_string(),
        ["metadata"].into_iter().map(String::from).collect(),
    );
    // Generated documents retain their source snapshot on the document and
    // its immutable initial version. Preserve each table's actual timestamp
    // only when selected by the normal field policy and scoped readers.
    for (resource, timestamp) in [
        ("documents", "create_date"),
        ("document-versions", "created_at"),
    ] {
        m.insert(
            resource.to_string(),
            ["metadata", timestamp]
                .into_iter()
                .map(String::from)
                .collect(),
        );
    }
    // Preserve the template library's existing readback fields while routing
    // the former fixed SELECT through explicit field selections.
    m.insert(
        "document-templates".to_string(),
        ["metadata", "create_date", "write_date"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "bank-statements".to_string(),
        ["line_ids"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "bank-statement-lines".to_string(),
        // Settlement readback needs its exact payment link and persisted
        // lifecycle hints, under the registry's existing field authorization.
        ["move_ids", "payment_ids", "metadata"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "dashboards".to_string(),
        ["widget_ids", "metadata", "share_with", "share_with_groups"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    // Purchase-tax eligibility needs explicit repartition evidence, under the
    // same resource and field authorization as the other tax attributes.
    m.insert(
        "account-taxes".to_string(),
        ["invoice_repartition_line_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "product-attribute-lines".to_string(),
        ["value_ids"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "dashboard-widgets".to_string(),
        ["metadata"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "purchase-orders".to_string(),
        ["picking_ids", "invoice_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    // Requisition lifecycle readback needs its lines, conversion output and
    // the independent approver identity selected by the reducer.
    m.insert(
        "purchase-requisitions".to_string(),
        ["line_ids", "purchase_ids", "write_uid"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    m.insert(
        "sale-orders".to_string(),
        // A quotation snapshot records the source revision as well as its
        // existing workflow links; explicit field masks still select each.
        ["picking_ids", "invoice_ids", "write_date"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    // Replenishment scheduler readback needs the last computed run summary.
    m.insert(
        "replenishment-rules".to_string(),
        ["metadata"].into_iter().map(String::from).collect(),
    );
    // Exact COV-06/07 readbacks resolve effects through these owned relations.
    m.insert(
        "stock-pickings".to_string(),
        ["backorder_ids"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "mrp-productions".to_string(),
        ["move_raw_ids", "move_finished_ids", "workorder_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    // Immutable close-cost readback links the exact output stock moves and
    // journal lines created by the manufacturing close transaction.
    m.insert(
        "mrp-production-costs".to_string(),
        [
            "raw_move_ids",
            "output_move_ids",
            "productivity_cost_ids",
            "account_move_line_ids",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
    );
    m.insert(
        "mrp-production-costs".to_string(),
        [
            "raw_move_ids",
            "output_move_ids",
            "productivity_cost_ids",
            "account_move_line_ids",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
    );
    // Scheduler readback: last_run stamps execution, metadata links the demand.
    m.insert(
        "replenishment-rules".to_string(),
        ["metadata"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "mrp-workorders".to_string(),
        ["time_ids"].into_iter().map(String::from).collect(),
    );
    m.insert(
        "mrp-workcenters".to_string(),
        ["order_ids", "productivity_ids"]
            .into_iter()
            .map(String::from)
            .collect(),
    );
    // Immutable cost snapshots expose their exact source/output relations for
    // readback and record links. Field selection still runs before this filter.
    m.insert(
        "mrp-production-costs".to_string(),
        [
            "raw_move_ids",
            "output_move_ids",
            "productivity_cost_ids",
            "account_move_line_ids",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
    );
    for (resource, _, columns) in OPERATIONAL_PROJECTIONS {
        m.entry((*resource).into())
            .or_default()
            .extend(columns.iter().map(|column| (*column).to_owned()));
    }
    m
});

fn filter_http_sql_unsafe_columns(cols: &[String], resource_key: Option<&str>) -> Vec<String> {
    let resource_excluded = resource_key.and_then(|k| HTTP_SQL_EXCLUDED_COLUMNS.get(k));
    let resource_included = resource_key.and_then(|k| HTTP_SQL_INCLUDED_COLUMNS.get(k));
    cols.iter()
        .filter(|col| {
            if resource_included.is_some_and(|inc| inc.contains(*col)) {
                return true;
            }
            if GLOBAL_HTTP_SQL_EXCLUDED_COLUMNS.contains(*col) {
                return false;
            }
            if let Some(ex) = resource_excluded {
                if ex.contains(*col) {
                    return false;
                }
            }
            if col.ends_with("_ids") {
                return false;
            }
            true
        })
        .cloned()
        .collect()
}

pub fn assert_safe_sql_identifiers(cols: &[String]) -> Result<Vec<String>, String> {
    for c in cols {
        if !is_safe_sql_ident(c) {
            return Err(format!("Invalid SQL identifier: {c}"));
        }
    }
    Ok(cols.to_vec())
}

fn is_safe_sql_ident(c: &str) -> bool {
    let mut chars = c.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() && first != '_' {
        return false;
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn unique_preserve_order(cols: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for c in cols {
        if seen.insert(c.clone()) {
            out.push(c.clone());
        }
    }
    out
}

fn field_resource_matches(configured: &str, resource_key: &str) -> bool {
    if configured == "*" || configured == resource_key {
        return true;
    }
    // Parent field restrictions also govern exact-expense allocations. Do not
    // alias two different tables: aliases canonicalize policy grants too.
    if resource_key == "expense-allocations" && field_resource_matches(configured, "expenses") {
        return true;
    }
    let configured_norm = configured.replace('-', "_");
    let resource_norm = resource_key.replace('-', "_");
    if configured_norm == resource_norm {
        return true;
    }
    let Some(reg) = registry_get(resource_key) else {
        return false;
    };
    reg.aliases
        .iter()
        .any(|a| a == configured || a.replace('-', "_") == configured_norm)
}

/// Return the module that owns a registered table, when module-level RBAC is
/// defined for that table family. Keeping this derived from the canonical
/// registry prevents HTTP and realtime authorization from disagreeing on
/// aliases such as `employees`/`hr_employee` and `iot-hubs`/`iot_hub`.
fn resource_module(resource_key: &str) -> Option<&'static str> {
    static MODULES: Lazy<HashMap<String, String>> = Lazy::new(|| {
        let document: serde_json::Value =
            serde_json::from_str(lumiere_contracts::manifests::STORAGE_POLICY_MANIFEST)
                .expect("released storage policy manifest");
        document["policies"]
            .as_array()
            .expect("released storage policies")
            .iter()
            .filter_map(|p| {
                Some((
                    p["table"].as_str()?.to_owned(),
                    p["module"].as_str()?.to_owned(),
                ))
            })
            .collect()
    });
    let table = registry_get(resource_key)
        .map(|r| r.table.as_str())
        .unwrap_or(resource_key);
    lumiere_policy_core::operation_resource_module(table)
        .or_else(|| MODULES.get(table).map(String::as_str))
}

/// Explicit denials apply before module grants, inherited reads and session hydration.
pub fn resource_read_denied(access: &FieldAccessContext, resource: &str) -> bool {
    resource_action_denied(access, resource, "read")
}

/// These reads hydrate only the authenticated actor's session and shared reference data.
pub fn session_read_resource(resource: &str) -> bool {
    matches!(
        resource,
        "auth"
            | "user-profile"
            | "user-organization"
            | "organization"
            | "user-roles"
            | "roles"
            | "policy-snapshots"
            | "companies"
            | "currencies"
            | "countries"
            | "states"
            | "uoms"
            | "uom-categories"
            | "form-configs"
            | "form-config-fields"
            | "form-role-configs"
            | "form-field-labels"
            | "user-custom-fields"
    )
}

fn has_module_permission(access: &FieldAccessContext, module: &str, action: &str) -> bool {
    let exact = format!("module:{module}:{action}");
    let wildcard = format!("module:{module}:*");
    access
        .role_permissions
        .iter()
        .any(|permission| permission == &exact || permission == &wildcard)
}

fn field_permission_applies(rule: &FieldPermissionLike, ctx: &FieldAccessContext) -> bool {
    if let Some(role_id) = rule.subject_role_id {
        if role_id == ctx.role_id || ctx.role_ids.contains(&role_id) {
            return true;
        }
    }
    if let Some(user_hex) = rule.subject_user_hex.as_deref() {
        if user_hex == ctx.identity_hex {
            return true;
        }
    }
    // Fallback: denormalized role_id column.
    rule.role_id
        .is_some_and(|id| id == ctx.role_id || ctx.role_ids.contains(&id))
}

pub fn has_resource_read_permission(
    field_access: Option<&FieldAccessContext>,
    resource_key: &str,
) -> bool {
    let Some(access) = field_access else {
        return false;
    };
    if access.is_superuser {
        return true;
    }
    if resource_read_denied(access, resource_key) {
        return false;
    }
    if resource_key == "expense-allocations" {
        return has_resource_read_permission(Some(access), "expenses");
    }
    if permission_allowed(access, resource_key, "read") {
        return true;
    }
    let Some(resource) = registry_get(resource_key) else {
        return false;
    };
    if resource_module(resource_key)
        .is_some_and(|module| has_module_permission(access, module, "read"))
    {
        return true;
    }

    access.role_permissions.iter().any(|permission| {
        let Some((configured_resource, action)) = permission.rsplit_once(':') else {
            return false;
        };
        if action != "read" && action != "*" {
            return false;
        }
        field_resource_matches(configured_resource, resource_key)
            || resource.aliases.iter().any(|alias| {
                alias == configured_resource
                    || alias.replace('-', "_") == configured_resource.replace('-', "_")
            })
    })
}

/// Check a field on a dedicated detail route using the same applicable field
/// rules as the canonical SQL projection. Default list columns are a transport
/// projection, not an implicit denial of every omitted detail field.
pub fn has_resource_field_read_permission(
    field_access: Option<&FieldAccessContext>,
    resource_key: &str,
    field: &str,
) -> bool {
    if !has_resource_read_permission(field_access, resource_key) {
        return false;
    }
    has_resource_field_projection_permission(field_access, resource_key, field)
}

/// Check field projection after a dedicated owner has established narrower
/// read authority, such as an exact import receipt for an authorized ERP row.
/// This supplies no resource or row authority by itself.
pub fn has_resource_field_projection_permission(
    field_access: Option<&FieldAccessContext>,
    resource_key: &str,
    field: &str,
) -> bool {
    let Some(access) = field_access else {
        return false;
    };
    if access.is_superuser
        || access
            .role_permissions
            .iter()
            .any(|permission| permission == "*:*")
    {
        return true;
    }
    let has_explicit_projection = access.field_permissions.iter().any(|rule| {
        rule.action.eq_ignore_ascii_case("read")
            && field_permission_applies(rule, access)
            && field_resource_matches(&rule.resource, resource_key)
            && !rule.allowed_fields.is_empty()
            && assert_safe_sql_identifiers(&rule.allowed_fields).is_ok()
    });
    if !has_explicit_projection {
        return true;
    }
    resolve_read_columns(resource_key, Some(access)).is_ok_and(|columns| {
        columns.is_none_or(|columns| columns.iter().any(|column| column == field))
    })
}

/// `None` = full row access; `Some(cols)` = explicit snake_case columns.
pub(crate) fn resolve_read_columns(
    resource_key: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<Option<Vec<String>>, String> {
    let Some(field_access) = field_access else {
        return Ok(None);
    };
    if field_access.is_superuser {
        return Ok(None);
    }
    if field_access.role_permissions.iter().any(|p| p == "*:*") {
        return Ok(None);
    }
    let Some(reg) = registry_get(resource_key) else {
        return Err(format!("unknown resource key: {resource_key}"));
    };

    let mut field_batches: Vec<Vec<String>> = Vec::new();

    for rule in &field_access.field_permissions {
        let action = rule.action.to_ascii_lowercase();
        if action != "read" {
            continue;
        }
        if !field_permission_applies(rule, field_access) {
            continue;
        }
        if !field_resource_matches(&rule.resource, resource_key) {
            continue;
        }
        if rule.allowed_fields.is_empty() {
            continue;
        }
        if let Ok(safe) = assert_safe_sql_identifiers(&rule.allowed_fields) {
            field_batches.push(safe);
        }
    }

    if !field_batches.is_empty() {
        let mut merged: Vec<String> = reg.mandatory.clone();
        merged.extend(field_batches.into_iter().flatten());
        let merged = unique_preserve_order(&merged);
        return Ok(Some(assert_safe_sql_identifiers(&merged)?));
    }

    let mut cols = reg.mandatory.clone();
    cols.extend_from_slice(&reg.default_restricted);
    Ok(Some(assert_safe_sql_identifiers(&cols)?))
}

const HR_EMPLOYEE_SENSITIVE: &[&str] = &[
    "gender",
    "birthday",
    "marital",
    "emergency_contact",
    "emergency_phone",
    "barcode",
];
const HR_EMPLOYEE_PIN: &str = "pin";
const HR_CONTRACT_COMP: &[&str] = &["wage"];
const HR_PAYSLIP_COMP: &[&str] = &["basic_wage", "gross_wage", "net_wage"];
const HR_STATUTORY_ID_VALUE: &str = "value";

pub fn has_hr_permission(
    field_access: Option<&FieldAccessContext>,
    resource: &str,
    action: &str,
) -> bool {
    let Some(fa) = field_access else {
        return false;
    };
    if fa.is_superuser {
        return true;
    }
    if resource_action_denied(fa, resource, action) {
        return false;
    }
    if permission_allowed(fa, resource, action) {
        return true;
    }
    if action == "read"
        && resource_module(resource).is_some_and(|module| has_module_permission(fa, module, "read"))
    {
        return true;
    }
    if resource_module(resource).is_some_and(|module| has_module_permission(fa, module, "*")) {
        return true;
    }
    let perm = format!("{resource}:{action}");
    let wildcard = format!("{resource}:*");
    fa.role_permissions
        .iter()
        .any(|p| p == "*:*" || p == &perm || p == &wildcard)
}

/// Strip `pin` from broad feeds; gate wages behind `view_comp`; sensitive PII behind purpose/resource.
pub fn apply_hr_field_policy(
    resource_key: &str,
    cols: Vec<String>,
    field_access: Option<&FieldAccessContext>,
) -> Result<Vec<String>, String> {
    let Some(fa) = field_access else {
        let mut cols = strip_hr_pin(cols);
        if resource_key == "hr-statutory-ids" {
            cols.retain(|c| c != HR_STATUTORY_ID_VALUE);
        }
        return Ok(cols);
    };
    if fa.is_superuser || fa.role_permissions.iter().any(|p| p == "*:*") {
        return Ok(cols);
    }

    let mut out: Vec<String> = cols.into_iter().filter(|c| c != HR_EMPLOYEE_PIN).collect();

    if resource_key == "employees" {
        out.retain(|c| !HR_EMPLOYEE_SENSITIVE.contains(&c.as_str()));
    }

    if resource_key == "my-employee" {
        if has_hr_permission(Some(fa), "hr_employee", "view_pii") {
            out.extend(HR_EMPLOYEE_SENSITIVE.iter().map(|s| (*s).to_string()));
            out.push(HR_EMPLOYEE_PIN.to_string());
        }
    }

    if resource_key == "direct-reports" {
        out.retain(|c| !HR_EMPLOYEE_SENSITIVE.contains(&c.as_str()));
    }

    if resource_key == "contracts" && has_hr_permission(Some(fa), "hr_contract", "view_comp") {
        out.extend(HR_CONTRACT_COMP.iter().map(|s| (*s).to_string()));
    } else if resource_key == "contracts" {
        out.retain(|c| !HR_CONTRACT_COMP.contains(&c.as_str()));
    }

    if resource_key == "payslips" && has_hr_permission(Some(fa), "hr_payroll", "view_comp") {
        out.extend(HR_PAYSLIP_COMP.iter().map(|s| (*s).to_string()));
    } else if resource_key == "payslips" {
        out.retain(|c| !HR_PAYSLIP_COMP.contains(&c.as_str()));
    }

    if resource_key == "hr-statutory-ids"
        && has_hr_permission(Some(fa), "hr_employee", "view_statutory_id")
    {
        // A purpose grant must not widen an explicit field selection.
        let has_field_selection = fa.field_permissions.iter().any(|rule| {
            rule.action.eq_ignore_ascii_case("read")
                && field_permission_applies(rule, fa)
                && field_resource_matches(&rule.resource, resource_key)
                && !rule.allowed_fields.is_empty()
                && assert_safe_sql_identifiers(&rule.allowed_fields).is_ok()
        });
        if !has_field_selection || out.iter().any(|c| c == HR_STATUTORY_ID_VALUE) {
            out.push(HR_STATUTORY_ID_VALUE.to_string());
        }
    } else if resource_key == "hr-statutory-ids" {
        out.retain(|c| c != HR_STATUTORY_ID_VALUE);
    }

    Ok(unique_preserve_order(&out))
}

fn strip_hr_pin(cols: Vec<String>) -> Vec<String> {
    cols.into_iter().filter(|c| c != HR_EMPLOYEE_PIN).collect()
}

pub fn purpose_for_hr_resource(resource_key: &str) -> &'static str {
    match resource_key {
        "my-employee" => "hr_self",
        "direct-reports" => "hr_manager",
        _ => "hr_admin",
    }
}

pub fn hr_fields_require_read_audit(resource_key: &str, fields: &[String]) -> bool {
    let set: std::collections::HashSet<&str> = fields.iter().map(String::as_str).collect();
    if set.contains(HR_EMPLOYEE_PIN) {
        return true;
    }
    if HR_EMPLOYEE_SENSITIVE.iter().any(|c| set.contains(*c)) {
        return true;
    }
    if resource_key == "contracts" && HR_CONTRACT_COMP.iter().any(|c| set.contains(*c)) {
        return true;
    }
    if resource_key == "payslips" && HR_PAYSLIP_COMP.iter().any(|c| set.contains(*c)) {
        return true;
    }
    if resource_key == "hr-statutory-ids" && set.contains(HR_STATUTORY_ID_VALUE) {
        return true;
    }
    false
}

pub fn is_hr_pii_resource(resource_key: &str) -> bool {
    matches!(
        resource_key,
        "employees"
            | "my-employee"
            | "direct-reports"
            | "contracts"
            | "payslips"
            | "employee-documents"
            | "hr-statutory-ids"
    )
}

pub fn resolve_http_sql_columns(
    resource_key: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<Vec<String>, String> {
    // This private projection requires participant and live evidence checks
    // even for privileged clients. Generic list, export and search cannot select it.
    if matches!(resource_key, "formalities" | "formal_occurrence") {
        return Err("Use the scoped formalities reader".into());
    }
    let restricted = resolve_read_columns(resource_key, field_access)?;
    let reg =
        registry_get(resource_key).ok_or_else(|| format!("unknown resource: {resource_key}"))?;
    let cols = if let Some(cols) = restricted {
        cols
    } else {
        let mut merged = reg.mandatory.clone();
        merged.extend_from_slice(&reg.default_restricted);
        assert_safe_sql_identifiers(&unique_preserve_order(&merged))?
    };
    let mut cols = apply_hr_field_policy(resource_key, cols, field_access)?;
    // The v0.3.4 registry projection predates the landed-cost lifecycle UI.
    // State is a non-sensitive operational field required for action gating
    // and authoritative lifecycle reads.
    if resource_key == "landed-costs" && !cols.iter().any(|column| column == "state") {
        cols.push("state".to_string());
    }
    // The first-sale workspace needs these fields to establish whether a
    // stock destination is required and whether the company has an active one.
    let delivery_field = match resource_key {
        "sale-orders" => Some("is_dropship"),
        "stock-locations" => Some("active"),
        _ => None,
    };
    if let Some(field) = delivery_field {
        if !cols.iter().any(|column| column == field)
            && field_access.is_none_or(|access| {
                has_resource_field_projection_permission(Some(access), resource_key, field)
            })
        {
            cols.push(field.into());
        }
    }
    if let Some((_, _, operational_fields)) = OPERATIONAL_PROJECTIONS
        .iter()
        .find(|(resource, _, _)| *resource == resource_key)
    {
        for &field in *operational_fields {
            if !cols.iter().any(|column| column == field)
                && field_access.is_none_or(|access| {
                    has_resource_field_projection_permission(Some(access), resource_key, field)
                })
            {
                cols.push(field.into());
            }
        }
    }
    // `company_id` is an authorization scope column, not an optional business
    // field. Keep it in custom projections whenever the canonical default
    // projection exposes it so api-server post-filters can verify SQL scope.
    let company_id_is_scope_metadata = reg
        .mandatory
        .iter()
        .chain(reg.default_restricted.iter())
        .any(|column| column == "company_id");
    if company_id_is_scope_metadata && !cols.iter().any(|column| column == "company_id") {
        cols.push("company_id".to_string());
    }
    if matches!(
        resource_key,
        "iot-actions"
            | "iot-alerts"
            | "iot-devices"
            | "iot-hubs"
            | "iot-pairing-tokens"
            | "iot-telemetry"
            | "iot-thresholds"
    ) && !cols.iter().any(|column| column == "company_id")
    {
        cols.push("company_id".to_string());
    }
    assert_safe_sql_identifiers(&filter_http_sql_unsafe_columns(&cols, Some(resource_key)))
}

pub fn select_org_scoped_sql(
    resource_key: &str,
    table: &str,
    organization_id: u64,
    field_access: Option<&FieldAccessContext>,
    extra_where: &str,
    order_by: &str,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns(resource_key, field_access)?;
    let col_part = cols.join(", ");
    let where_clause = format!("organization_id = {organization_id}{extra_where}");
    Ok(format!(
        "SELECT {col_part} FROM {table} WHERE {where_clause}{order_by}"
    ))
}

pub fn select_company_scoped_sql(
    resource_key: &str,
    table: &str,
    company_id: u64,
    field_access: Option<&FieldAccessContext>,
    extra_where: &str,
    order_by: &str,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns(resource_key, field_access)?;
    let col_part = cols.join(", ");
    let where_clause = format!("company_id = {company_id}{extra_where}");
    Ok(format!(
        "SELECT {col_part} FROM {table} WHERE {where_clause}{order_by}"
    ))
}

/// Scope by both `organization_id` and `company_id`. Use for tables that carry
/// both fields and where company-private rows must never be visible across
/// company boundaries within the same organization.
pub fn select_org_and_company_scoped_sql(
    resource_key: &str,
    table: &str,
    organization_id: u64,
    company_id: u64,
    field_access: Option<&FieldAccessContext>,
    extra_where: &str,
    order_by: &str,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns(resource_key, field_access)?;
    let col_part = cols.join(", ");
    let where_clause =
        format!("organization_id = {organization_id} AND company_id = {company_id}{extra_where}");
    Ok(format!(
        "SELECT {col_part} FROM {table} WHERE {where_clause}{order_by}"
    ))
}

pub fn select_roles_active_sql(
    field_access: Option<&FieldAccessContext>,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns("roles", field_access)?;
    let col_part = cols.join(", ");
    Ok(format!(
        "SELECT {col_part} FROM role WHERE is_active = true"
    ))
}

/// SpacetimeDB HTTP SQL: `Identity` must be `0x` + 64 hex, not a quoted UUID/string.
pub fn identity_sql_literal(hex64: &str) -> Result<String, String> {
    let s = hex64.trim();
    let s = s.strip_prefix("0x").unwrap_or(s);
    let s = s.strip_prefix("0X").unwrap_or(s);
    if s.len() != 64 || !s.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "invalid SpacetimeDB identity hex (expected 64 hex digits, got len {})",
            s.len()
        ));
    }
    Ok(format!("0x{}", s.to_ascii_lowercase()))
}

pub fn select_user_profile_by_identity_sql(
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<String, String> {
    let mut cols = resolve_http_sql_columns("user-profile", field_access)?;
    // Internal authority reads must also carry the server-owned operator lease.
    // Explicit field policies continue to control ordinary profile responses.
    if field_access.is_none() && !cols.iter().any(|column| column == "metadata") {
        cols.push("metadata".to_string());
    }
    let col_part = cols.join(", ");
    let id = identity_sql_literal(identity_hex)?;
    Ok(format!(
        "SELECT {col_part} FROM user_profile WHERE identity = {id} LIMIT 1"
    ))
}

pub fn select_user_profile_for_organization_sql(
    identity_hex: &str,
    organization_id: u64,
    field_access: Option<&FieldAccessContext>,
) -> Result<String, String> {
    let mut cols = resolve_http_sql_columns("user-profile", field_access)?;
    // Internal authority reads must also carry the server-owned operator lease.
    // Explicit field policies continue to control ordinary profile responses.
    if field_access.is_none() && !cols.iter().any(|column| column == "metadata") {
        cols.push("metadata".to_string());
    }
    let col_part = cols.join(", ");
    let id = identity_sql_literal(identity_hex)?;
    Ok(format!(
        "SELECT {col_part} FROM user_profile WHERE identity = {id} AND organization_id = {organization_id} LIMIT 1"
    ))
}

pub fn select_user_role_assignments_for_identity_sql(
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns("user-roles", field_access)?;
    let col_part = cols.join(", ");
    let id = identity_sql_literal(identity_hex)?;
    Ok(format!(
        "SELECT {col_part} FROM user_role_assignment WHERE user_identity = {id} AND is_active = true"
    ))
}

pub fn select_user_organization_for_identity_sql(
    identity_hex: &str,
    field_access: Option<&FieldAccessContext>,
) -> Result<String, String> {
    let cols = resolve_http_sql_columns("user-organization", field_access)?;
    let col_part = cols.join(", ");
    let id = identity_sql_literal(identity_hex)?;
    Ok(format!(
        "SELECT {col_part} FROM user_organization WHERE user_identity = {id} AND is_active = true"
    ))
}

pub fn select_field_permissions_for_org_sql(organization_id: u64) -> Result<String, String> {
    Ok(format!(
        "SELECT id, organization_id, subject, role_id, resource, action, allowed_fields, created_by, created_at FROM field_permission WHERE organization_id = {organization_id}"
    ))
}

/// Build `col = id1 OR col = id2` — SpacetimeDB SQL does not support `IN (...)`.
pub fn company_ids_equality_or_clause(column: &str, ids: &[u64]) -> Result<String, String> {
    assert_safe_sql_identifiers(&[column.to_string()])?;
    if ids.is_empty() {
        return Err("company_ids_equality_or_clause: empty ids".into());
    }
    Ok(ids
        .iter()
        .map(|id| format!("{column} = {id}"))
        .collect::<Vec<_>>()
        .join(" OR "))
}

/// Match rows where either `col_a` or `col_b` equals one of the company ids.
pub fn company_ids_dual_field_or_clause(
    col_a: &str,
    col_b: &str,
    ids: &[u64],
) -> Result<String, String> {
    let a = company_ids_equality_or_clause(col_a, ids)?;
    let b = company_ids_equality_or_clause(col_b, ids)?;
    Ok(format!("({a}) OR ({b})"))
}

/// Column list for a generated row type name (see `stdb-generated-sql-columns.json`).
pub fn sql_column_list_for_generated_type(type_name: &str) -> Result<Vec<String>, String> {
    let from_schema = STDB_GENERATED_SQL_COLUMNS
        .get(type_name)
        .filter(|v| !v.is_empty());
    let Some(from_schema) = from_schema else {
        return Err(format!(
            "sql_column_list_for_generated_type: unknown type \"{type_name}\""
        ));
    };
    assert_safe_sql_identifiers(from_schema)
}

#[cfg(test)]
#[path = "field_policy_tests.rs"]
mod tests;
