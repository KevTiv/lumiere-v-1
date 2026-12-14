use serde_json::{json, Value};
use spacetimedb::ReducerContext;

use crate::core::permissions::{build_policy_snapshot_row, role, Role};
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::data_ops::{
    import_tracker::{import_csv_tracked, import_job, ImportCsvTrackedParams},
    sales_workbook::{PAYLOAD_PREFIX, RECEIPT_KEY},
};
use crate::forms::record_custom_field_value;
use crate::platform_tests::record_creation_test::configure_form;
use crate::sales::sales_core::sale_order;
use crate::test_harness::{ensure_test_superuser, OrgFixture};

pub(super) fn revise_ready_sales_workbook(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    configure_form(ctx, org, "sales", "new-sale-order")?;

    let row = |key, source_row, name, reference| {
        json!({"key": key, "sourceRow": source_row, "worksheet": "Sales", "values": {
            "partner_id": fixture.partner_id.to_string(),
            "name": name,
            "custom:reference": reference
        }})
    };
    let submit = |request: char, source: char, expected_revision: u64, rows: Vec<Value>| {
        let request_id = request.to_string().repeat(32);
        let payload = json!({
            "workbookId": "shop-sales",
            "requestId": request_id,
            "sourceVersion": format!("0:0:{}", source.to_string().repeat(64)),
            "expectedRevision": expected_revision,
            "rows": rows,
        });
        import_csv_tracked(
            ctx,
            org,
            Some(company),
            ImportCsvTrackedParams {
                request_id,
                entity: "sale_order".into(),
                csv_data: format!("{PAYLOAD_PREFIX}{payload}"),
                file_name: Some("shop-sales.xlsx".into()),
                currency_id: None,
            },
        )
    };
    let receipt = |revision: u64| -> Result<(u64, Value), String> {
        ctx.db
            .import_job()
            .import_job_by_org()
            .filter(&org)
            .find_map(|job| {
                let metadata = serde_json::from_str::<Value>(job.metadata.as_deref()?).ok()?;
                let receipt = &metadata[RECEIPT_KEY];
                (receipt["revision"].as_u64() == Some(revision)).then(|| (job.id, receipt.clone()))
            })
            .ok_or("missing connected workbook receipt".into())
    };
    let first = vec![
        row("order-A", 2, "Sale A", "Market"),
        row("order-B", 3, "Sale B", "Shop"),
    ];
    let policy = build_policy_snapshot_row(ctx, org, ctx.sender())?;
    let admin = ctx
        .db
        .role()
        .id()
        .find(&policy.role_id)
        .ok_or("missing workbook admin")?;
    ctx.db.role().id().update(Role {
        permissions: vec!["sale_order:create".into(), "sale_order:write".into()],
        ..admin.clone()
    });
    let unapproved = submit('0', 'a', 0, first.clone());
    ctx.db.role().id().update(admin);
    if !unapproved.is_err_and(|error| error.contains("unrestricted organization administrator")) {
        return Err(
            "direct native workbook import did not require the review administrator".into(),
        );
    }
    submit('1', 'a', 0, first.clone())?;
    submit('1', 'a', 0, first)?;
    let (_, initial) = receipt(1)?;
    let initial_rows = initial["rows"]
        .as_array()
        .ok_or("missing initial workbook rows")?;
    let [first_row, missing] = initial_rows.as_slice() else {
        return Err("initial revision omitted an order".into());
    };
    let id = first_row["orderId"]
        .as_str()
        .ok_or("missing booked order ID")?;
    let order_id = id.parse().map_err(|_| "invalid booked order ID")?;
    let read_order = || {
        ctx.db
            .sale_order()
            .id()
            .find(&order_id)
            .ok_or("missing bound Sales order")
    };
    let read_field = || {
        ctx.db
            .record_custom_field_value()
            .record_custom_field_by_org_company_record()
            .filter((&org, &company, &order_id))
            .find(|value| value.field_key == "custom:reference")
            .ok_or("missing workbook field value")
    };

    let changed = vec![row("order-A", 4, "Renamed Sale A", "Wholesale")];
    if submit('2', 'b', 0, changed.clone()).is_ok()
        || submit('3', 'b', 1, [changed.clone(), changed.clone()].concat()).is_ok()
    {
        return Err("stale revision or duplicate row key was accepted".into());
    }
    if read_field()?.value_json != r#""Market""# || receipt(2).is_ok() {
        return Err("invalid workbook proposal wrote data".into());
    }
    submit('4', 'b', 1, changed.clone())?;
    submit('4', 'b', 1, changed)?;
    let (job_id, updated) = receipt(2)?;
    if updated["rows"][0]["orderId"] != id
        || updated["rows"][0]["status"] != "updated"
        || updated["rows"][0]["sourceRow"] != 4
        || updated["missingKeyDigests"] != json!([missing["keyDigest"]])
        || updated.to_string().contains("Wholesale")
    {
        return Err("workbook revision receipt lost identity or exposed source values".into());
    }
    let order = read_order()?;
    if order.reference.as_deref() != Some("Renamed Sale A")
        || read_field()?.value_json != r#""Wholesale""#
    {
        return Err("approved revision did not update the exact order and custom field".into());
    }
    let commit = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&org)
        .find(|commit| {
            commit
                .correlation_id
                .starts_with(&format!("tracked-workbook:{job_id}:"))
        })
        .ok_or("connected workbook revision commit missing")?;
    let changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .organization_row_change_by_organization()
        .filter(&org)
        .filter(|row| row.commit_sequence == commit.sequence)
        .map(|row| row.table_name)
        .collect();
    for table in [
        "sale_order",
        "record_custom_field_value",
        "import_job",
        "business_change",
    ] {
        if !changes.iter().any(|change| change == table) {
            return Err(format!("durable workbook revision is missing {table}"));
        }
    }

    ctx.db
        .sale_order()
        .id()
        .update(crate::sales::sales_core::SaleOrder {
            reference: Some("ERP edit".into()),
            ..order
        });
    if submit(
        '5',
        'c',
        2,
        vec![row("order-A", 5, "Conflicting name", "Next")],
    )
    .is_ok()
        || read_order()?.reference.as_deref() != Some("ERP edit")
        || read_field()?.value_json != r#""Wholesale""#
        || receipt(3).is_ok()
    {
        return Err("conflicting workbook apply overwrote local draft changes".into());
    }
    Ok(())
}
