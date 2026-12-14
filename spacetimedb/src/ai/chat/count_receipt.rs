//! An optional return address for a reviewed count. The intent carries no chat
//! content, and knowing a session key never authorizes a write to that session.

use super::{
    ai_chat_message, authorize_chat_company, check_permission, owned_session, persist_message,
    valid_session_key, AiChatSession, AppendAiChatMessageParams,
};
use crate::inventory::{
    cycle_count::StockCountSheet,
    warehouse_sync::{CreateWarehouseSyncIntentParams, WarehouseSyncIntent},
};
use spacetimedb::{Identity, ReducerContext};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ChatOrigin {
    session_key: String,
    message_id: String,
}

fn origin(op: &str, metadata: Option<&str>) -> Result<Option<(String, u64)>, String> {
    // Older intents can have opaque metadata and have no chat destination.
    let Some(mut data) = metadata.and_then(|m| serde_json::from_str::<serde_json::Value>(m).ok())
    else {
        return Ok(None);
    };
    let Some(value) = data.get_mut("chatOrigin").map(serde_json::Value::take) else {
        return Ok(None);
    };
    if op != "cycle_count_line" || data["review"] != "manager" {
        return Err("only a reviewed count can return to chat".into());
    }
    let invalid = "invalid count chat origin";
    let address: ChatOrigin = serde_json::from_value(value).map_err(|_| invalid)?;
    let id = address.message_id.parse::<u64>().map_err(|_| invalid)?;
    if !valid_session_key(&address.session_key) || id == 0 || id.to_string() != address.message_id {
        return Err(invalid.into());
    }
    Ok(Some((address.session_key, id)))
}

fn destination(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    key: &str,
    message_id: u64,
) -> Result<AiChatSession, String> {
    authorize_chat_company(ctx, org, company)?;
    check_permission(ctx, org, "ai_chat_session", "read")?;
    check_permission(ctx, org, "ai_chat_message", "read")?;
    check_permission(ctx, org, "ai_chat_message", "create")?;
    check_permission(ctx, org, "warehouse_sync_intent", "read")?;
    let session = owned_session(ctx, org, company, key)?;
    if session.archived
        || !ctx
            .db
            .ai_chat_message()
            .ai_chat_message_by_thread_id()
            .filter((org, company, ctx.sender(), key, message_id))
            .any(|message| {
                message.status == "completed"
                    && matches!(message.role.as_str(), "user" | "assistant")
            })
    {
        return Err("count chat origin is unavailable".into());
    }
    Ok(session)
}

pub(crate) fn validate_count_chat_origin(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    params: &CreateWarehouseSyncIntentParams,
) -> Result<(), String> {
    if let Some((key, id)) = origin(&params.op_type, params.metadata.as_deref())? {
        destination(ctx, org, company, &key, id)?;
    }
    Ok(())
}

fn receipt_turn(intent: &WarehouseSyncIntent, actor: Identity) -> Option<String> {
    // The public append reducer accepts UUIDs only. This namespace is reserved
    // for receipts and cannot complete or overwrite an ordinary assistant turn.
    (intent.id != 0
        && intent.create_uid == actor
        && intent.write_uid == actor
        && intent.op_type == "cycle_count_line"
        && intent.status == "applied"
        && intent.applied_at.is_some()
        && intent.last_error.is_none())
    .then(|| format!("warehouse-count:{}", intent.id))
}

/// Called with the saved receipt in the same transaction as the count. Lost
/// access or an archived thread suppresses delivery without undoing inventory.
pub(crate) fn append_count_receipt(
    ctx: &ReducerContext,
    intent: &WarehouseSyncIntent,
    posted: Option<&StockCountSheet>,
) {
    let Some(mut turn_id) = receipt_turn(intent, ctx.sender()) else {
        return;
    };
    let Ok(Some((key, message_id))) = origin(&intent.op_type, intent.metadata.as_deref()) else {
        return;
    };
    let org = intent.organization_id;
    let company = intent.company_id;
    let Ok(session) = destination(ctx, org, company, &key, message_id) else {
        return;
    };
    let delivered = |turn: &str| {
        ctx.db
            .ai_chat_message()
            .ai_chat_message_by_turn()
            .filter((org, company, ctx.sender(), &key, turn, "assistant"))
            .next()
            .is_some()
    };
    let mut details = serde_json::json!({
        "intentId": intent.id.to_string(),
        "originMessageId": message_id.to_string(),
    });
    let content = if let Some(sheet) = posted {
        if !delivered(&turn_id)
            || check_permission(ctx, org, "stock_count_sheet", "read").is_err()
            || check_permission(ctx, org, "stock_cycle_count", "read").is_err()
        {
            return;
        }
        turn_id.push_str(":posted");
        details["cycleId"] = sheet.cycle_count_id.to_string().into();
        details["sheetId"] = sheet.id.to_string().into();
        details["status"] = "posted".into();
        format!("Stock adjustments posted for cycle #{}. Warehouse receipt #{} is included in count sheet #{}.",
            sheet.cycle_count_id, intent.id, sheet.id)
    } else {
        format!(
            "Count observation recorded after review (warehouse receipt #{}). Stock adjustments still require posting.",
            intent.id
        )
    };
    if delivered(&turn_id) {
        return;
    }
    let params = AppendAiChatMessageParams {
        session_key: key,
        role: "assistant".into(),
        content,
        sources_json: None,
        ui_context_json: None,
        model: None,
        duration_ms: None,
        status: "completed".into(),
        metadata: Some(serde_json::json!({"warehouseCountReceipt": details}).to_string()),
    };
    persist_message(ctx, session, params, turn_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use spacetimedb::Timestamp;

    #[test]
    fn only_a_reviewed_count_can_route_to_an_explicit_saved_message() {
        let parse = |value: &str| origin("cycle_count_line", Some(value));
        for legacy in ["opaque", "{}", r#"{"review":"manager"}"#] {
            assert_eq!(parse(legacy), Ok(None));
        }
        let valid = r#"{"review":"manager","chatOrigin":{"sessionKey":"chat_1","messageId":"18446744073709551615"}}"#;
        assert_eq!(parse(valid), Ok(Some(("chat_1".into(), u64::MAX))));
        assert!(origin("barcode_scan", Some(valid)).is_err());
        for malformed in [
            valid.replace("manager", "staff"),
            valid.replace("chat_1", "other/chat"),
            valid.replace("chat_1", " chat_1 "),
            valid.replace("18446744073709551615", "01"),
            valid.replace("18446744073709551615", "0"),
            valid.replace("18446744073709551615", "18446744073709551616"),
            valid.replace("\"sessionKey\"", "\"actor\":\"other\",\"sessionKey\""),
        ] {
            assert!(parse(&malformed).is_err());
        }
    }

    #[test]
    fn a_verified_owner_receipt_has_one_stable_server_only_turn() {
        let actor = Identity::from_byte_array([1; 32]);
        let other = Identity::from_byte_array([2; 32]);
        let now = Timestamp::from_micros_since_unix_epoch(42);
        let mut row = WarehouseSyncIntent {
            id: 8,
            organization_id: 1,
            company_id: 2,
            warehouse_id: 3,
            op_type: "cycle_count_line".into(),
            status: "applied".into(),
            idempotency_key: "request".into(),
            device_id: Some("device".into()),
            payload: "{}".into(),
            last_error: None,
            attempt_count: 1,
            applied_at: Some(now),
            create_uid: actor,
            create_date: now,
            write_uid: actor,
            write_date: now,
            metadata: None,
        };
        let turn = receipt_turn(&row, actor).unwrap();
        assert_eq!(receipt_turn(&row, actor).as_deref(), Some(turn.as_str()));
        assert!(!super::super::valid_turn_id(&turn));
        assert!(receipt_turn(&row, other).is_none());
        row.write_uid = other;
        assert!(receipt_turn(&row, actor).is_none());
        row.write_uid = actor;
        row.applied_at = None;
        assert!(receipt_turn(&row, actor).is_none());
        row.applied_at = Some(now);
        for status in ["pending", "failed", "rejected"] {
            row.status = status.into();
            assert!(receipt_turn(&row, actor).is_none());
        }
    }
}
