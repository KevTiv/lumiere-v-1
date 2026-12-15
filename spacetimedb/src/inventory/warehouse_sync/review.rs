//! An opt-in review covers one immutable count intent. Only the original
//! employee may record the line after approval. Posting is a separate action.
use super::*;
use crate::core::permissions::role;
use crate::core::users::user_organization;
use crate::hr::employees::hr_employee;
use crate::inventory::cycle_count::StockCountSheet;
use crate::workflow::authorization::{require_actor_permission, validate_workflow_sod};
use serde_json::Value;

pub(super) const WAITING: &str = "awaiting_approval";
pub(super) const APPROVED: &str = "approved";

fn eligible(ctx: &ReducerContext, org: u64, company: u64, actor: Identity) -> Result<(), String> {
    require_workflow_company_access(ctx, org, company, actor)?;
    validate_workflow_sod(ctx, org, actor, ctx.timestamp)?;
    for (resource, action) in [
        ("stock_cycle_count", "write"),
        ("stock_picking", "write"),
        ("warehouse_sync_intent", "read"),
    ] {
        require_actor_permission(ctx, org, actor, resource, action)?;
    }
    Ok(())
}

fn reviewer(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    employee: Identity,
) -> Result<Identity, String> {
    let mut staff = ctx
        .db
        .hr_employee()
        .employee_by_company()
        .filter(company)
        .filter(|row| {
            row.organization_id == org
                && row.user_id == Some(employee)
                && row.is_active
                && row.deleted_at.is_none()
                && row.date_terminated.is_none()
        });
    let manager = staff.next().and_then(|row| row.parent_id);
    if staff.next().is_some() {
        return Err("Ambiguous employee assignment for count review".into());
    }
    // Never let a device select its reviewer. Do not silently reroute a broken
    // manager link. A company with no direct manager can use a single owner.
    let assigned = if let Some(id) = manager {
        ctx.db
            .hr_employee()
            .id()
            .find(id)
            .filter(|row| {
                row.organization_id == org
                    && row.company_id == company
                    && row.is_active
                    && row.deleted_at.is_none()
                    && row.date_terminated.is_none()
            })
            .and_then(|row| row.user_id)
            .ok_or("Count manager is unavailable")?
    } else {
        let mut owners = ctx
            .db
            .user_organization()
            .user_org_by_org()
            .filter(org)
            .filter(|row| {
                row.is_active
                    && row.company_id.is_none_or(|id| id == company)
                    && row.user_identity != employee
                    && ctx.db.role().id().find(row.role_id).is_some_and(|r| {
                        r.organization_id == org && r.is_active && r.is_system && r.name == "owner"
                    })
            });
        let owner = owners
            .next()
            .ok_or("No count reviewer assigned")?
            .user_identity;
        if owners.any(|row| row.user_identity != owner) {
            return Err("Assign a direct manager for count review".into());
        }
        owner
    };
    if assigned == employee {
        return Err("Count review requires a different employee".into());
    }
    eligible(ctx, org, company, assigned)?;
    Ok(assigned)
}

fn request(data: Option<&str>) -> Result<Option<Value>, String> {
    let Some(value) = data.and_then(|s| serde_json::from_str::<Value>(s).ok()) else {
        return Ok(None); // Existing opaque metadata is unrelated to approval.
    };
    if value.get("reviewer").is_some() {
        return Err("Count reviewers are assigned by the server".into());
    }
    if value.get("review").is_none() && value.get("chatOrigin").is_none() {
        return Ok(None);
    }
    if value["review"] != "manager"
        || !value.as_object().is_some_and(|fields| {
            fields
                .keys()
                .all(|k| matches!(k.as_str(), "review" | "chatOrigin"))
        })
    {
        return Err("Invalid count review request".into());
    }
    Ok(Some(value))
}

pub(super) fn same_request(saved: Option<&str>, proposed: Option<&str>) -> Result<bool, String> {
    let Some(value) = request(proposed)? else {
        return Ok(saved == proposed);
    };
    let Some(mut original) = saved.and_then(|s| serde_json::from_str::<Value>(s).ok()) else {
        return Ok(false);
    };
    let Some(fields) = original.as_object_mut() else {
        return Ok(false);
    };
    fields.remove("countSheetId");
    Ok(fields.remove("reviewer").is_some() && original == value)
}

pub(super) fn write_count_line(
    ctx: &ReducerContext,
    mut line: PreparedCountLine,
    intent: &mut WarehouseSyncIntent,
) -> AuditLogParams {
    let metadata = intent
        .metadata
        .as_deref()
        .filter(|_| intent.status == APPROVED)
        .and_then(|value| serde_json::from_str::<Value>(value).ok())
        .filter(|value| value["chatOrigin"].is_object());
    let linked = metadata.is_some() && line.link_reviewed_intent(intent.id);
    let audit = write_cycle_count_line(ctx, line);
    if let Some(mut metadata) = metadata.filter(|_| linked) {
        metadata["countSheetId"] = audit.record_id.into();
        intent.metadata = Some(metadata.to_string());
    }
    audit
}

/// Only the posting transaction has the processed rows. A sheet's optional
/// metadata alone cannot identify a valid receipt, even when supplied online.
pub(in crate::inventory) fn notify_posted_count(
    ctx: &ReducerContext,
    company: u64,
    sheet: &StockCountSheet,
) {
    if sheet.counted_by != Some(ctx.sender())
        || !sheet.is_processed
        || sheet.processed_at != Some(ctx.timestamp)
    {
        return;
    }
    let Some(id) = sheet
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|data| data["warehouseIntentId"].as_u64())
    else {
        return;
    };
    let Ok(intent) = scoped_intent(ctx, sheet.organization_id, company, id) else {
        return;
    };
    let Some(saved) = intent
        .metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
    else {
        return;
    };
    if intent.create_uid != ctx.sender()
        || intent.applied_at != sheet.counted_at
        || saved["countSheetId"].as_u64() != Some(sheet.id)
        || saved["reviewer"].as_str().is_none_or(|reviewer| {
            reviewer.len() != 64 || reviewer == ctx.sender().to_hex().to_string()
        })
    {
        return;
    }
    let Ok(Command::Count {
        cycle_id,
        params,
        base_expected_qty: Some(expected),
        ..
    }) = parse_command(
        &intent.op_type,
        &intent.payload,
        intent.device_id.as_deref(),
    )
    else {
        return;
    };
    if cycle_id == sheet.cycle_count_id
        && params.location_id == sheet.location_id
        && params.product_id == sheet.product_id
        && params.lot_id == sheet.lot_id
        && params.uom_id == sheet.uom_id
        && params.qty_counted == sheet.counted_qty
        && expected == sheet.expected_qty
    {
        crate::ai::chat::append_count_receipt(ctx, &intent, Some(sheet));
    }
}

pub(super) fn assign(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    params: &CreateWarehouseSyncIntentParams,
    command: &Command,
) -> Result<Option<String>, String> {
    let Some(mut value) = request(params.metadata.as_deref())? else {
        return Ok(None);
    };
    if !matches!(
        command,
        Command::Count {
            base_revision: Some(_),
            base_expected_qty: Some(_),
            ..
        }
    ) || params.device_id.is_none()
    {
        return Err("Review requires a device, count revision and stock baseline".into());
    }
    crate::ai::chat::validate_count_chat_origin(ctx, org, company, params)?;
    let assigned = reviewer(ctx, org, company, ctx.sender())?;
    value["reviewer"] = Value::String(assigned.to_hex().to_string());
    Ok(Some(value.to_string()))
}

pub(super) fn current(
    ctx: &ReducerContext,
    intent: &WarehouseSyncIntent,
) -> Result<Identity, String> {
    let assigned = reviewer(
        ctx,
        intent.organization_id,
        intent.company_id,
        intent.create_uid,
    )?;
    let saved = intent
        .metadata
        .as_ref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    if intent.op_type != "cycle_count_line"
        || !saved.is_some_and(|m| {
            m["review"] == "manager" && m["reviewer"] == assigned.to_hex().to_string()
        })
    {
        return Err("conflict: count reviewer changed".into());
    }
    Ok(assigned)
}

pub(super) fn decide(
    ctx: &ReducerContext,
    mut intent: WarehouseSyncIntent,
    approve: bool,
) -> Result<(), String> {
    let org = intent.organization_id;
    let company = intent.company_id;
    if intent.create_uid == ctx.sender()
        || current(ctx, &intent)? != ctx.sender()
        || caller_delegated_company_scope(ctx, org).is_some_and(|id| id != company)
    {
        return Err("Count review is not assigned to this account".into());
    }
    check_permission(ctx, org, "stock_cycle_count", "write")?;
    require_workflow_company_access(ctx, org, company, intent.create_uid)?;
    let status = if approve { APPROVED } else { "failed" };
    if intent.status == status && intent.write_uid == ctx.sender() {
        return Ok(());
    }
    if intent.status != WAITING {
        return Err("Count review is no longer open".into());
    }
    intent.write_uid = ctx.sender();
    intent.write_date = ctx.timestamp;
    intent.status = status.into();
    if !approve {
        intent.last_error = Some("Rejected by manager".into());
    }
    let audit = AuditLogParams {
        company_id: Some(company),
        table_name: "warehouse_sync_intent",
        record_id: intent.id,
        action: "UPDATE",
        old_values: Some(serde_json::json!({"status":WAITING}).to_string()),
        new_values: Some(
            serde_json::json!({"status":status, "reviewer":ctx.sender().to_hex().to_string(),
            "idempotency_key":intent.idempotency_key})
            .to_string(),
        ),
        changed_fields: vec!["status".into(), "last_error".into()],
        metadata: None,
    };
    ctx.db.warehouse_sync_intent().id().update(intent);
    if approve {
        write_business_audit(ctx, org, "apply_warehouse_sync_intent", audit)
    } else {
        write_business_audit(ctx, org, "fail_warehouse_sync_intent", audit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reviewer_is_server_assigned_and_replays_cannot_strip_review_or_change_chat() {
        let original = r#"{"review":"manager","reviewer":"ab","chatOrigin":{"sessionKey":"one","messageId":"1"}}"#;
        let correct = r#"{"review":"manager","chatOrigin":{"sessionKey":"one","messageId":"1"}}"#;
        assert!(same_request(Some(original), Some(correct)).unwrap());
        let bound = original.replace("\"reviewer\"", "\"countSheetId\":77,\"reviewer\"");
        assert!(same_request(Some(&bound), Some(correct)).unwrap());
        assert!(request(Some(r#"{"review":"manager","countSheetId":77}"#)).is_err());
        assert!(!same_request(Some(original), None).unwrap());
        assert!(!same_request(Some(original), Some(&correct.replace("one", "two"))).unwrap());
        assert!(same_request(Some(original), Some(original)).is_err());
        assert!(request(Some(r#"{"review":"auto"}"#)).is_err());
        assert!(request(Some(r#"{"chatOrigin":{}}"#)).is_err());
        assert!(same_request(Some("capture"), Some("capture")).unwrap());
    }
}
