//! Exercise the real warehouse reducers and receipts within the inventory harness.
use crate::inventory::barcode::barcode_scan;
use crate::inventory::cycle_count::{
    create_cycle_count_plan, start_cycle_count_session, stock_count_sheet, stock_cycle_count,
    CreateCycleCountPlanParams,
};
use crate::inventory::product::product;
use crate::inventory::warehouse::warehouse;
use crate::inventory::warehouse_sync::{
    apply_warehouse_sync_intent, create_warehouse_sync_intent, fail_warehouse_sync_intent,
    warehouse_sync_intent, CreateWarehouseSyncIntentParams, FailWarehouseSyncIntentParams,
    WarehouseSyncIntent,
};
use crate::test_harness::OrgFixture;
use serde_json::json;
use spacetimedb::{Identity, ReducerContext};

pub(super) fn test_warehouse_guards(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let device = Some("device-a".to_string());
    let command = |key: &str, op: &str, body: serde_json::Value| CreateWarehouseSyncIntentParams {
        warehouse_id: fixture.warehouse_id,
        op_type: op.into(),
        idempotency_key: key.into(),
        device_id: device.clone(),
        payload: body.to_string(),
        metadata: Some("capture".into()),
    };
    let receipt = |key: &str| {
        ctx.db
            .warehouse_sync_intent()
            .warehouse_sync_intent_by_key()
            .filter(key)
            .find(|row| row.organization_id == org)
            .ok_or_else(|| format!("missing warehouse receipt {key}"))
    };
    let create = |params| create_warehouse_sync_intent(ctx, org, company, params);
    let apply = |id| apply_warehouse_sync_intent(ctx, org, company, id);
    let fail = |id, reason: &str| {
        fail_warehouse_sync_intent(
            ctx,
            org,
            company,
            id,
            FailWarehouseSyncIntentParams {
                last_error: reason.into(),
                metadata: Some("failure".into()),
            },
        )
    };

    let scan = command("replay", "barcode_scan", json!({"barcode": "missing"}));
    create(scan.clone())?;
    for changed in [
        CreateWarehouseSyncIntentParams {
            payload: format!("{} ", scan.payload),
            ..scan.clone()
        },
        CreateWarehouseSyncIntentParams {
            device_id: Some("device-b".into()),
            ..scan.clone()
        },
        CreateWarehouseSyncIntentParams {
            metadata: None,
            ..scan.clone()
        },
    ] {
        if !matches!(create(changed), Err(err) if err.starts_with("conflict:")) {
            return Err("warehouse replay accepted a different envelope".into());
        }
    }

    // Existing receipts remain bound to their original scope, even for an administrator.
    let original = receipt("replay")?;
    for foreign in [
        WarehouseSyncIntent {
            create_uid: Identity::from_byte_array([0x9a; 32]),
            ..original.clone()
        },
        WarehouseSyncIntent {
            company_id: u64::MAX,
            ..original.clone()
        },
        WarehouseSyncIntent {
            warehouse_id: u64::MAX,
            ..original.clone()
        },
    ] {
        ctx.db.warehouse_sync_intent().id().update(foreign);
        if !matches!(create(scan.clone()), Err(err) if err.starts_with("conflict:"))
            || apply(original.id).is_ok()
            || fail(original.id, "denied").is_ok()
        {
            return Err("warehouse replay crossed actor or company/warehouse scope".into());
        }
    }
    let id = original.id;
    ctx.db.warehouse_sync_intent().id().update(original);
    let mut wh = ctx
        .db
        .warehouse()
        .id()
        .find(fixture.warehouse_id)
        .ok_or("warehouse")?;
    wh.is_active = false;
    ctx.db.warehouse().id().update(wh);
    if create(scan.clone()).is_ok() || apply(id).is_ok() || fail(id, "denied").is_ok() {
        return Err("receipt accepted an inactive warehouse".into());
    }
    let mut wh = ctx
        .db
        .warehouse()
        .id()
        .find(fixture.warehouse_id)
        .ok_or("warehouse")?;
    wh.is_active = true;
    ctx.db.warehouse().id().update(wh);

    fail(id, "operator cancelled")?;
    fail(id, "operator cancelled")?;
    create(scan)?;
    let failed = receipt("replay")?;
    if failed.status != "failed"
        || failed.attempt_count != 1
        || failed.metadata.as_deref() != Some("capture")
        || apply(id).is_ok()
        || fail(id, "replacement").is_ok()
    {
        return Err("failed receipt or its original metadata changed on retry".into());
    }

    for invalid in [
        json!({"barcode":"x","quantity":0}),
        json!({"barcode":"x","device_id":"device-b"}),
        json!({"barcode":"x","uom_id":"18446744073709551616"}),
        json!({"barcode":"x","context_id":"01"}),
    ] {
        if create(command("invalid", "barcode_scan", invalid)).is_ok() {
            return Err("invalid barcode input was queued".into());
        }
    }
    create(command(
        "unresolved",
        "barcode_scan",
        json!({"barcode":"missing"}),
    ))?;
    apply(receipt("unresolved")?.id)?;
    if receipt("unresolved")?.status != "failed"
        || ctx
            .db
            .barcode_scan()
            .barcode_scan_by_org()
            .filter(org)
            .next()
            .is_some()
    {
        return Err("unresolved sync scan was persisted or acknowledged".into());
    }

    create_cycle_count_plan(
        ctx,
        org,
        company,
        fixture.location_id,
        CreateCycleCountPlanParams {
            name: Some("Warehouse replay".into()),
            count_by: "location".into(),
            frequency: "manual".into(),
            tolerance_percentage: 0.0,
            tolerance_value: 0.0,
            next_count_date: None,
            user_id: None,
            team_id: None,
            product_ids: vec![],
            product_category_ids: vec![],
            reason: None,
            notes: None,
            metadata: None,
        },
    )?;
    let cycle_id = ctx
        .db
        .stock_cycle_count()
        .cycle_count_by_org()
        .filter(org)
        .find(|c| c.name == "Warehouse replay")
        .ok_or("cycle")?
        .id;
    start_cycle_count_session(ctx, org, company, cycle_id)?;
    let cycle = ctx
        .db
        .stock_cycle_count()
        .id()
        .find(cycle_id)
        .ok_or("started cycle")?;
    let product = ctx
        .db
        .product()
        .id()
        .find(fixture.product_id)
        .ok_or("product")?;
    let revision = cycle.updated_at.to_micros_since_unix_epoch();
    let count = |qty: f64, expected: f64, base: i64| {
        json!({
            "cycle_count_id": cycle_id.to_string(),
            "product_id": product.id.to_string(),
            "location_id": fixture.location_id.to_string(),
            "qty_counted": qty,
            "uom_id": product.uom_id.to_string(),
            "base_cycle_updated_at_micros": base.to_string(),
            "base_expected_qty": expected,
        })
    };
    let mut invalid_lot = count(90.0, 100.0, revision);
    invalid_lot["lot_id"] = json!("invalid");
    if create(command("invalid", "cycle_count_line", invalid_lot)).is_ok() {
        return Err("invalid lot ID silently became untracked stock".into());
    }
    for (key, body) in [
        ("stale-time", count(90.0, 100.0, revision - 1)),
        ("stale-qty", count(90.0, 101.0, revision)),
        ("accepted", count(90.0, 100.0, revision)),
        ("competing", count(80.0, 100.0, revision)),
    ] {
        let params = command(key, "cycle_count_line", body);
        create(params.clone())?;
        let id = receipt(key)?.id;
        apply(id)?;
        create(params)?;
        let result = receipt(key)?;
        if key == "accepted" {
            apply(id)?;
            if result.status != "applied" || fail(id, "overwrite").is_ok() {
                return Err(format!(
                    "valid count rejected or overwritten: {:?}",
                    result.last_error
                ));
            }
        } else if result.status != "failed"
            || result.applied_at.is_some()
            || !result
                .last_error
                .is_some_and(|e| e.starts_with("conflict:"))
            || apply(id).is_ok()
        {
            return Err(format!("expected a terminal conflict for {key}"));
        }
        if receipt(key)?.attempt_count != 1 {
            return Err("replays changed the attempt count".into());
        }
    }
    let mut lines = ctx
        .db
        .stock_count_sheet()
        .count_sheet_by_cycle()
        .filter(cycle_id);
    let line = lines.next().ok_or("missing count sheet")?;
    if lines.next().is_some() || line.expected_qty != 100.0 || line.counted_qty != 90.0 {
        return Err("stale or competing count changed the committed count".into());
    }
    Ok(())
}
