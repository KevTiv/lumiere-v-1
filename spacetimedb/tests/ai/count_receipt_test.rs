//! Count observation and final posting are distinct, replay-safe replies.
use super::evidence_provenance_test::seed_chat_session;
use crate::ai::chat::{
    ai_chat_message, append_ai_chat_message, append_count_receipt, archive_ai_chat_session,
    validate_count_chat_origin, AppendAiChatMessageParams,
};
use crate::inventory::cycle_count::{
    create_cycle_count_plan, post_cycle_count_adjustments, start_cycle_count_session,
    stock_count_sheet, stock_cycle_count, validate_cycle_count, CreateCycleCountPlanParams,
};
use crate::inventory::product::product;
use crate::inventory::warehouse_sync::{
    apply_warehouse_sync_intent, create_warehouse_sync_intent, warehouse_sync_intent,
    CreateWarehouseSyncIntentParams, WarehouseSyncIntent,
};
use crate::test_harness::OrgFixture;
use serde_json::json;
use spacetimedb::{Identity, ReducerContext};

pub(super) fn test_count_receipt(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let key = format!("count-{}", org);
    let other = format!("other-{}", org);
    seed_chat_session(ctx, org, company, &key)?;
    seed_chat_session(ctx, org, company, &other)?;
    append_ai_chat_message(
        ctx,
        org,
        company,
        AppendAiChatMessageParams {
            session_key: key.clone(),
            role: "user".into(),
            content: "Check this count".into(),
            sources_json: None,
            ui_context_json: None,
            model: None,
            duration_ms: None,
            status: "completed".into(),
            metadata: None,
        },
    )?;
    let message_id = ctx
        .db
        .ai_chat_message()
        .ai_chat_message_by_session_key()
        .filter(&key)
        .find(|message| {
            message.created_by == ctx.sender()
                && message.organization_id == org
                && message.company_id == company
                && message.role == "user"
        })
        .ok_or("count origin missing")?
        .id;
    let metadata = |session: &str| {
        json!({
            "review":"manager",
            "chatOrigin":{"sessionKey":session,"messageId":message_id.to_string()}
        })
    };
    create_cycle_count_plan(
        ctx,
        org,
        company,
        fixture.location_id,
        CreateCycleCountPlanParams {
            name: Some(key.clone()),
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
        .find(|cycle| cycle.name == key)
        .ok_or("count missing")?
        .id;
    start_cycle_count_session(ctx, org, company, cycle_id)?;
    let cycle = ctx
        .db
        .stock_cycle_count()
        .id()
        .find(cycle_id)
        .ok_or("count not started")?;
    let product = ctx
        .db
        .product()
        .id()
        .find(fixture.product_id)
        .ok_or("product missing")?;
    let params = |session: &str| CreateWarehouseSyncIntentParams {
        warehouse_id: fixture.warehouse_id,
        op_type: "cycle_count_line".into(),
        idempotency_key: key.clone(),
        device_id: Some("example-device".into()),
        payload: json!({
            "cycle_count_id":cycle_id.to_string(), "product_id":product.id.to_string(),
            "location_id":fixture.location_id.to_string(), "uom_id":product.uom_id.to_string(),
            "qty_counted":90.0, "base_expected_qty":100.0,
            "base_cycle_updated_at_micros":cycle.updated_at.to_micros_since_unix_epoch().to_string()
        })
        .to_string(),
        metadata: Some(metadata(session).to_string()),
    };
    if validate_count_chat_origin(ctx, org, company, &params(&other)).is_ok() {
        return Err("message in a different thread was accepted".into());
    }
    let input = params(&key);
    validate_count_chat_origin(ctx, org, company, &input)?;
    fixture.seed_additional_admin(ctx)?;
    create_warehouse_sync_intent(ctx, org, company, input.clone())?;
    let pending = ctx
        .db
        .warehouse_sync_intent()
        .warehouse_sync_intent_by_key()
        .filter(&key)
        .find(|row| row.organization_id == org && row.company_id == company)
        .ok_or("chat count intent missing")?;
    // One reducer invocation has one sender. The inventory fixture separately
    // exercises the manager's decision. Here the original employee resumes.
    let id = pending.id;
    ctx.db
        .warehouse_sync_intent()
        .id()
        .update(WarehouseSyncIntent {
            status: "approved".into(),
            write_uid: Identity::__dummy(),
            ..pending
        });
    let replies = || {
        ctx.db
            .ai_chat_message()
            .ai_chat_message_by_org()
            .filter(&org)
            .filter(|message| message.role == "assistant")
            .collect::<Vec<_>>()
    };
    archive_ai_chat_session(ctx, org, company, key.clone(), true)?;
    if validate_count_chat_origin(ctx, org, company, &input).is_ok() {
        return Err("archived chat accepted a count".into());
    }
    archive_ai_chat_session(ctx, org, company, key.clone(), false)?;
    apply_warehouse_sync_intent(ctx, org, company, id)?;
    let receipt = ctx
        .db
        .warehouse_sync_intent()
        .id()
        .find(id)
        .ok_or("receipt missing")?;
    create_warehouse_sync_intent(ctx, org, company, input)?;
    let rows = replies();
    let [message] = rows.as_slice() else {
        return Err("count receipt must append exactly one reply".into());
    };
    let expected = json!({"warehouseCountReceipt":{
        "intentId":receipt.id.to_string(),"originMessageId":message_id.to_string()
    }});
    if message.session_key != key
        || message.created_by != ctx.sender()
        || message.company_id != company
        || message.metadata != Some(expected.to_string())
    {
        return Err("count receipt lost its exact chat binding".into());
    }
    append_count_receipt(ctx, &receipt, None);
    validate_cycle_count(ctx, org, company, cycle_id)?;
    if replies().len() != 1 {
        return Err("validation was reported as posting".into());
    }
    post_cycle_count_adjustments(ctx, org, company, cycle_id)?;
    let sheet = ctx
        .db
        .stock_count_sheet()
        .count_sheet_by_cycle()
        .filter(cycle_id)
        .find(|line| line.product_id == product.id && line.is_processed)
        .ok_or("posted count sheet missing")?;
    let posted = json!({"warehouseCountReceipt":{
        "intentId":id.to_string(),"originMessageId":message_id.to_string(),
        "cycleId":cycle_id.to_string(),"sheetId":sheet.id.to_string(),"status":"posted"
    }})
    .to_string();
    if post_cycle_count_adjustments(ctx, org, company, cycle_id).is_ok() {
        return Err("cycle posted twice".into());
    }
    let after = replies();
    if after.len() != 2
        || !after.iter().any(|row| {
            row.session_key == key
                && row.created_by == ctx.sender()
                && row.metadata.as_ref() == Some(&posted)
        })
    {
        return Err("stock posting lost or duplicated its exact chat receipt".into());
    }
    append_count_receipt(ctx, &receipt, Some(&sheet));
    if replies().len() != 2 {
        return Err("duplicate posting receipt reached the conversation".into());
    }
    Ok(())
}
