//! Exercise chat delivery against saved rows. Inventory owns execution tests.
use super::evidence_provenance_test::seed_chat_session;
use crate::ai::chat::{
    ai_chat_message, append_ai_chat_message, append_count_receipt, archive_ai_chat_session,
    validate_count_chat_origin, AppendAiChatMessageParams,
};
use crate::inventory::warehouse_sync::{
    warehouse_sync_intent, CreateWarehouseSyncIntentParams, WarehouseSyncIntent,
};
use crate::test_harness::OrgFixture;
use serde_json::json;
use spacetimedb::{Identity, ReducerContext, Table};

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
    let params = |session: &str| CreateWarehouseSyncIntentParams {
        warehouse_id: fixture.warehouse_id,
        op_type: "cycle_count_line".into(),
        idempotency_key: key.clone(),
        device_id: Some("example-device".into()),
        payload: "{}".into(),
        metadata: Some(metadata(session).to_string()),
    };
    if validate_count_chat_origin(ctx, org, company, &params(&other)).is_ok() {
        return Err("message in a different thread was accepted".into());
    }
    let input = params(&key);
    validate_count_chat_origin(ctx, org, company, &input)?;
    let mut saved = metadata(&key);
    saved["reviewer"] = json!(Identity::from_byte_array([3; 32]).to_hex().to_string());
    let receipt = ctx.db.warehouse_sync_intent().insert(WarehouseSyncIntent {
        id: 0,
        organization_id: org,
        company_id: company,
        warehouse_id: input.warehouse_id,
        op_type: input.op_type,
        status: "applied".into(),
        idempotency_key: input.idempotency_key,
        device_id: input.device_id,
        payload: input.payload,
        last_error: None,
        attempt_count: 1,
        applied_at: Some(ctx.timestamp),
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: Some(saved.to_string()),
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
    append_count_receipt(ctx, &receipt);
    if !replies().is_empty() {
        return Err("count receipt reached an archived chat".into());
    }
    archive_ai_chat_session(ctx, org, company, key.clone(), false)?;
    append_count_receipt(ctx, &receipt);
    append_count_receipt(ctx, &receipt);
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
    Ok(())
}
