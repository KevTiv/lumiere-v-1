//! Exercise the real warehouse reducers and receipts within the inventory harness.
use crate::inventory::barcode::barcode_scan;
use crate::inventory::cycle_count::{
    create_cycle_count_plan, post_cycle_count_adjustments, start_cycle_count_session,
    stock_count_sheet, stock_cycle_count, validate_cycle_count, CreateCycleCountPlanParams,
};
use crate::inventory::product::product;
use crate::inventory::stock::stock_quant;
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
    fixture.seed_additional_admin(ctx)?;
    let reviewed = |key: &str| CreateWarehouseSyncIntentParams {
        metadata: Some(r#"{"review":"manager"}"#.into()),
        ..command(key, "cycle_count_line", count(90.0, 100.0, revision))
    };
    let proposal = reviewed("review");
    create(proposal.clone())?;
    let waiting = receipt("review")?;
    create(proposal.clone())?;
    if waiting.status != "awaiting_approval"
        || apply(waiting.id).is_ok()
        || fail(waiting.id, "self reject").is_ok()
        || create(CreateWarehouseSyncIntentParams {
            metadata: None,
            ..proposal.clone()
        })
        .is_ok()
        || create(CreateWarehouseSyncIntentParams {
            metadata: waiting.metadata.clone(),
            ..reviewed("forged")
        })
        .is_ok()
        || create(CreateWarehouseSyncIntentParams {
            device_id: None,
            ..reviewed("no-device")
        })
        .is_ok()
    {
        return Err("unreviewed or forged count was accepted".into());
    }
    // A harness reducer has a fixed sender. Model a second employee's
    // pending row to exercise the real manager decision with that sender.
    let other = Identity::__dummy();
    let assigned_to_caller = |mut row: WarehouseSyncIntent| {
        row.create_uid = other;
        row.write_uid = other;
        row.metadata = Some(
            json!({"review":"manager","reviewer":ctx.sender().to_hex().to_string()}).to_string(),
        );
        ctx.db.warehouse_sync_intent().id().update(row);
    };
    create(reviewed("rejected"))?;
    let rejected = receipt("rejected")?;
    let rejected_id = rejected.id;
    assigned_to_caller(rejected);
    fail(rejected_id, "Rejected by manager")?;
    fail(rejected_id, "Rejected by manager")?;
    if receipt("rejected")?.status != "failed" || apply(rejected_id).is_ok() {
        return Err("rejected count could be approved".into());
    }
    assigned_to_caller(waiting.clone());
    apply(waiting.id)?;
    apply(waiting.id)?;
    let decision = receipt("review")?;
    if decision.status != "approved"
        || decision.write_uid != ctx.sender()
        || decision.applied_at.is_some()
        || decision.attempt_count != 0
        || ctx
            .db
            .stock_count_sheet()
            .count_sheet_by_cycle()
            .filter(cycle_id)
            .next()
            .is_some()
    {
        return Err("manager approval wrote a count or lost the decision".into());
    }
    // Restore the requester's perspective, preserving the manager's decision.
    ctx.db
        .warehouse_sync_intent()
        .id()
        .update(WarehouseSyncIntent {
            status: decision.status,
            write_uid: other,
            ..waiting
        });
    let mut invalid_lot = count(90.0, 100.0, revision);
    invalid_lot["lot_id"] = json!("invalid");
    if create(command("invalid", "cycle_count_line", invalid_lot)).is_ok() {
        return Err("invalid lot ID silently became untracked stock".into());
    }
    for (key, body) in [
        ("stale-time", count(90.0, 100.0, revision - 1)),
        ("stale-qty", count(90.0, 101.0, revision)),
        ("review", count(90.0, 100.0, revision)),
        ("competing", count(80.0, 100.0, revision)),
    ] {
        let params = if key == "review" {
            proposal.clone()
        } else {
            command(key, "cycle_count_line", body)
        };
        create(params.clone())?;
        let id = receipt(key)?.id;
        apply(id)?;
        create(params)?;
        let result = receipt(key)?;
        if key == "review" {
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
    let stock = || {
        ctx.db
            .stock_quant()
            .quant_by_product()
            .filter(fixture.product_id)
            .filter(|q| {
                q.organization_id == org
                    && q.company_id == company
                    && q.location_id == fixture.location_id
            })
            .map(|q| (q.id, q.quantity))
            .collect::<Vec<_>>()
    };
    validate_cycle_count(ctx, org, company, cycle_id)?;
    let before = stock();
    let [(quant_id, 100.0)] = before.as_slice() else {
        return Err("count or validation changed stock before posting".into());
    };
    post_cycle_count_adjustments(ctx, org, company, cycle_id)?;
    apply(receipt("review")?.id)?;
    if post_cycle_count_adjustments(ctx, org, company, cycle_id).is_ok()
        || stock() != vec![(*quant_id, 90.0)]
        || !ctx
            .db
            .stock_count_sheet()
            .id()
            .find(line.id)
            .is_some_and(|s| s.is_processed)
        || receipt("review")?.attempt_count != 1
    {
        return Err("a reviewed count must adjust the original quant exactly once".into());
    }
    Ok(())
}
