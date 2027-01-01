use super::*;

#[test]
fn detail_field_access_honors_applicable_projection_without_confusing_list_defaults() {
    let mut access = FieldAccessContext {
        role_id: 7,
        role_permissions: vec!["knowledge_article:read".into()],
        ..Default::default()
    };
    assert!(has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "body"
    ));
    access.field_permissions.push(FieldPermissionLike {
        id: None,
        organization_id: None,
        role_id: Some(7),
        resource: "knowledge_article".into(),
        action: "read".into(),
        allowed_fields: vec!["name".into()],
        subject_user_hex: None,
        subject_role_id: None,
    });
    assert!(!has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "body"
    ));
    assert!(has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "name"
    ));
    access.field_permissions[0]
        .allowed_fields
        .push("body".into());
    assert!(has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "body"
    ));
    access.field_permissions[0].allowed_fields = vec!["name".into()];
    access.field_permissions[0].role_id = Some(99);
    assert!(has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "body"
    ));
    access.role_permissions.clear();
    assert!(!has_resource_field_read_permission(
        Some(&access),
        "knowledge-articles",
        "body"
    ));
}

#[test]
fn explicit_denies_override_wildcard_reads_and_writes() {
    let mut access = field_access(&["*:*"]);
    access.org_permissions = vec![ActionPermission {
        resource: "sale_order".into(),
        action: "read".into(),
        allow: false,
    }];
    assert!(!has_resource_read_permission(Some(&access), "sale-orders"));
    access.org_permissions[0].action = "write".into();
    assert!(!permission_allowed(&access, "sale_order", "update"));
    assert!(permission_allowed(&access, "sale_order", "create"));
    access.is_superuser = true;
    assert!(permission_allowed(&access, "sale_order", "update"));
}

#[test]
fn additive_role_field_grants_apply_without_changing_primary_role() {
    let mut access = field_access(&["contact:read"]);
    access.role_ids = vec![access.role_id, 42];
    let mut rule = FieldPermissionLike {
        id: None,
        organization_id: Some(access.organization_id),
        role_id: Some(42),
        resource: "contacts".into(),
        action: "read".into(),
        allowed_fields: vec!["name".into()],
        subject_user_hex: None,
        subject_role_id: Some(42),
    };
    assert!(field_permission_applies(&rule, &access));
    rule.subject_role_id = Some(99);
    rule.role_id = Some(99);
    assert!(!field_permission_applies(&rule, &access));
}

fn field_access(permissions: &[&str]) -> FieldAccessContext {
    FieldAccessContext {
        organization_id: 7,
        role_id: 9,
        role_name: "member".into(),
        is_superuser: false,
        role_permissions: permissions
            .iter()
            .map(|value| (*value).to_string())
            .collect(),
        identity_hex: "actor".into(),
        field_permissions: Vec::new(),
        role_ids: Vec::new(),
        org_permissions: Vec::new(),
    }
}

#[test]
fn activity_http_projection_supports_personal_work_without_overriding_field_rules() {
    let mut access = field_access(&["activity:read"]);
    for context in [None, Some(&access)] {
        let columns = resolve_http_sql_columns("activities", context).unwrap();
        for field in [
            "user_id",
            "assigned_to",
            "res_model",
            "res_id",
            "deleted_at",
        ] {
            assert!(
                columns.iter().any(|column| column == field),
                "missing {field}"
            );
        }
        assert!(!columns.iter().any(|column| column == "note"));
    }
    access.field_permissions.push(FieldPermissionLike {
        id: None,
        organization_id: Some(access.organization_id),
        role_id: Some(access.role_id),
        resource: "activities".into(),
        action: "read".into(),
        allowed_fields: vec!["summary".into()],
        subject_user_hex: None,
        subject_role_id: None,
    });
    assert_eq!(
        resolve_http_sql_columns("activities", Some(&access)).unwrap(),
        vec!["id", "organization_id", "summary"]
    );
}

#[test]
fn payroll_read_uses_the_declared_payslip_alias_and_still_honors_denies() {
    for resource in ["payslips", "payslips-to-export"] {
        let mut access = field_access(&["hr_payroll:read"]);
        assert!(has_resource_read_permission(Some(&access), resource));
        access.org_permissions.push(ActionPermission {
            resource: "hr_payslip".into(),
            action: "read".into(),
            allow: false,
        });
        assert!(!has_resource_read_permission(Some(&access), resource));
        let access = field_access(&["hr_payroll:confirm"]);
        assert!(!has_resource_read_permission(Some(&access), resource));
    }
}

fn select_fields(access: &mut FieldAccessContext, resource: &str, fields: &[&str]) {
    access.field_permissions.push(FieldPermissionLike {
        id: Some(1),
        organization_id: Some(access.organization_id),
        role_id: Some(access.role_id),
        resource: resource.to_string(),
        action: "read".to_string(),
        allowed_fields: fields.iter().map(|field| (*field).to_string()).collect(),
        subject_user_hex: None,
        subject_role_id: Some(access.role_id),
    });
}

#[test]
fn operational_projections_use_generated_columns_and_respect_masks() {
    let operator = field_access(&[
        "module:pos:read",
        "module:hr:read",
        "module:projects:read",
        "module:manufacturing:read",
        "module:inventory:read",
        "module:purchasing:read",
        "module:sales:read",
        "module:accounting:read",
        "module:proposals:read",
        "module:reports:read",
        "dashboard:read",
        "activity:read",
    ]);
    let mut seen = std::collections::HashSet::new();
    for &(resource, row_type, fields) in OPERATIONAL_PROJECTIONS {
        assert!(seen.insert(resource), "duplicate projection for {resource}");
        let columns = resolve_http_sql_columns(resource, Some(&operator)).unwrap();
        let generated = sql_column_list_for_generated_type(row_type).unwrap();
        let mut masked = operator.clone();
        select_fields(&mut masked, resource, &["name"]);
        let masked_columns = resolve_http_sql_columns(resource, Some(&masked)).unwrap();
        for &field in fields {
            assert!(
                generated.iter().any(|column| column == field),
                "unknown {resource}.{field}"
            );
            assert!(
                columns.iter().any(|column| column == field),
                "missing {resource}.{field}"
            );
            assert!(
                !masked_columns.iter().any(|column| column == field),
                "mask exposed {resource}.{field}"
            );
        }
    }
}

#[test]
fn availability_reads_include_the_dated_stock_inputs_for_an_inventory_operator() {
    let operator = field_access(&["module:inventory:read"]);
    for (resource, required) in [
        ("warehouses", &["wh_qc_stock_loc_id", "resupply_wh_ids"][..]),
        ("stock-locations", &["usage", "scrap_location", "active"]),
        (
            "stock-cycle-counts",
            &[
                "name",
                "state",
                "location_id",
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
            "stock-quants",
            &[
                "quantity",
                "reserved_quantity",
                "available_quantity",
                "product_variant_id",
                "owner_id",
                "is_outdated",
                "lot_id",
            ],
        ),
        (
            "stock-moves",
            &[
                "product_uom",
                "product_uom_qty",
                "quantity_done",
                "date_expected",
                "product_variant_id",
                "owner_id",
                "lot_id",
                "is_done",
                "is_blocked",
                "purchase_line_id",
                "picking_id",
            ],
        ),
        (
            "stock-pickings",
            &["state", "sale_id", "picking_code", "scheduled_date"],
        ),
        (
            "stock-production-lots",
            &[
                "product_variant_id",
                "is_locked",
                "owner_id",
                "is_scrap",
                "expiration_date",
                "removal_date",
            ],
        ),
    ] {
        let columns = resolve_http_sql_columns(resource, Some(&operator)).unwrap();
        for field in ["id", "organization_id", "company_id"]
            .into_iter()
            .chain(required.iter().copied())
        {
            assert!(
                columns.iter().any(|column| column == field),
                "missing {resource}.{field} in {columns:?}"
            );
        }
    }
}

#[test]
fn component_preview_can_read_exact_material_and_stock_identities() {
    let operator = field_access(&["module:manufacturing:read", "module:inventory:read"]);
    for (resource, required) in [
        (
            "mrp-productions",
            &[
                "product_id",
                "product_uom_id",
                "product_qty",
                "location_src_id",
                "bom_id",
                "move_raw_ids",
                "move_raw_count",
                "reservation_state",
            ][..],
        ),
        (
            "mrp-boms",
            &[
                "product_id",
                "product_qty",
                "product_uom_id",
                "bom_line_ids",
            ],
        ),
        (
            "mrp-bom-lines",
            &["bom_id", "product_id", "product_qty", "product_uom_id"],
        ),
        ("products", &["uom_id", "tracking", "active"]),
        (
            "stock-quants",
            &[
                "location_id",
                "product_id",
                "lot_id",
                "owner_id",
                "package_id",
                "quantity",
                "available_quantity",
                "is_outdated",
            ],
        ),
    ] {
        let columns = resolve_http_sql_columns(resource, Some(&operator)).unwrap();
        for field in required {
            assert!(
                columns.iter().any(|column| column == field),
                "missing {resource}.{field} in {columns:?}"
            );
        }
    }
}

#[test]
fn pass12_statement_projections_include_schema_backed_mapper_fields() {
    let restricted = field_access(&["financial_report:read"]);
    let mut superuser = field_access(&[]);
    superuser.is_superuser = true;
    let wildcard = field_access(&["*:*"]);
    for resource in [
        "profit-loss-lines",
        "balance-sheet-lines",
        "cash-flow-lines",
    ] {
        for access in [None, Some(&restricted), Some(&superuser), Some(&wildcard)] {
            let cols = resolve_http_sql_columns(resource, access).expect("statement columns");
            for field in [
                "id",
                "organization_id",
                "company_id",
                "report_id",
                "sequence",
                "name",
                "line_type",
                "parent_id",
                "level",
                "is_leaf",
                "amount",
                "comparison_amount",
                "variance",
                "variance_percentage",
                "currency_id",
            ] {
                assert!(
                    cols.iter().any(|col| col == field),
                    "{resource}: missing {field}"
                );
            }
            assert_eq!(cols.len(), cols.iter().collect::<HashSet<_>>().len());
            assert!(!cols.iter().any(|col| col == "metadata"));
            assert_eq!(
                cols.iter().any(|col| col == "account_id"),
                resource != "cash-flow-lines"
            );
        }
    }
}

#[test]
fn pass12_statement_field_selections_keep_scope_without_widening_display_fields() {
    for resource in [
        "profit-loss-lines",
        "balance-sheet-lines",
        "cash-flow-lines",
    ] {
        let mut access = field_access(&["financial_report:read"]);
        select_fields(&mut access, resource, &["name"]);
        let cols = resolve_http_sql_columns(resource, Some(&access)).expect("selected columns");
        let expected: HashSet<&str> = ["id", "organization_id", "company_id", "report_id", "name"]
            .into_iter()
            .collect();
        assert_eq!(
            cols.iter().map(String::as_str).collect::<HashSet<_>>(),
            expected,
            "{resource}"
        );
    }
}

#[test]
fn pass12_product_attribute_values_are_opted_in_not_forced_into_field_selections() {
    let restricted = field_access(&["product:read"]);
    let mut superuser = field_access(&[]);
    superuser.is_superuser = true;
    for access in [None, Some(&restricted), Some(&superuser)] {
        let cols =
            resolve_http_sql_columns("product-attribute-lines", access).expect("attribute columns");
        assert!(cols.iter().any(|col| col == "value_ids"));
    }
    let mut access = restricted;
    select_fields(&mut access, "product-attribute-lines", &["attribute_id"]);
    let cols = resolve_http_sql_columns("product-attribute-lines", Some(&access)).unwrap();
    assert!(!cols.iter().any(|col| col == "value_ids"));
    access.field_permissions.clear();
    select_fields(
        &mut access,
        "product-attribute-lines",
        &["value_ids", "metadata", "tag_ids"],
    );
    let cols = resolve_http_sql_columns("product-attribute-lines", Some(&access)).unwrap();
    assert!(cols.iter().any(|col| col == "value_ids"));
    assert!(!cols.iter().any(|col| col == "metadata" || col == "tag_ids"));
    assert!(
        filter_http_sql_unsafe_columns(&["value_ids".to_string()], Some("products")).is_empty()
    );
}

#[test]
fn pass12_child_field_selections_preserve_only_required_scope_and_selected_fields() {
    for (resource, scope, selected, masked) in [
        (
            "bank-statement-import-lines",
            &["import_id"][..],
            "reference",
            "amount",
        ),
        (
            "tax-deadline-reminders",
            &["tax_deadline_id"][..],
            "status",
            "user_id",
        ),
        (
            "consolidation-company-rates",
            &["company_id"][..],
            "rate_type",
            "exchange_rate",
        ),
        (
            "hr-leave-allocations",
            &["company_id", "employee_id"][..],
            "period_year",
            "allocated_days",
        ),
        (
            "hr-offboarding-checklists",
            &["company_id", "employee_id"][..],
            "status",
            "assets_notes",
        ),
        (
            "hr-statutory-ids",
            &["company_id", "employee_id"][..],
            "id_kind",
            "value",
        ),
        (
            "document-versions",
            &["document_id"][..],
            "version_number",
            "url",
        ),
        (
            "document-external-refs",
            &["document_id"][..],
            "provider",
            "external_id",
        ),
        (
            "document-legal-holds",
            &["document_id"][..],
            "is_active",
            "reason",
        ),
        (
            "document-signature-requests",
            &["company_id", "document_id"][..],
            "status",
            "external_envelope_id",
        ),
    ] {
        let mut access = field_access(&[&format!("{resource}:read")]);
        select_fields(&mut access, resource, &[selected]);
        let cols = resolve_http_sql_columns(resource, Some(&access)).expect("child columns");
        let expected: HashSet<&str> = ["id", "organization_id", selected]
            .into_iter()
            .chain(scope.iter().copied())
            .collect();
        assert_eq!(
            cols.iter().map(String::as_str).collect::<HashSet<_>>(),
            expected,
            "{resource}"
        );
        assert!(
            !cols.iter().any(|col| col == masked),
            "{resource}: exposed {masked}"
        );
    }
}

#[test]
fn pass12_accounting_child_defaults_include_mapper_fields_and_real_parent_scope() {
    let mut superuser = field_access(&[]);
    superuser.is_superuser = true;
    let restricted = field_access(&["module:accounting:read"]);
    for access in [None, Some(&restricted), Some(&superuser)] {
        for (resource, fields) in [
            (
                "bank-statement-import-lines",
                &[
                    "import_id",
                    "row_number",
                    "date",
                    "amount",
                    "reference",
                    "description",
                    "validation_error",
                    "created_statement_line_id",
                ][..],
            ),
            (
                "tax-deadline-reminders",
                &[
                    "tax_deadline_id",
                    "reminder_date",
                    "days_before_deadline",
                    "notification_type",
                    "status",
                    "sent_at",
                    "acknowledged_at",
                ][..],
            ),
            (
                "consolidation-company-rates",
                &[
                    "company_id",
                    "period_id",
                    "currency_id",
                    "exchange_rate",
                    "rate_type",
                    "effective_date",
                ][..],
            ),
        ] {
            let cols =
                resolve_http_sql_columns(resource, access).expect("accounting child columns");
            for field in fields {
                assert!(
                    cols.iter().any(|col| col == *field),
                    "{resource}: missing {field}"
                );
            }
            if resource != "consolidation-company-rates" {
                assert!(
                    !cols.iter().any(|col| col == "company_id"),
                    "{resource} has parent-derived company scope"
                );
            }
        }
    }
}

#[test]
fn statutory_id_value_requires_sensitive_permission_and_respects_field_selection() {
    let resource = "hr-statutory-ids";
    for permissions in [
        &["hr_employee:read"][..],
        &["module:hr:read"][..],
        &["hr_employee:view_pii"][..],
        &["hr_employee:update"][..],
    ] {
        let mut access = field_access(permissions);
        select_fields(&mut access, resource, &["id_kind", "value"]);
        let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
        assert!(!cols.iter().any(|col| col == "value"));
        assert!(!hr_fields_require_read_audit(resource, &cols));
    }
    let mut access = field_access(&["hr_employee:read", "hr_employee:view_statutory_id"]);
    let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
    assert!(cols.iter().any(|col| col == "value"));
    assert!(is_hr_pii_resource(resource));
    assert!(hr_fields_require_read_audit(resource, &cols));
    select_fields(&mut access, resource, &["id_kind"]);
    let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
    assert!(!cols.iter().any(|col| col == "value"));
    access.field_permissions.clear();
    select_fields(&mut access, resource, &["value"]);
    let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
    assert_eq!(cols.iter().filter(|col| *col == "value").count(), 1);
    assert!(hr_fields_require_read_audit(resource, &cols));
}

#[test]
fn statutory_id_audit_tracks_authorized_disclosure_not_metadata_or_unrelated_values() {
    let resource = "hr-statutory-ids";
    let input = vec!["id_kind".to_string(), "value".to_string()];
    let cols = apply_hr_field_policy(resource, input.clone(), None).unwrap();
    assert_eq!(cols, vec!["id_kind".to_string()]);
    assert!(!hr_fields_require_read_audit(resource, &cols));
    let mut superuser = field_access(&[]);
    superuser.is_superuser = true;
    for access in [&superuser, &field_access(&["*:*"])] {
        let cols = apply_hr_field_policy(resource, input.clone(), Some(access)).unwrap();
        assert!(cols.iter().any(|col| col == "value"));
        assert!(hr_fields_require_read_audit(resource, &cols));
    }
    assert!(!hr_fields_require_read_audit(
        "products",
        &["value".to_string()]
    ));
}

#[test]
fn sensitive_hr_field_selections_cannot_bypass_existing_pii_and_compensation_denials() {
    let mut access = field_access(&["module:hr:read"]);
    for (resource, fields) in [
        (
            "employees",
            &["gender", "birthday", "emergency_phone", "pin"][..],
        ),
        ("contracts", &["wage"][..]),
        ("payslips", &["basic_wage", "gross_wage", "net_wage"][..]),
    ] {
        access.field_permissions.clear();
        select_fields(&mut access, resource, fields);
        let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
        assert!(fields
            .iter()
            .all(|field| !cols.iter().any(|col| col == *field)));
        assert!(!hr_fields_require_read_audit(resource, &cols));
        assert!(hr_fields_require_read_audit(
            resource,
            &fields
                .iter()
                .map(|field| (*field).to_string())
                .collect::<Vec<_>>()
        ));
    }
}

#[test]
fn user_profile_authority_query_is_scoped_to_identity_and_organization() {
    let identity = "ab".repeat(32);
    let sql = select_user_profile_for_organization_sql(&identity, 42, None)
        .expect("organization-scoped profile SQL");

    assert!(sql.contains(&format!("identity = 0x{identity}")));
    assert!(sql.contains("organization_id = 42"));
    assert!(
        sql.contains("metadata"),
        "authority reads must include the operator expiry lease"
    );
    assert!(sql.ends_with("LIMIT 1"));
}

#[test]
fn resource_read_permission_accepts_alias_and_wildcards() {
    assert!(has_resource_read_permission(
        Some(&field_access(&["sale_order:read"])),
        "sale-orders"
    ));
    assert!(has_resource_read_permission(
        Some(&field_access(&["contacts:*"])),
        "contacts"
    ));
    assert!(has_resource_read_permission(
        Some(&field_access(&["*:*"])),
        "products"
    ));
}

#[test]
fn resource_read_permission_accepts_canonical_module_grants() {
    assert!(has_resource_read_permission(
        Some(&field_access(&["module:iot:read"])),
        "iot-hubs"
    ));
    assert!(has_resource_read_permission(
        Some(&field_access(&["module:iot:*"])),
        "iot-devices"
    ));
    assert!(has_resource_read_permission(
        Some(&field_access(&["module:hr:read"])),
        "employees"
    ));
    assert!(!has_resource_read_permission(
        Some(&field_access(&["module:hr:read"])),
        "iot-hubs"
    ));
}

#[test]
fn hr_module_read_grant_is_read_only_but_wildcard_covers_hr_actions() {
    let read = field_access(&["module:hr:read"]);
    assert!(has_hr_permission(Some(&read), "hr_employee", "read"));
    assert!(!has_hr_permission(Some(&read), "hr_employee", "create"));

    let wildcard = field_access(&["module:hr:*"]);
    assert!(has_hr_permission(Some(&wildcard), "hr_employee", "create"));
}

#[test]
fn resource_read_permission_fails_closed() {
    assert!(!has_resource_read_permission(None, "contacts"));
    assert!(!has_resource_read_permission(
        Some(&field_access(&["contacts:write"])),
        "contacts"
    ));
    assert!(!has_resource_read_permission(
        Some(&field_access(&["contacts:read"])),
        "unknown-resource"
    ));
}

#[test]
fn resolve_http_sql_columns_includes_deleted_at_for_leads() {
    let cols = resolve_http_sql_columns("leads", None).expect("leads columns");
    assert!(
        cols.iter().any(|c| c == "deleted_at"),
        "expected deleted_at in leads projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_includes_deleted_at_for_product_categories() {
    let cols =
        resolve_http_sql_columns("product-categories", None).expect("product-categories columns");
    assert!(
        cols.iter().any(|c| c == "deleted_at"),
        "expected deleted_at in product-categories projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_includes_match_recovery_fields_for_purchase_order_lines() {
    for resource in ["purchase-order-lines", "purchase-order-lines-over-billed"] {
        let cols = resolve_http_sql_columns(resource, None).expect("purchase-order-lines columns");
        for field in [
            "state",
            "invoice_lines",
            "qty_received",
            "qty_invoiced",
            "qty_to_invoice",
        ] {
            assert!(
                cols.iter().any(|c| c == field),
                "expected {field} in {resource} projection, got: {cols:?}"
            );
        }
    }
}

#[test]
fn resolve_http_sql_columns_includes_bill_correction_fields_for_account_move_lines() {
    let cols =
        resolve_http_sql_columns("account-move-lines", None).expect("account-move-lines columns");
    for field in ["product_id", "quantity", "price_unit"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in account-move-lines projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_bill_correction_fields_for_account_moves() {
    let cols = resolve_http_sql_columns("account-moves", None).expect("account-moves columns");
    for field in ["company_currency_id", "posted_before"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in account-moves projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_workflow_links_for_account_moves() {
    let cols = resolve_http_sql_columns("account-moves", None).expect("account-moves columns");
    for field in ["metadata", "sale_order_id", "invoice_origin"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in account-moves projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_message_idempotency_metadata() {
    let cols = resolve_http_sql_columns("mail-messages", None).expect("mail-messages columns");
    assert!(
        cols.iter().any(|column| column == "metadata"),
        "expected metadata in mail-messages projection, got: {cols:?}"
    );
}

#[test]
fn alpha_insights_select_real_amounts_states_currencies_and_dates() {
    for (resource, fields) in [
        ("activities", &["activity_type_id", "date_deadline"][..]),
        (
            "purchase-requisitions",
            &["ordering_date", "date_end", "schedule_date"][..],
        ),
        (
            "account-assets",
            &["currency_id", "method", "book_value"][..],
        ),
        ("fixed-assets", &["currency_id", "method", "book_value"][..]),
        (
            "amortization-schedules",
            &["start_date", "end_date", "recognition_period"][..],
        ),
        (
            "deferred-revenue-schedules",
            &["currency_id", "deferred_amount", "start_date", "end_date"][..],
        ),
        (
            "pricelist-items",
            &["applied_on", "compute_price", "date_start", "date_end"][..],
        ),
        ("subscription-price-tiers", &["sequence", "product_id"][..]),
        (
            "subscription-usage-events",
            &["occurred_at", "product_id"][..],
        ),
        (
            "leads",
            &["partner_id", "expected_revenue", "created_at"][..],
        ),
        ("contacts", &["type", "website", "display_name"][..]),
        (
            "opportunities",
            &[
                "expected_revenue",
                "company_currency_id",
                "is_won",
                "is_lost",
                "date_deadline",
                "created_at",
            ][..],
        ),
        (
            "purchase-orders",
            &[
                "amount_total",
                "currency_id",
                "date_order",
                "date_planned",
                "receipt_status",
            ][..],
        ),
        (
            "purchase-order-lines",
            &["currency_id", "price_subtotal", "date_planned"][..],
        ),
        (
            "subscriptions",
            &[
                "currency_id",
                "plan_id",
                "partner_id",
                "recurring_monthly",
                "recurring_next_date",
                "is_trial",
            ][..],
        ),
        (
            "subscription-plans",
            &[
                "code",
                "billing_period",
                "billing_period_unit",
                "trial_duration",
            ][..],
        ),
        ("expense-sheets", &["created_at"][..]),
        ("financial-reports", &["create_date"][..]),
        (
            "calendar-events",
            &["location", "partner_ids", "user_id"][..],
        ),
        (
            "documents",
            &[
                "residency_region",
                "retention_days",
                "version_count",
                "is_favorite",
                "create_date",
            ][..],
        ),
        (
            "document-folders",
            &["parent_path", "is_hidden", "create_date"][..],
        ),
        (
            "knowledge-articles",
            &["description", "article_item_count", "create_date"][..],
        ),
        ("knowledge-categories", &["create_date"][..]),
    ] {
        let access = field_access(&["*:*"]);
        let columns = resolve_http_sql_columns(resource, Some(&access)).expect("Alpha projection");
        let row_type = match resource {
            "activities" => "Activity",
            "purchase-requisitions" => "PurchaseRequisition",
            "account-assets" | "fixed-assets" => "AccountAsset",
            "amortization-schedules" => "AmortizationSchedule",
            "deferred-revenue-schedules" => "DeferredRevenueSchedule",
            "pricelist-items" => "ProductPricelistItem",
            "subscription-price-tiers" => "SubscriptionPriceTier",
            "subscription-usage-events" => "SubscriptionUsageEvent",
            "leads" => "Lead",
            "contacts" => "Contact",
            "opportunities" => "Opportunity",
            "purchase-orders" => "PurchaseOrder",
            "purchase-order-lines" => "PurchaseOrderLine",
            "subscriptions" => "Subscription",
            "subscription-plans" => "SubscriptionPlan",
            "expense-sheets" => "HrExpenseSheet",
            "financial-reports" => "FinancialReport",
            "calendar-events" => "CalendarEvent",
            "documents" => "Document",
            "document-folders" => "DocFolder",
            "knowledge-articles" => "KnowledgeArticle",
            "knowledge-categories" => "KbCategory",
            _ => unreachable!("test case must name its released row type"),
        };
        let generated = sql_column_list_for_generated_type(row_type).expect("released Alpha table");
        for field in fields {
            assert!(
                columns.iter().any(|column| column == field),
                "missing {resource}.{field}"
            );
            assert!(
                generated.iter().any(|column| column == field),
                "unknown {resource}.{field}"
            );
        }
        let mut masked_access = field_access(&["module:finance:read"]);
        select_fields(&mut masked_access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&masked_access))
            .expect("masked Alpha projection");
        for field in fields {
            assert!(
                !masked.iter().any(|column| column == field),
                "mask exposed {resource}.{field}"
            );
        }
    }
    assert!(filter_http_sql_unsafe_columns(
        &["created_at".into(), "partner_ids".into()],
        Some("products")
    )
    .is_empty());
}

#[test]
fn resolve_http_sql_columns_includes_dashboard_widget_readback_contract() {
    let cols =
        resolve_http_sql_columns("dashboard-widgets", None).expect("dashboard-widgets columns");
    for expected in [
        "metadata",
        "domain",
        "fields",
        "group_by",
        "aggregation",
        "chart_type",
        "sort_order",
        "limit",
        "configuration",
        "position_x",
        "position_y",
        "width",
    ] {
        assert!(
            cols.iter().any(|column| column == expected),
            "expected {expected} in dashboard-widgets projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_bank_reconciliation_readback() {
    let access = field_access(&["account_bank_statement_line:read"]);
    for context in [None, Some(&access)] {
        let cols = resolve_http_sql_columns("bank-statement-lines", context)
            .expect("bank-statement-lines columns");
        for field in ["move_ids", "payment_ids", "metadata", "amount_residual"] {
            assert!(
                cols.iter().any(|column| column == field),
                "expected {field} in bank-statement-lines projection, got: {cols:?}"
            );
        }
    }
}

#[test]
fn subscription_line_http_projection_matches_released_sql_schema() {
    let generated = sql_column_list_for_generated_type("SubscriptionLine")
        .expect("released SubscriptionLine columns");
    assert!(!generated.iter().any(|column| column == "active"));
    let registry = registry_get("subscription-lines").expect("subscription-lines registry");
    assert!(registry
        .default_restricted
        .iter()
        .any(|column| column == "active"));

    let access = field_access(&["subscription_line:read"]);
    for context in [None, Some(&access)] {
        let columns = resolve_http_sql_columns("subscription-lines", context)
            .expect("subscription line columns");
        for column in &columns {
            assert!(
                generated.contains(column),
                "subscription-lines selected unsupported SQL column: {column}"
            );
        }
        for field in [
            "company_id",
            "subscription_id",
            "product_id",
            "price_unit",
            "price_subtotal",
        ] {
            assert!(columns.iter().any(|column| column == field));
        }
    }

    let mut masked_access = field_access(&["subscription_line:read"]);
    select_fields(
        &mut masked_access,
        "subscription-lines",
        &["active", "price_unit"],
    );
    let selected = resolve_http_sql_columns("subscription-lines", Some(&masked_access))
        .expect("selected subscription line columns");
    assert!(selected.iter().all(|column| generated.contains(column)));
    assert!(selected.iter().any(|column| column == "price_unit"));
    assert!(selected.iter().any(|column| column == "company_id"));
    assert!(!selected.iter().any(|column| column == "product_id"));
    assert!(resolve_http_sql_columns("account-journals", None)
        .expect("journal columns")
        .iter()
        .any(|column| column == "active"));
}

#[test]
fn bank_settlement_readback_respects_explicit_field_masks() {
    let mut access = field_access(&["account_bank_statement_line:read"]);
    select_fields(&mut access, "bank-statement-lines", &["amount_residual"]);
    let masked = resolve_http_sql_columns("bank-statement-lines", Some(&access))
        .expect("masked bank-statement-lines columns");
    assert!(masked.iter().any(|column| column == "amount_residual"));
    for field in ["move_ids", "payment_ids", "metadata"] {
        assert!(
            !masked.iter().any(|column| column == field),
            "explicit field mask exposed bank-statement-lines.{field}"
        );
    }

    select_fields(
        &mut access,
        "bank-statement-lines",
        &["payment_ids", "metadata"],
    );
    let selected = resolve_http_sql_columns("bank-statement-lines", Some(&access))
        .expect("explicit bank settlement fields");
    for field in ["payment_ids", "metadata"] {
        assert!(selected.iter().any(|column| column == field));
    }
    assert!(!selected.iter().any(|column| column == "move_ids"));
}

#[test]
fn resolve_http_sql_columns_exposes_payment_reconciliation_outcome() {
    let cols = resolve_http_sql_columns("payment-reconciliations", None)
        .expect("payment-reconciliations columns");
    for field in [
        "allocated_move_line_id",
        "allocated_amount",
        "residual_before",
        "residual_after",
        "write_off_amount",
        "write_off_account_id",
        "write_off_move_id",
    ] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in payment-reconciliations projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_invoice_readback_for_sale_orders() {
    let cols = resolve_http_sql_columns("sale-orders", None).expect("sale-orders columns");
    for field in ["invoice_ids", "invoice_count", "invoice_status"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in sale-orders projection, got: {cols:?}"
        );
    }
}

#[test]
fn first_sale_delivery_fields_preserve_explicit_projections() {
    for (resource, permission, field, visible_field) in [
        ("sale-orders", "sale_order:read", "is_dropship", "state"),
        ("stock-locations", "stock_location:read", "active", "usage"),
    ] {
        let mut access = field_access(&[permission]);
        let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
        assert!(cols.iter().any(|column| column == field), "{resource}");

        select_fields(&mut access, resource, &[visible_field]);
        let cols = resolve_http_sql_columns(resource, Some(&access)).unwrap();
        assert!(!cols.iter().any(|column| column == field), "{resource}");
    }
}

#[test]
fn finance_authoring_readback_defaults_are_schema_backed() {
    for (resource, row_type, required) in [
        (
            "account-move-lines",
            "AccountMoveLine",
            &[
                "exclude_from_invoice_tab",
                "tax_line_id",
                "display_type",
                "sequence",
                "discount",
                "price_subtotal",
            ][..],
        ),
        ("products", "Product", &["can_be_expensed"][..]),
        (
            "scheduled-reports",
            "ScheduledReport",
            &["company_id", "next_run"][..],
        ),
        (
            "account-taxes",
            "AccountTax",
            &["company_id", "active", "type_tax_use"][..],
        ),
    ] {
        let schema = sql_column_list_for_generated_type(row_type).expect("released row schema");
        let member = field_access(&[&format!("{resource}:read")]);
        let mut superuser = field_access(&[]);
        superuser.is_superuser = true;
        for context in [None, Some(&member), Some(&superuser)] {
            let columns = resolve_http_sql_columns(resource, context).expect("authoring columns");
            for field in required {
                assert!(
                    columns.iter().any(|column| column == field),
                    "{resource}.{field}"
                );
            }
            assert!(
                columns.iter().all(|column| schema.contains(column)),
                "{resource} contains a column absent from {row_type}: {columns:?}"
            );
        }
    }
}

#[test]
fn finance_authoring_readback_respects_explicit_field_masks() {
    for (resource, fields) in [
        (
            "account-move-lines",
            &[
                "exclude_from_invoice_tab",
                "tax_line_id",
                "display_type",
                "sequence",
                "discount",
                "price_subtotal",
            ][..],
        ),
        ("products", &["can_be_expensed"][..]),
        ("scheduled-reports", &["is_active", "next_run"][..]),
        ("account-taxes", &["active", "type_tax_use"][..]),
    ] {
        let mut access = field_access(&[&format!("{resource}:read")]);
        select_fields(&mut access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&access)).expect("masked authoring");
        for field in fields {
            assert!(
                !masked.iter().any(|column| column == field),
                "{resource}.{field}"
            );
        }
        if resource != "products" {
            assert!(masked.iter().any(|column| column == "company_id"));
        }
        for selected in fields {
            access.field_permissions.clear();
            select_fields(&mut access, resource, &[selected]);
            let visible =
                resolve_http_sql_columns(resource, Some(&access)).expect("selected authoring");
            assert!(
                visible.iter().any(|column| column == selected),
                "{resource}.{selected}"
            );
            for omitted in fields.iter().filter(|field| *field != selected) {
                assert!(
                    !visible.iter().any(|column| column == omitted),
                    "{resource}.{omitted}"
                );
            }
        }
    }
}

#[test]
fn quotation_and_document_readback_defaults_are_schema_backed_for_normal_members() {
    for (resource, row_type, required) in [
        (
            "sale-orders",
            "SaleOrder",
            &[
                "currency_id",
                "validity_date",
                "amount_untaxed",
                "amount_tax",
                "amount_total",
                "note",
                "terms_and_conditions",
                "write_date",
                "picking_ids",
                "invoice_ids",
            ][..],
        ),
        (
            "sale-order-lines",
            "SaleOrderLine",
            &["company_id", "sequence", "discount", "price_subtotal"][..],
        ),
        (
            "contacts",
            "Contact",
            &[
                "description",
                "street",
                "street_2",
                "city",
                "zip",
                "country_code",
            ][..],
        ),
        (
            "documents",
            "Document",
            &[
                "metadata",
                "description",
                "is_deleted",
                "current_version_id",
            ][..],
        ),
        (
            "documents-deleted",
            "Document",
            &["is_deleted", "version_count"][..],
        ),
        (
            "document-versions",
            "DocumentVersion",
            &[
                "metadata",
                "changes_description",
                "created_by",
                "created_at",
            ][..],
        ),
        (
            "document-templates",
            "DocumentTemplate",
            &[
                "body_html",
                "header_html",
                "footer_html",
                "variable_bindings_json",
                "metadata",
                "create_date",
                "write_date",
            ][..],
        ),
    ] {
        let schema = sql_column_list_for_generated_type(row_type).expect("released row schema");
        let member = field_access(&[&format!("{resource}:read")]);
        let mut superuser = field_access(&[]);
        superuser.is_superuser = true;
        for context in [None, Some(&member), Some(&superuser)] {
            let columns = resolve_http_sql_columns(resource, context).expect("readback columns");
            for field in required {
                assert!(
                    columns.iter().any(|column| column == field),
                    "{resource}.{field}"
                );
            }
            assert!(
                columns.iter().all(|column| schema.contains(column)),
                "{resource} contains a column absent from {row_type}: {columns:?}"
            );
        }
    }
}

#[test]
fn quotation_and_document_readback_respects_explicit_field_masks() {
    for (resource, selected, omitted) in [
        (
            "sale-orders",
            "write_date",
            &["amount_total", "note", "terms_and_conditions"][..],
        ),
        (
            "sale-order-lines",
            "price_subtotal",
            &["discount", "sequence"][..],
        ),
        (
            "contacts",
            "description",
            &["street", "street_2", "city", "zip", "country_code"][..],
        ),
        (
            "documents",
            "metadata",
            &[
                "name",
                "url",
                "description",
                "is_deleted",
                "current_version_id",
            ][..],
        ),
        (
            "document-versions",
            "metadata",
            &[
                "version_number",
                "url",
                "created_by",
                "created_at",
                "changes_description",
            ][..],
        ),
        (
            "document-templates",
            "name",
            &[
                "body_html",
                "metadata",
                "header_html",
                "footer_html",
                "variable_bindings_json",
            ][..],
        ),
    ] {
        let mut access = field_access(&[&format!("{resource}:read")]);
        select_fields(&mut access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&access)).expect("masked readback");
        assert!(
            !masked.iter().any(|column| column == selected),
            "{resource}.{selected}"
        );
        for field in omitted {
            assert!(
                !masked.iter().any(|column| column == field),
                "{resource}.{field}"
            );
        }
        if matches!(
            resource,
            "sale-orders" | "sale-order-lines" | "contacts" | "documents" | "document-templates"
        ) {
            assert!(masked.iter().any(|column| column == "company_id"));
        }
        access.field_permissions.clear();
        select_fields(&mut access, resource, &[selected]);
        let visible = resolve_http_sql_columns(resource, Some(&access)).expect("selected readback");
        assert!(
            visible.iter().any(|column| column == selected),
            "{resource}.{selected}"
        );
        for field in omitted {
            assert!(
                !visible.iter().any(|column| column == field),
                "{resource}.{field}"
            );
        }
    }
    // The document provenance exception does not expose arbitrary metadata
    // on the source customer or sales records.
    for resource in ["contacts", "sale-orders", "sale-order-lines"] {
        let mut access = field_access(&[&format!("{resource}:read")]);
        select_fields(&mut access, resource, &["metadata"]);
        assert!(!resolve_http_sql_columns(resource, Some(&access))
            .expect("source columns")
            .iter()
            .any(|column| column == "metadata"));
    }
}

#[test]
fn resolve_http_sql_columns_exposes_sale_order_origin_for_exchange_readback() {
    let cols = resolve_http_sql_columns("sale-orders", None).expect("sale-orders columns");
    assert!(
        cols.iter().any(|column| column == "origin"),
        "expected origin in sale-orders projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_exposes_replenishment_scheduler_state() {
    let cols =
        resolve_http_sql_columns("replenishment-rules", None).expect("replenishment-rule columns");
    for field in ["last_run", "next_run", "metadata"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in replenishment-rules projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_invoice_readback_for_purchase_orders() {
    let cols = resolve_http_sql_columns("purchase-orders", None).expect("purchase-orders columns");
    for field in ["invoice_ids", "invoice_count", "invoice_status"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in purchase-orders projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_upstream_procurement_readback() {
    for (resource, fields) in [
        (
            "purchase-requisitions",
            &["state", "origin", "user_id", "write_uid", "purchase_ids"][..],
        ),
        (
            "supplier-intakes",
            &["state", "submitted_by", "approved_by", "partner_id"][..],
        ),
    ] {
        let cols = resolve_http_sql_columns(resource, None).expect("procurement columns");
        for field in fields {
            assert!(
                cols.iter().any(|column| column == field),
                "expected {field} in {resource} projection, got: {cols:?}"
            );
        }
    }
}

#[test]
fn resolve_http_sql_columns_includes_cov06_cov07_relation_ids() {
    for (resource, fields) in [
        ("stock-pickings", &["backorder_ids"][..]),
        (
            "mrp-productions",
            &["move_raw_ids", "move_finished_ids", "workorder_ids"][..],
        ),
        ("mrp-workorders", &["time_ids"][..]),
        ("mrp-workcenters", &["order_ids", "productivity_ids"][..]),
        (
            "mrp-production-costs",
            &[
                "raw_move_ids",
                "output_move_ids",
                "productivity_cost_ids",
                "account_move_line_ids",
            ][..],
        ),
    ] {
        let cols = resolve_http_sql_columns(resource, None).expect("columns");
        for field in fields {
            assert!(
                cols.iter().any(|column| column == field),
                "expected {field} in {resource} projection, got: {cols:?}"
            );
        }
    }
}

#[test]
fn manufacturing_cost_relations_respect_field_selection_and_resource_scope() {
    let mut access = field_access(&["mrp_production:read"]);
    select_fields(&mut access, "mrp-production-costs", &["total_value"]);
    let cols = resolve_http_sql_columns("mrp-production-costs", Some(&access))
        .expect("selected cost columns");
    assert!(cols.iter().any(|column| column == "total_value"));
    assert!(!cols.iter().any(|column| column == "output_move_ids"));
    assert!(
        filter_http_sql_unsafe_columns(&["output_move_ids".to_string()], Some("products"))
            .is_empty()
    );
}

#[test]
fn saved_report_projection_preserves_company_and_persisted_definition() {
    let cols = resolve_http_sql_columns("saved-reports", None).expect("saved report columns");
    for field in ["company_id", "column_dimension", "filter_json"] {
        assert!(cols.iter().any(|column| column == field), "missing {field}");
    }
    let mut access = field_access(&["saved_report:read"]);
    select_fields(&mut access, "saved-reports", &["name"]);
    let selected = resolve_http_sql_columns("saved-reports", Some(&access))
        .expect("selected saved report columns");
    assert!(selected.iter().any(|column| column == "company_id"));
    assert!(!selected.iter().any(|column| column == "filter_json"));
    assert!(!selected.iter().any(|column| column == "column_dimension"));
}

#[test]
fn import_receipt_metadata_respects_explicit_field_selection() {
    for (resource, permission) in [
        ("companies", "company:read"),
        ("products", "product:read"),
        ("stock-locations", "stock_location:read"),
    ] {
        let mut access = field_access(&[permission]);
        let columns = resolve_http_sql_columns(resource, Some(&access))
            .expect("authorized reference columns");
        assert!(
            columns.iter().any(|column| column == "metadata"),
            "{resource}"
        );
        if resource == "products" {
            for field in ["standard_price", "sale_ok"] {
                assert!(columns.iter().any(|column| column == field), "{field}");
            }
        }

        select_fields(&mut access, resource, &["name"]);
        let selected =
            resolve_http_sql_columns(resource, Some(&access)).expect("selected reference columns");
        assert!(selected.iter().any(|column| column == "id"));
        assert!(selected.iter().any(|column| column == "organization_id"));
        assert!(
            !selected.iter().any(|column| column == "metadata"),
            "{resource}"
        );
        if resource == "products" {
            assert!(!selected.iter().any(|column| column == "standard_price"));
            assert!(!selected.iter().any(|column| column == "sale_ok"));
        }
    }
}

#[test]
fn requisition_projection_preserves_operator_identity_and_exact_po_handoff() {
    let cols = resolve_http_sql_columns("purchase-requisitions", None).unwrap();
    for field in [
        "origin",
        "user_id",
        "write_uid",
        "vendor_id",
        "line_ids",
        "purchase_ids",
        "order_count",
    ] {
        assert!(cols.iter().any(|column| column == field), "missing {field}");
    }
    let mut access = field_access(&["purchase_requisition:read"]);
    select_fields(&mut access, "purchase-requisitions", &["state"]);
    let selected = resolve_http_sql_columns("purchase-requisitions", Some(&access)).unwrap();
    for field in [
        "origin",
        "user_id",
        "write_uid",
        "vendor_id",
        "line_ids",
        "purchase_ids",
    ] {
        assert!(
            !selected.iter().any(|column| column == field),
            "field selection leaked {field}"
        );
    }
    assert!(filter_http_sql_unsafe_columns(&["purchase_ids".into()], Some("products")).is_empty());
}

#[test]
fn replenishment_projection_exposes_configuration_and_scheduler_readback() {
    let cols = resolve_http_sql_columns("replenishment-rules", None).unwrap();
    for field in [
        "product_min_qty",
        "product_max_qty",
        "qty_to_order",
        "trigger",
        "last_run",
        "next_run",
    ] {
        assert!(cols.iter().any(|column| column == field), "missing {field}");
    }
    let mut access = field_access(&["replenishment_rule:read"]);
    select_fields(&mut access, "replenishment-rules", &["active"]);
    let selected = resolve_http_sql_columns("replenishment-rules", Some(&access)).unwrap();
    assert!(!selected.iter().any(|column| column == "last_run"));
}

#[test]
fn tax_readiness_has_explicit_active_type_and_posting_account_evidence() {
    let taxes = resolve_http_sql_columns("account-taxes", None).unwrap();
    for field in [
        "active",
        "type_tax_use",
        "amount_type",
        "tax_group_id",
        "has_negative_factor",
        "price_include",
    ] {
        assert!(
            taxes.iter().any(|column| column == field),
            "missing {field}"
        );
    }
    let groups = resolve_http_sql_columns("tax-groups", None).unwrap();
    for field in ["tax_payable_account_id", "tax_receivable_account_id"] {
        assert!(
            groups.iter().any(|column| column == field),
            "missing {field}"
        );
    }
    let mut access = field_access(&["account_tax:read"]);
    select_fields(&mut access, "account-taxes", &["name"]);
    assert!(!resolve_http_sql_columns("account-taxes", Some(&access))
        .unwrap()
        .iter()
        .any(|column| column == "active"));
}

#[test]
fn sales_exchange_origin_is_readable_without_exposing_internal_metadata() {
    let columns = resolve_http_sql_columns("sale-orders", None).unwrap();
    assert!(columns.iter().any(|column| column == "origin"));
    assert!(!columns.iter().any(|column| column == "metadata"));
    let mut access = field_access(&["sale_order:read"]);
    select_fields(&mut access, "sale-orders", &["state"]);
    assert!(!resolve_http_sql_columns("sale-orders", Some(&access))
        .unwrap()
        .iter()
        .any(|column| column == "origin"));
}

#[test]
fn bank_matching_has_currency_and_eligibility_evidence_without_bypassing_field_masks() {
    for (resource, fields) in [
        ("account-accounts", vec!["reconcile"]),
        (
            "account-move-lines",
            vec![
                "parent_state",
                "company_currency_id",
                "currency_id",
                "amount_residual",
                "blocked",
            ],
        ),
        ("bank-statements", vec!["currency_id"]),
        (
            "bank-statement-lines",
            vec![
                "date",
                "currency_id",
                "journal_currency_id",
                "foreign_currency_id",
            ],
        ),
    ] {
        let columns = resolve_http_sql_columns(resource, None).unwrap();
        for field in &fields {
            assert!(
                columns.iter().any(|column| column == field),
                "missing {resource}.{field}"
            );
        }
        let mut access = field_access(&[
            "account_account:read",
            "account_move_line:read",
            "account_bank_statement:read",
            "account_bank_statement_line:read",
        ]);
        select_fields(&mut access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&access)).unwrap();
        for field in fields {
            assert!(
                !masked.iter().any(|column| column == field),
                "field mask exposed {resource}.{field}"
            );
        }
    }
}

#[test]
fn expense_readback_exposes_exact_amount_date_and_currency_with_field_masks() {
    let columns = resolve_http_sql_columns("expenses", None).unwrap();
    for field in ["date", "total_amount", "currency_id", "sheet_id"] {
        assert!(
            columns.iter().any(|column| column == field),
            "missing expenses.{field}"
        );
    }
    let mut access = field_access(&["hr_expense:read"]);
    let member_columns = resolve_http_sql_columns("expenses", Some(&access)).unwrap();
    assert!(
        member_columns.iter().any(|column| column == "sheet_id"),
        "missing expenses.sheet_id for member"
    );
    select_fields(&mut access, "expenses", &["name"]);
    let masked = resolve_http_sql_columns("expenses", Some(&access)).unwrap();
    for field in ["date", "total_amount", "currency_id", "sheet_id"] {
        assert!(!masked.iter().any(|column| column == field));
    }
}

#[test]
fn alpha_default_and_saved_result_projections_use_schema_fields_and_respect_masks() {
    for (resource, row_type, fields) in [
        ("account-journals", "AccountJournal", &["currency_id"][..]),
        (
            "account-accounts",
            "AccountAccount",
            &["allowed_journal_ids", "is_off_balance"][..],
        ),
        ("employees", "HrEmployee", &["user_id", "deleted_at"][..]),
        ("pricelists", "ProductPricelist", &["company_id"][..]),
        (
            "subscriptions",
            "Subscription",
            &["close_date", "close_reason_id"][..],
        ),
        (
            "crm-conversation-messages",
            "CrmConversationMessage",
            &["operational_message_id"][..],
        ),
    ] {
        let schema = sql_column_list_for_generated_type(row_type).expect("released SQL schema");
        let projected = resolve_http_sql_columns(resource, None).expect("default projection");
        for field in fields {
            assert!(
                schema.iter().any(|column| column == field),
                "{row_type}.{field}"
            );
            assert!(
                projected.iter().any(|column| column == field),
                "{resource}.{field}"
            );
        }
        let permission = format!("{resource}:read");
        let mut access = field_access(&[&permission]);
        select_fields(&mut access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&access)).expect("masked projection");
        for field in fields {
            if *field == "company_id" {
                // Company provenance is a mandatory scope discriminator.
                assert!(masked.iter().any(|column| column == field));
            } else {
                assert!(
                    !masked.iter().any(|column| column == field),
                    "masked {resource}.{field}"
                );
            }
        }
    }
}

#[test]
fn expense_allocations_preserve_parent_scope_and_apply_expense_field_masks() {
    let access = field_access(&["hr_expense:read"]);
    assert!(has_resource_read_permission(
        Some(&access),
        "expense-allocations"
    ));
    let columns = resolve_http_sql_columns("expense-allocations", Some(&access)).unwrap();
    for field in [
        "id",
        "organization_id",
        "company_id",
        "expense_id",
        "amount",
        "share_percent",
        "analytic_account_id",
        "project_id",
        "billable",
    ] {
        assert!(
            columns.iter().any(|column| column == field),
            "allocation {field}"
        );
    }
    let mut masked_access = access;
    select_fields(&mut masked_access, "hr_expense", &["name"]);
    let masked = resolve_http_sql_columns("expense-allocations", Some(&masked_access)).unwrap();
    for field in [
        "amount",
        "share_percent",
        "analytic_account_id",
        "project_id",
        "billable",
    ] {
        assert!(
            !masked.iter().any(|column| column == field),
            "masked allocation {field}"
        );
    }
    for field in ["id", "organization_id", "company_id", "expense_id"] {
        assert!(
            masked.iter().any(|column| column == field),
            "mandatory allocation {field}"
        );
    }
    let mut denied = field_access(&["hr_expense:read"]);
    denied.org_permissions.push(ActionPermission {
        resource: "hr_expense".into(),
        action: "read".into(),
        allow: false,
    });
    assert!(!has_resource_read_permission(
        Some(&denied),
        "expense-allocations"
    ));
    assert_eq!(canonical_policy_resource("hr_expense"), "hr_expense");
    assert_eq!(
        canonical_policy_resource("hr_expense_allocation"),
        "hr_expense_allocation"
    );
}

#[test]
fn resolve_http_sql_columns_includes_location_and_lock_for_lots() {
    let cols = resolve_http_sql_columns("stock-production-lots", None)
        .expect("stock-production-lots columns");
    for field in ["location_id", "is_locked"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in stock-production-lots projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_state_for_serials() {
    let cols = resolve_http_sql_columns("stock-production-serials", None)
        .expect("stock-production-serials columns");
    assert!(
        cols.iter().any(|column| column == "state"),
        "expected state in stock-production-serials projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_includes_qc_location_for_warehouses() {
    let cols = resolve_http_sql_columns("warehouses", None).expect("warehouses columns");
    assert!(
        cols.iter().any(|column| column == "wh_qc_stock_loc_id"),
        "expected wh_qc_stock_loc_id in warehouses projection, got: {cols:?}"
    );
}

/// The new-warehouse form copies an existing warehouse. A missing column hides
/// the form, or drops that setting from the copy without an error.
#[test]
fn warehouse_list_includes_every_setting_the_new_warehouse_form_copies() {
    let cols = resolve_http_sql_columns("warehouses", None).expect("warehouses columns");
    let missing: Vec<_> = [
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
        "wh_qc_stock_loc_id",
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
    ]
    .into_iter()
    .filter(|field| !cols.iter().any(|column| column == field))
    .collect();
    assert!(missing.is_empty(), "missing from warehouses: {missing:?}");
}

#[test]
fn resolve_http_sql_columns_includes_availability_for_stock_quants() {
    let cols = resolve_http_sql_columns("stock-quants", None).expect("stock-quants columns");
    for field in ["quantity", "reserved_quantity", "available_quantity"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in stock-quants projection, got: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_includes_ordered_quantity_for_stock_moves() {
    let cols = resolve_http_sql_columns("stock-moves", None).expect("stock-moves columns");
    assert!(
        cols.iter().any(|column| column == "product_uom_qty"),
        "expected product_uom_qty in stock-moves projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_includes_backorder_identity_for_stock_pickings() {
    let cols = resolve_http_sql_columns("stock-pickings", None).expect("stock-pickings columns");
    assert!(
        cols.iter().any(|column| column == "backorder_id"),
        "expected backorder_id in stock-pickings projection, got: {cols:?}"
    );
}

#[test]
fn finance_tool_http_projections_keep_only_selected_owner_relations() {
    for (resource, fields) in [
        ("account-assets", &["depreciation_board_ids"][..]),
        ("expenses", &["attachment_ids", "tax_ids"][..]),
    ] {
        let columns = resolve_http_sql_columns(resource, None).expect("finance projection");
        for field in fields {
            assert!(columns.iter().any(|column| column == field));
        }
        let mut access = field_access(&[&format!("{resource}:read")]);
        access.field_permissions.push(FieldPermissionLike {
            id: Some(1),
            organization_id: Some(7),
            role_id: Some(9),
            resource: resource.to_string(),
            action: "read".to_string(),
            allowed_fields: vec!["name".to_string()],
            subject_user_hex: None,
            subject_role_id: Some(9),
        });
        let selected =
            resolve_http_sql_columns(resource, Some(&access)).expect("selected finance projection");
        for field in fields {
            assert!(!selected.iter().any(|column| column == field));
        }
        let unrelated = ["message_ids", "activity_ids"].map(String::from);
        assert!(filter_http_sql_unsafe_columns(&unrelated, Some(resource)).is_empty());
    }
}

#[test]
fn payment_http_projection_keeps_canonical_reconciliation_relations() {
    let cols =
        resolve_http_sql_columns("account-payments", None).expect("account-payments columns");
    for field in ["reconciled_invoice_ids", "reconciled_bill_ids"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in account-payments projection, got: {cols:?}"
        );
    }
}

#[test]
fn payment_http_relations_do_not_bypass_selective_field_permissions() {
    let mut access = field_access(&["account-payments:read"]);
    access.field_permissions.push(FieldPermissionLike {
        id: Some(1),
        organization_id: Some(7),
        role_id: Some(9),
        resource: "account-payments".to_string(),
        action: "read".to_string(),
        allowed_fields: vec!["name".to_string()],
        subject_user_hex: None,
        subject_role_id: Some(9),
    });

    let cols = resolve_http_sql_columns("account-payments", Some(&access))
        .expect("selective payment columns");
    assert!(cols.iter().any(|column| column == "company_id"));
    for field in ["reconciled_invoice_ids", "reconciled_bill_ids"] {
        assert!(
            !cols.iter().any(|column| column == field),
            "{field} must stay absent when the field grant omits it: {cols:?}"
        );
    }
}

#[test]
fn payment_http_inclusion_does_not_widen_other_id_lists() {
    let cols = [
        "reconciled_invoice_ids",
        "reconciled_bill_ids",
        "message_ids",
        "activity_ids",
        "tag_ids",
    ]
    .map(String::from);
    assert_eq!(
        filter_http_sql_unsafe_columns(&cols, Some("account-payments")),
        vec!["reconciled_invoice_ids", "reconciled_bill_ids"]
    );
    assert!(filter_http_sql_unsafe_columns(&cols, Some("subscriptions")).is_empty());
}

#[test]
fn manufacturing_cost_http_projection_keeps_exact_effect_ids() {
    let cols = resolve_http_sql_columns(
        "mrp-production-costs",
        Some(&field_access(&["mrp-production-costs:read"])),
    )
    .expect("manufacturing cost columns");

    for field in [
        "raw_move_ids",
        "output_move_ids",
        "productivity_cost_ids",
        "account_move_line_ids",
    ] {
        assert!(
            cols.iter().any(|column| column == field),
            "manufacturing cost projection must expose {field}: {cols:?}"
        );
    }
}

#[test]
fn ai_agent_projection_keeps_company_binding_in_default_and_selective_reads() {
    let default = resolve_http_sql_columns("ai-agents", None).expect("agent projection");
    assert!(default.iter().any(|column| column == "company_id"));
    for field in ["allowed_actions", "allowed_models"] {
        assert!(default.iter().any(|column| column == field));
    }
    for field in ["system_prompt", "api_key_reference"] {
        assert!(!default.iter().any(|column| column == field));
    }
    let mut access = field_access(&["ai-agents:read"]);
    access.field_permissions.push(FieldPermissionLike {
        id: Some(1),
        organization_id: Some(7),
        role_id: Some(9),
        resource: "ai-agents".to_string(),
        action: "read".to_string(),
        allowed_fields: vec!["name".to_string()],
        subject_user_hex: None,
        subject_role_id: Some(9),
    });
    let restricted =
        resolve_http_sql_columns("ai-agents", Some(&access)).expect("restricted agent projection");
    for field in ["id", "organization_id", "company_id", "name"] {
        assert!(restricted.iter().any(|column| column == field));
    }
    assert!(!restricted.iter().any(|column| column == "monthly_spend"));
    assert!(!restricted.iter().any(|column| column == "allowed_actions"));
    assert!(!restricted.iter().any(|column| column == "allowed_models"));
}

#[test]
fn selective_accounting_field_policies_keep_company_scope_metadata() {
    for resource in ["account-accounts", "account-journals", "account-taxes"] {
        let mut access = field_access(&[&format!("{resource}:read")]);
        access.field_permissions.push(FieldPermissionLike {
            id: Some(1),
            organization_id: Some(7),
            role_id: Some(9),
            resource: resource.to_string(),
            action: "read".to_string(),
            allowed_fields: vec!["name".to_string()],
            subject_user_hex: None,
            subject_role_id: Some(9),
        });

        let cols = resolve_http_sql_columns(resource, Some(&access))
            .expect("selective accounting columns");
        assert!(cols.iter().any(|column| column == "company_id"));
        assert!(cols.iter().any(|column| column == "id"));
        assert!(cols.iter().any(|column| column == "organization_id"));
        assert!(cols.iter().any(|column| column == "name"));
    }
}

#[test]
fn task_board_http_projection_retains_workspace_fields() {
    let access = field_access(&["project_task:read"]);
    let cols = resolve_http_sql_columns("tasks", Some(&access)).expect("task board columns");
    for field in [
        "state",
        "priority",
        "is_closed",
        "date_deadline",
        "progress",
        "planned_hours",
        "effective_hours",
        "user_ids",
        "message_ids",
    ] {
        assert!(
            cols.iter().any(|column| column == field),
            "missing task board field {field}: {cols:?}"
        );
    }
    for field in [
        "description",
        "metadata",
        "activity_ids",
        "message_follower_ids",
    ] {
        assert!(
            !cols.iter().any(|column| column == field),
            "unrelated field {field} must remain excluded"
        );
    }
}

#[test]
fn task_board_http_relations_respect_selective_field_permissions() {
    let mut access = field_access(&["project_task:read"]);
    access.field_permissions.push(FieldPermissionLike {
        id: Some(1),
        organization_id: Some(7),
        role_id: Some(9),
        resource: "tasks".to_string(),
        action: "read".to_string(),
        allowed_fields: vec!["name".to_string()],
        subject_user_hex: None,
        subject_role_id: Some(9),
    });
    let cols = resolve_http_sql_columns("tasks", Some(&access)).expect("restricted task columns");
    for field in ["user_ids", "message_ids", "priority", "date_deadline"] {
        assert!(
            !cols.iter().any(|column| column == field),
            "field restriction must omit {field}"
        );
    }
    let candidates = [
        "user_ids",
        "message_ids",
        "activity_ids",
        "message_follower_ids",
    ]
    .map(String::from);
    assert!(filter_http_sql_unsafe_columns(&candidates, Some("projects")).is_empty());
}

#[test]
fn resolve_http_sql_columns_exposes_helpdesk_lifecycle_without_customer_pii() {
    let cols =
        resolve_http_sql_columns("helpdesk-tickets", None).expect("helpdesk-tickets columns");
    // The canonical registry exposes the assigned agent's identity for
    // ticket routing/editing. It is not the customer's personal payload.
    for field in ["state", "priority", "user_id"] {
        assert!(
            cols.iter().any(|column| column == field),
            "expected {field} in helpdesk-tickets projection, got: {cols:?}"
        );
    }
    for field in ["description", "partner_name", "partner_email"] {
        assert!(
            !cols.iter().any(|column| column == field),
            "{field} must remain excluded from the default helpdesk projection: {cols:?}"
        );
    }
}

#[test]
fn resolve_http_sql_columns_exposes_landed_cost_state() {
    let cols = resolve_http_sql_columns("landed-costs", None).expect("landed-costs columns");
    assert!(
        cols.iter().any(|column| column == "state"),
        "expected state in landed-costs projection, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_excludes_requirements_for_opportunity_stages() {
    let cols =
        resolve_http_sql_columns("opportunity-stages", None).expect("opportunity-stages columns");
    assert!(
        !cols.iter().any(|c| c == "requirements"),
        "requirements must be excluded from HTTP SQL, got: {cols:?}"
    );
}

#[test]
fn resolve_http_sql_columns_excludes_domain_for_contact_segments() {
    let cols =
        resolve_http_sql_columns("contact-segments", None).expect("contact-segments columns");
    assert!(
        !cols.iter().any(|c| c == "domain"),
        "domain must be excluded from HTTP SQL, got: {cols:?}"
    );
}

#[test]
fn iot_http_projections_include_scope_and_hard_exclude_sensitive_payloads() {
    for resource in [
        "iot-actions",
        "iot-alerts",
        "iot-devices",
        "iot-hubs",
        "iot-pairing-tokens",
        "iot-telemetry",
        "iot-thresholds",
    ] {
        let cols = resolve_http_sql_columns(resource, None).expect("IoT columns");
        assert!(
            cols.iter().any(|column| column == "company_id"),
            "{resource} must include company_id: {cols:?}"
        );
    }

    let action_cols = resolve_http_sql_columns("iot-actions", None).expect("action columns");
    for field in ["payload", "result_payload", "error"] {
        assert!(!action_cols.iter().any(|column| column == field));
    }
    let telemetry_cols =
        resolve_http_sql_columns("iot-telemetry", None).expect("telemetry columns");
    assert!(!telemetry_cols.iter().any(|column| column == "raw_value"));
    let alert_cols = resolve_http_sql_columns("iot-alerts", None).expect("alert columns");
    assert!(!alert_cols.iter().any(|column| column == "resolved_by"));
    let pairing_cols =
        resolve_http_sql_columns("iot-pairing-tokens", None).expect("pairing columns");
    assert!(!pairing_cols.iter().any(|column| column == "created_by"));
    assert!(
        pairing_cols.iter().any(|column| column == "token"),
        "the current operator pairing flow reads the newly generated token"
    );
}
#[test]
fn purchase_tax_selection_has_canonical_flags_without_bypassing_field_policy() {
    let columns = resolve_http_sql_columns("account-taxes", None).expect("tax projection");
    for field in [
        "active",
        "type_tax_use",
        "amount_type",
        "price_include",
        "include_base_amount",
        "has_negative_factor",
        "tax_group_id",
        "invoice_repartition_line_ids",
    ] {
        assert!(
            columns.iter().any(|column| column == field),
            "missing selector evidence: {field}"
        );
    }

    let mut access = field_access(&["account-taxes:read"]);
    access.field_permissions.push(FieldPermissionLike {
        id: Some(1),
        organization_id: Some(7),
        role_id: Some(9),
        resource: "account-taxes".to_string(),
        action: "read".to_string(),
        allowed_fields: vec!["name".to_string()],
        subject_user_hex: None,
        subject_role_id: Some(9),
    });
    let restricted = resolve_http_sql_columns("account-taxes", Some(&access))
        .expect("restricted tax projection");
    assert!(!restricted.iter().any(|column| column == "active"));
    assert!(!restricted.iter().any(|column| column == "tax_group_id"));
    assert!(restricted.iter().any(|column| column == "company_id"));
}

#[test]
fn multi_company_finance_inventory_hr_projections_expose_expected_fields_and_respect_masks() {
    for (resource, row_type, fields) in [
        (
            "bank-statements",
            "AccountBankStatement",
            &["balance_end_real", "line_ids"][..],
        ),
        (
            "stock-quants",
            "StockQuant",
            &[
                "value",
                "cost",
                "currency_id",
                "inventory_quantity",
                "inventory_quantity_set",
            ][..],
        ),
        (
            "job-positions",
            "HrJobPosition",
            &["state", "expected_employees", "no_of_employee", "is_active"][..],
        ),
        (
            "employees",
            "HrEmployee",
            &["date_hired", "date_terminated"][..],
        ),
    ] {
        let schema = sql_column_list_for_generated_type(row_type).expect("released SQL schema");
        let projected = resolve_http_sql_columns(resource, None).expect("default projection");
        for field in fields {
            assert!(
                schema.iter().any(|column| column == field),
                "{row_type}.{field} missing from generated schema"
            );
            assert!(
                projected.iter().any(|column| column == field),
                "{resource}.{field} missing from HTTP projection: {projected:?}"
            );
        }
        let permission = format!("{resource}:read");
        let mut access = field_access(&[&permission]);
        select_fields(&mut access, resource, &["id"]);
        let masked = resolve_http_sql_columns(resource, Some(&access)).expect("masked projection");
        for field in fields {
            assert!(
                !masked.iter().any(|column| column == field),
                "field mask exposed {resource}.{field}"
            );
        }
    }
    assert!(!HR_EMPLOYEE_SENSITIVE.contains(&"date_hired"));
    assert!(!HR_EMPLOYEE_SENSITIVE.contains(&"date_terminated"));
}
