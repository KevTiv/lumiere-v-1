//! An integrated register freezes its counted cash and settlement at submission.
//! Only a different, currently authorized manager can release a pending count.
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use spacetimedb::{ReducerContext, Uuid};

use super::{
    drawer_entries, integrated_register, pos_config, pos_session, register_config, register_money,
    PosConfig, PosSession, RegisterMoney,
};
use crate::accounting::idempotency::{
    accounting_operation_receipt, receipt_id, record_result, replayed_result,
};
use crate::core::access_lifecycle::member_is_admin;
use crate::core::business_changes::{
    capture_business_audit, merge_business_audit_changes, write_business_audit,
};
use crate::core::organization::company;
use crate::core::permissions::{
    canonical_permission_strings, effective_permission_strings, effective_roles,
};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{check_permission, write_audit_log_v2_returning, AuditLogParams};
use crate::types::SessionState;
use crate::workflow::authorization::validate_workflow_sod;

const REQUEST: &str = "request_pos_session_close";
const REVIEW: &str = "review_pos_session_close";
const SET_LIMIT: &str = "set_pos_cash_variance_limit";

fn note(value: &str, required: bool) -> Result<String, String> {
    let text = value.trim();
    if required && text.is_empty() {
        return Err("Supply a reason for this drawer variance or rejection".into());
    }
    if text.chars().count() > 500 {
        return Err("Drawer reason must be at most 500 characters".into());
    }
    Ok(text.to_owned())
}

fn needs_review(variance: i64, limit: i64) -> bool {
    variance.unsigned_abs() > limit as u64
}

fn has_manager_role(permissions: &[String], admin: bool) -> bool {
    admin
        || permissions.iter().any(|permission| {
            matches!(
                permission.as_str(),
                "pos_session:approve" | "pos_session:*" | "pos_session:manage" | "pos_session:all"
            )
        })
}

fn independent(owner: &str, requester: &str, manager: &str) -> Result<(), String> {
    if owner != requester || manager == requester {
        return Err("A different manager must review the cashier's drawer".into());
    }
    Ok(())
}

pub(super) struct Request {
    pub company_id: u64,
    pub variance_reason: String,
    pub request_id: String,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Pending,
    Approved,
    Rejected,
    Closed,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tally {
    counted: f64,
    expected: f64,
    variance: f64,
    limit: f64,
    entries: f64,
    methods: Vec<Value>,
    order_count: u32,
    snapshot: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DrawerClose {
    request_id: String,
    status: Status,
    #[serde(flatten)]
    tally: Tally,
    reason: String,
    requested_by: String,
    requested_at_micros: String,
    reviewed_by: Option<String>,
    reviewed_at_micros: Option<String>,
    review_reason: Option<String>,
}

fn metadata(raw: Option<&str>) -> Result<Map<String, Value>, String> {
    serde_json::from_str(raw.unwrap_or("{}")).map_err(|_| "Invalid POS metadata".into())
}

fn fingerprint(value: Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn authorize_manager(ctx: &ReducerContext, org: u64) -> Result<(), String> {
    check_permission(ctx, org, "pos_config", "write")?;
    check_permission(ctx, org, "pos_session", "approve")?;
    let roles = effective_roles(ctx, org, ctx.sender())?;
    let permissions = canonical_permission_strings(&effective_permission_strings(&roles));
    if !has_manager_role(
        &permissions,
        member_is_admin(ctx, org, ctx.sender(), &roles),
    ) {
        return Err("An active POS approval role or organization administrator is required".into());
    }
    validate_workflow_sod(ctx, org, ctx.sender(), ctx.timestamp)
}

fn require_scope(config: &PosConfig, company_id: u64) -> Result<(), String> {
    if config.company_id != company_id || !integrated_register(config) {
        return Err("Select an integrated POS register in this company".into());
    }
    Ok(())
}

pub(super) fn variance_limit(
    ctx: &ReducerContext,
    config: &PosConfig,
    money: &RegisterMoney,
) -> Result<i64, String> {
    let owner = ctx
        .db
        .company()
        .id()
        .find(&config.company_id)
        .filter(|row| {
            row.organization_id == config.organization_id && row.currency_id == config.currency_id
        })
        .ok_or("Integrated POS requires the company's currency")?;
    let details = metadata(config.metadata.as_deref())?;
    if details
        .get("cashVarianceCurrencyId")
        .is_some_and(|id| id != &owner.currency_id.to_string())
        || details
            .get("cashVarianceDecimals")
            .is_some_and(|places| places.as_u64() != Some(u64::from(money.0)))
    {
        return Err("Drawer limit currency changed. Review the register configuration".into());
    }
    match details.get("cashVarianceLimit") {
        None => Ok(0),
        Some(limit) => money.count(limit.as_f64().ok_or("Invalid POS variance limit")?),
    }
}

pub(super) fn set_limit(
    ctx: &ReducerContext,
    org: u64,
    company_id: u64,
    config_id: u64,
    limit: f64,
) -> Result<(), String> {
    authorize_manager(ctx, org)?;
    let config = register_config(ctx, org, config_id)?;
    require_scope(&config, company_id)?;
    let money = register_money(ctx, &config, true)?;
    let prior = variance_limit(ctx, &config, &money)?;
    let units = money.count(limit)?;
    if prior == units {
        return Ok(());
    }
    if ctx
        .db
        .pos_session()
        .session_by_config()
        .filter(config_id)
        .any(|s| s.state != SessionState::Closed)
    {
        return Err("Close all active sessions before changing the drawer limit".into());
    }
    let limit = money.amount(units)?;
    let mut details = metadata(config.metadata.as_deref())?;
    details.insert("cashVarianceLimit".into(), json!(limit));
    details.insert(
        "cashVarianceCurrencyId".into(),
        json!(config.currency_id.to_string()),
    );
    details.insert("cashVarianceDecimals".into(), json!(money.0));
    let updated = ctx.db.pos_config().id().update(PosConfig {
        metadata: Some(Value::Object(details).to_string()),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..config
    });
    let audit = write_audit_log_v2_returning(
        ctx,
        org,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "pos_config",
            record_id: config_id,
            action: "UPDATE",
            old_values: Some(json!({"cash_variance_limit": money.amount(prior)?}).to_string()),
            new_values: Some(
                json!({"cash_variance_limit": limit, "currency_id": updated.currency_id})
                    .to_string(),
            ),
            changed_fields: vec!["cash_variance_limit".into()],
            metadata: Some(json!({"operation": SET_LIMIT}).to_string()),
        },
    );
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id: org,
            operation_id: "erp.set_pos_cash_variance_limit".to_string(),
            correlation_id: format!("pos-config:{config_id}:limit:{}", audit.id),
            changes: vec![
                RowChange::upsert_stdb_row("pos_config", json!({"id": config_id}), &updated)?,
                RowChange::upsert_stdb_row("audit_log", json!({"id": audit.id}), &audit)?,
            ],
        },
    )
    .map(|_| ())
}

fn load(
    ctx: &ReducerContext,
    org: u64,
    session_id: u64,
) -> Result<(PosSession, PosConfig, RegisterMoney), String> {
    check_permission(ctx, org, "pos_session", "close")?;
    let session = ctx
        .db
        .pos_session()
        .id()
        .find(&session_id)
        .filter(|s| s.organization_id == org)
        .ok_or("Session not found in this organization")?;
    let config = register_config(ctx, org, session.config_id)?;
    let money = register_money(ctx, &config, false)?;
    Ok((session, config, money))
}

fn tally(
    ctx: &ReducerContext,
    session: &PosSession,
    config: &PosConfig,
    money: &RegisterMoney,
    counted: i64,
) -> Result<Tally, String> {
    let totals = drawer_entries(ctx, session, config, money)?;
    let opening = money.count(session.cash_register_balance_start)?;
    let expected = opening.checked_add(totals.cash).ok_or("Drawer overflow")?;
    if expected < 0 {
        return Err("Reconcile the negative drawer balance before closing".into());
    }
    let limit = if integrated_register(config) {
        variance_limit(ctx, config, money)?
    } else {
        0
    };
    let snapshot = fingerprint(json!([
        config.id,
        config.company_id,
        config.currency_id,
        money.0,
        session.id,
        session.order_ids,
        session.order_count,
        opening,
        totals.cash,
        totals.by_method,
        counted,
        limit,
    ]));
    let mut methods = Vec::with_capacity(totals.by_method.len());
    for (id, amount) in totals.by_method {
        methods.push(json!({"methodId": id.to_string(), "net": money.amount(amount)?}));
    }
    Ok(Tally {
        counted: money.amount(counted)?,
        expected: money.amount(expected)?,
        variance: money.amount(counted - expected)?,
        limit: money.amount(limit)?,
        entries: money.amount(totals.cash)?,
        methods,
        order_count: session.order_count,
        snapshot,
    })
}

struct Command {
    operation: &'static str,
    key: String,
    digest: String,
}

impl Command {
    fn replayed(
        &self,
        ctx: &ReducerContext,
        config: &PosConfig,
        session: &PosSession,
    ) -> Result<bool, String> {
        if !Uuid::parse_str(&self.key).is_ok_and(|id| id.to_string() == self.key) {
            return Err("A canonical drawer request UUID is required".into());
        }
        let Some(id) = replayed_result(
            ctx,
            config.organization_id,
            config.company_id,
            self.operation,
            &self.key,
            &self.digest,
        )?
        else {
            return Ok(false);
        };
        let actor = if self.operation == REQUEST {
            session.user_id
        } else {
            ctx.sender()
        };
        let receipt = receipt_id(
            config.organization_id,
            config.company_id,
            self.operation,
            &self.key,
        );
        ctx.db
            .accounting_operation_receipt()
            .id()
            .find(&receipt)
            .filter(|row| row.result_table == "pos_session" && row.created_by == actor)
            .ok_or("Drawer confirmation does not match the original actor")?;
        let details = metadata(session.metadata.as_deref())?;
        if id != session.id
            || details
                .get("drawerClose")
                .and_then(|row| row["requestId"].as_str())
                != Some(&self.key)
        {
            return Err("This drawer request has been superseded".into());
        }
        Ok(true)
    }

    fn record(
        self,
        ctx: &ReducerContext,
        config: &PosConfig,
        id: u64,
    ) -> Result<RowChange, String> {
        let org = config.organization_id;
        let company = config.company_id;
        let receipt = receipt_id(org, company, self.operation, &self.key);
        record_result(
            ctx,
            org,
            company,
            self.operation,
            self.key,
            self.digest,
            "pos_session",
            id,
        );
        let row = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt)
            .ok_or("Missing drawer operation receipt")?;
        RowChange::upsert_stdb_row("accounting_operation_receipt", json!({"id": receipt}), &row)
    }
}

pub(super) fn submit(
    ctx: &ReducerContext,
    org: u64,
    session_id: u64,
    amount: f64,
    request: Option<Request>,
) -> Result<(), String> {
    let (session, config, money) = load(ctx, org, session_id)?;
    if session.user_id != ctx.sender() {
        return Err("Only the session opener can close the session".into());
    }
    check_permission(ctx, org, "pos_session", "write")?;
    let counted = money.count(amount)?;
    let requested_by = ctx.sender().to_hex().to_string();
    let mut reason = String::new();
    let command = if let Some(request) = request {
        require_scope(&config, request.company_id)?;
        reason = note(&request.variance_reason, false)?;
        let command = Command {
            operation: REQUEST,
            key: request.request_id,
            digest: fingerprint(json!([session_id, requested_by, counted, reason])),
        };
        if command.replayed(ctx, &config, &session)? {
            return Ok(());
        }
        Some(command)
    } else {
        None
    };
    let integrated = integrated_register(&config);
    if session.state != SessionState::Opened
        && (integrated || session.state != SessionState::ClosingControl)
    {
        return Err(
            "Session must be in Opened or Closing Control state and not awaiting review".into(),
        );
    }
    let tally = tally(ctx, &session, &config, &money, counted)?;
    let variance = money.units(tally.variance)?;
    if integrated && variance != 0 {
        note(&reason, true)?;
    }
    let status = if integrated && needs_review(variance, money.units(tally.limit)?) {
        Status::Pending
    } else {
        Status::Closed
    };
    let detail = DrawerClose {
        request_id: command
            .as_ref()
            .map(|op| op.key.clone())
            .unwrap_or_default(),
        status,
        tally,
        reason,
        requested_by,
        requested_at_micros: ctx.timestamp.to_micros_since_unix_epoch().to_string(),
        reviewed_by: None,
        reviewed_at_micros: None,
        review_reason: None,
    };
    save(ctx, session, config, detail, command)
}

pub(super) fn review(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    session_id: u64,
    request_id: String,
    approve: bool,
    review_reason: String,
) -> Result<(), String> {
    authorize_manager(ctx, org)?;
    let (session, config, money) = load(ctx, org, session_id)?;
    require_scope(&config, company)?;
    let actor = ctx.sender().to_hex().to_string();
    let review_reason = note(&review_reason, !approve)?;
    let details = metadata(session.metadata.as_deref())?;
    let mut request: DrawerClose = serde_json::from_value(
        details
            .get("drawerClose")
            .cloned()
            .ok_or("No pending drawer close")?,
    )
    .map_err(|_| "Invalid drawer close details")?;
    if request.request_id != request_id {
        return Err("This drawer request has been superseded".into());
    }
    independent(
        &session.user_id.to_hex().to_string(),
        &request.requested_by,
        &actor,
    )?;
    let command = Command {
        operation: REVIEW,
        key: request_id,
        digest: fingerprint(json!([session_id, actor, approve, review_reason])),
    };
    if command.replayed(ctx, &config, &session)? {
        return Ok(());
    }
    if session.state != SessionState::ClosingControl || request.status != Status::Pending {
        return Err("No pending drawer close".into());
    }
    let counted = money.count(request.tally.counted)?;
    let submitted = Command {
        operation: REQUEST,
        key: request.request_id.clone(),
        digest: fingerprint(json!([
            session_id,
            request.requested_by,
            counted,
            request.reason
        ])),
    };
    if !submitted.replayed(ctx, &config, &session)? {
        return Err("The cashier submission is missing".into());
    }
    // A changed financial or stock link blocks approval. Rejection remains
    // available so the cashier can reconcile and submit a new count.
    if approve {
        let current = tally(ctx, &session, &config, &money, counted)?;
        if current.snapshot != request.tally.snapshot {
            return Err("Drawer totals changed. Reject this count and request a recount".into());
        }
        request.tally = current;
    }
    request.status = if approve {
        Status::Approved
    } else {
        Status::Rejected
    };
    request.reviewed_by = Some(actor);
    request.reviewed_at_micros = Some(ctx.timestamp.to_micros_since_unix_epoch().to_string());
    request.review_reason = Some(review_reason);
    save(ctx, session, config, request, Some(command))
}

fn save(
    ctx: &ReducerContext,
    session: PosSession,
    config: PosConfig,
    detail: DrawerClose,
    command: Option<Command>,
) -> Result<(), String> {
    let status = detail.status;
    let tally = &detail.tally;
    let org = config.organization_id;
    let company_id = config.company_id;
    let session_id = session.id;
    let closed = matches!(status, Status::Closed | Status::Approved);
    let state = match status {
        Status::Pending => SessionState::ClosingControl,
        Status::Rejected => SessionState::Opened,
        _ => SessionState::Closed,
    };
    let old_state = format!("{:?}", session.state);
    let mut details = metadata(session.metadata.as_deref())?;
    if closed {
        details.insert("drawerVersion".into(), json!(1));
        details.insert("expectedBalance".into(), json!(tally.expected));
        details.insert("variance".into(), json!(tally.variance));
        details.insert("methods".into(), json!(tally.methods));
    }
    if command.is_some() {
        details.insert("drawerClose".into(), json!(detail));
    } else if integrated_register(&config) {
        details.remove("drawerClose");
    }
    let updated = ctx.db.pos_session().id().update(PosSession {
        state,
        stop_at: closed.then_some(ctx.timestamp),
        cash_register_balance_end_real: if closed {
            tally.counted
        } else {
            session.cash_register_balance_end_real
        },
        cash_register_total_entry_encoding: tally.entries,
        metadata: Some(Value::Object(details).to_string()),
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..session
    });
    let mut changes = Vec::new();
    if command.is_some() {
        changes.push(RowChange::upsert_stdb_row(
            "pos_session",
            json!({"id":session_id}),
            &updated,
        )?);
    }
    let receipt = command
        .map(|cmd| {
            let op = cmd.operation;
            let key = cmd.key.clone();
            cmd.record(ctx, &config, session_id)
                .map(|row| (op, key, row))
        })
        .transpose()?;
    if closed {
        let updated_config = ctx.db.pos_config().id().update(PosConfig {
            last_session_closing_cash: tally.counted,
            last_session_closing_date: Some(ctx.timestamp),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..config
        });
        if receipt.is_some() {
            changes.push(RowChange::upsert_stdb_row(
                "pos_config",
                json!({"id":updated_config.id}),
                &updated_config,
            )?);
        }
    }
    let mut values = json!({
        "state": format!("{:?}", updated.state),
        "cash_register_balance_end_real": updated.cash_register_balance_end_real,
        "cash_register_total_entry_encoding": tally.entries,
        "expected_balance": tally.expected,
        "variance": tally.variance,
    });
    let mut fields = vec!["state".into(), "cash_register_total_entry_encoding".into()];
    if closed {
        fields.push("cash_register_balance_end_real".into());
    }
    if receipt.is_some() {
        values["drawer_close"] = json!(detail);
        fields.push("metadata".into());
    }
    let audit = AuditLogParams {
        company_id: Some(company_id),
        table_name: "pos_session",
        record_id: session_id,
        action: "UPDATE",
        old_values: Some(json!({"state":old_state}).to_string()),
        new_values: Some(values.to_string()),
        changed_fields: fields,
        metadata: None,
    };
    if let Some((operation, key, row)) = receipt {
        changes.push(row);
        let evidence = capture_business_audit(ctx, org, operation, audit)?;
        let changes = merge_business_audit_changes(changes, evidence)?;
        let correlation_id = format!("pos-session:{session_id}:{operation}:{key}");
        match operation {
            REQUEST => commit_close_request(ctx, org, correlation_id, changes),
            REVIEW => commit_close_review(ctx, org, correlation_id, changes),
            _ => Err("Invalid drawer close operation".into()),
        }
    } else {
        write_business_audit(ctx, org, "close_pos_session", audit)
    }
}

fn commit_close_request(
    ctx: &ReducerContext,
    organization_id: u64,
    correlation_id: String,
    changes: Vec<RowChange>,
) -> Result<(), String> {
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.request_pos_session_close".to_string(),
            correlation_id,
            changes,
        },
    )
    .map(|_| ())
}

fn commit_close_review(
    ctx: &ReducerContext,
    organization_id: u64,
    correlation_id: String,
    changes: Vec<RowChange>,
) -> Result<(), String> {
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.review_pos_session_close".to_string(),
            correlation_id,
            changes,
        },
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threshold_is_symmetric_and_strict_in_minor_units() {
        for amount in [-125, 0, 125] {
            assert!(!needs_review(amount, 125));
        }
        for amount in [-126, 126] {
            assert!(needs_review(amount, 125));
        }
        assert!(needs_review(-1, 0));
        assert!(!needs_review(0, 0));
    }

    #[test]
    fn mandatory_notes_reject_blank_or_unbounded_text() {
        assert!(note(" \t ", true).is_err());
        assert_eq!(note("  Recounted ", true).unwrap(), "Recounted");
        assert_eq!(note(" ", false).unwrap(), "");
        assert!(note(&"x".repeat(501), false).is_err());
        assert!(note(&"é".repeat(500), true).is_ok());
    }

    #[test]
    fn cashier_and_general_module_permissions_do_not_grant_review() {
        let cashier = ["pos_config:write", "pos_session:close", "module:sales:*"].map(String::from);
        assert!(!has_manager_role(&cashier, false));
        assert!(has_manager_role(&["pos_session:approve".into()], false));
        assert!(has_manager_role(&cashier, true));
    }

    #[test]
    fn self_review_and_substituted_requester_are_rejected() {
        assert!(independent("a", "a", "a").is_err());
        assert!(independent("a", "b", "c").is_err());
        assert!(independent("a", "a", "b").is_ok());
    }
}
