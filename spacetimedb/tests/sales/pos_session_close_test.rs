use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use spacetimedb::{Identity, ReducerContext, Table};

use crate::accounting::idempotency::{
    accounting_operation_receipt, receipt_id, AccountingOperationReceipt,
};
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::sales::pos_config::{
    create_pos_config, pos_config, CreatePosConfigParams, ModuleConfigInput,
};
use crate::sales::pos_transactions::{
    close_pos_session, compute_pos_session_totals, open_pos_session, pos_session,
    request_pos_session_close, review_pos_session_close, set_pos_cash_variance_limit, PosSession,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::SessionState;

fn module_config() -> ModuleConfigInput {
    ModuleConfigInput {
        module_account: false,
        module_invoice: false,
        module_pos_hr: false,
        module_pos_restaurant: false,
        module_pos_discount: false,
        module_pos_loyalty: false,
        module_pos_mercury: false,
        module_pos_reprint: false,
        module_pos_restaurant_appointment: false,
        module_pos_restaurant_preparation_display: false,
        module_pos_stripe: false,
        module_pos_six: false,
        module_pos_adyen: false,
        module_pos_paytm: false,
        module_pos_vantiv: false,
        module_pos_ingenico: false,
        is_posbox: false,
        iface_tax_included: false,
        tax_regime_selection: false,
        tax_regime: false,
        cash_control: true,
        auto_validate_terminal_payment: false,
    }
}

fn create_test_config(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
) -> Result<u64, String> {
    create_pos_config(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreatePosConfigParams {
            name: name.to_string(),
            picking_type_id: 0,
            journal_id: 0,
            currency_id: fixture.currency_id,
            pricelist_id: 0,
            warehouse_id: fixture.warehouse_id,
            stock_location_id: fixture.location_id,
            invoice_journal_id: None,
            tip_product_id: None,
            iface_start_categ_id: None,
            iface_available_categ_ids: vec![],
            fpos_id: None,
            team_id: None,
            crm_team_id: None,
            route_id: None,
            partner_id: Some(fixture.partner_id),
            analytic_account_id: None,
            payment_method_ids: vec![],
            trusted_config_ids: vec![],
            receipt_header: None,
            receipt_footer: None,
            proxy_ip: None,
            available_pricelist_ids: vec![],
            module_config: module_config(),
        },
    )?;

    ctx.db
        .pos_config()
        .iter()
        .find(|config| {
            config.organization_id == fixture.organization_id
                && config.company_id == fixture.company_id
                && config.name == name
        })
        .map(|config| config.id)
        .ok_or_else(|| "POS config missing after create".to_string())
}

pub fn test_pos_session_close_is_exact_and_replay_safe(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;
    let config_id = create_test_config(ctx, &fixture, "COV-13 POS config")?;

    open_pos_session(ctx, fixture.organization_id, config_id, 100.0)?;
    let opened = ctx
        .db
        .pos_session()
        .iter()
        .find(|session| {
            session.organization_id == fixture.organization_id
                && session.config_id == config_id
                && session.state == SessionState::Opened
        })
        .ok_or("opened POS session missing")?;
    let session_id = opened.id;

    if close_pos_session(ctx, foreign.organization_id, session_id, 125.0).is_ok() {
        return Err("cross-organization POS session close unexpectedly succeeded".to_string());
    }
    let after_denial = ctx
        .db
        .pos_session()
        .id()
        .find(&session_id)
        .ok_or("POS session missing after cross-org denial")?;
    if after_denial.state != SessionState::Opened || after_denial.stop_at.is_some() {
        return Err("cross-org close changed the POS session".to_string());
    }

    close_pos_session(ctx, fixture.organization_id, session_id, 125.0)?;
    let closed = ctx
        .db
        .pos_session()
        .id()
        .find(&session_id)
        .ok_or("closed POS session missing")?;
    let closed_config = ctx
        .db
        .pos_config()
        .id()
        .find(&config_id)
        .ok_or("POS config missing after close")?;

    if closed.state != SessionState::Closed
        || closed.stop_at.is_none()
        || (closed.cash_register_balance_end_real - 125.0).abs() > 0.0001
        || closed.organization_id != fixture.organization_id
        || closed.config_id != config_id
        || closed_config.organization_id != fixture.organization_id
        || closed_config.company_id != fixture.company_id
        || (closed_config.last_session_closing_cash - 125.0).abs() > 0.0001
    {
        return Err("POS close did not persist the exact scoped effect".to_string());
    }

    let stop_at = closed.stop_at;
    let session_write_date = closed.write_date;
    let config_write_date = closed_config.write_date;
    let config_closing_date = closed_config.last_session_closing_date;

    match close_pos_session(ctx, fixture.organization_id, session_id, 125.0) {
        Err(error) if error.contains("Opened or Closing Control") => {}
        Err(error) => {
            return Err(format!(
                "unexpected POS session close replay error: {error}"
            ))
        }
        Ok(()) => return Err("POS session close replay unexpectedly succeeded".to_string()),
    }

    let replayed = ctx
        .db
        .pos_session()
        .id()
        .find(&session_id)
        .ok_or("POS session missing after replay")?;
    let replayed_config = ctx
        .db
        .pos_config()
        .id()
        .find(&config_id)
        .ok_or("POS config missing after replay")?;

    if replayed.state != SessionState::Closed
        || replayed.stop_at != stop_at
        || replayed.write_date != session_write_date
        || (replayed.cash_register_balance_end_real - 125.0).abs() > 0.0001
        || replayed_config.write_date != config_write_date
        || replayed_config.last_session_closing_date != config_closing_date
        || (replayed_config.last_session_closing_cash - 125.0).abs() > 0.0001
    {
        return Err("POS session close replay changed the canonical effect".to_string());
    }

    Ok(())
}

fn details(session: &PosSession) -> Result<Value, String> {
    serde_json::from_str(session.metadata.as_deref().unwrap_or_default())
        .map_err(|_| "Missing drawer close metadata".into())
}

/// A native test reducer runs as one identity. Seed a second cashier's pending
/// request from the verified count to exercise the real manager reducer. The
/// first request's receipt stays immutable and its old token must now fail.
fn seed_other_cashier(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    pending: PosSession,
    key: &str,
) -> Result<(), String> {
    let owner = Identity::from_byte_array([76; 32]);
    let owner_hex = owner.to_hex().to_string();
    let mut metadata = details(&pending)?;
    let close = &mut metadata["drawerClose"];
    close["requestId"] = json!(key);
    close["requestedBy"] = json!(owner_hex);
    let digest = json!([pending.id, owner_hex, 10200, close["reason"]]);
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let action = "request_pos_session_close";
    ctx.db
        .accounting_operation_receipt()
        .insert(AccountingOperationReceipt {
            id: receipt_id(org, company, action, key),
            organization_id: org,
            company_id: company,
            action_kind: action.into(),
            idempotency_key: key.into(),
            payload_fingerprint: format!("{:x}", Sha256::digest(digest.to_string())),
            result_table: "pos_session".into(),
            result_id: pending.id,
            created_at: ctx.timestamp,
            created_by: owner,
        });
    ctx.db.pos_session().id().update(PosSession {
        user_id: owner,
        create_uid: owner,
        write_uid: owner,
        metadata: Some(metadata.to_string()),
        ..pending
    });
    Ok(())
}

pub(super) fn assert_drawer_controls(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    config_id: u64,
) -> Result<(), String> {
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let limit = |amount| set_pos_cash_variance_limit(ctx, org, company, config_id, amount);
    if limit(-0.01).is_ok()
        || limit(1.001).is_ok()
        || set_pos_cash_variance_limit(ctx, org, 0, config_id, 1.0).is_ok()
    {
        return Err("Invalid or cross-company drawer limit accepted".into());
    }
    limit(1.25)?;
    limit(1.25)?;
    let fresh = || -> Result<u64, String> {
        open_pos_session(ctx, org, config_id, 100.0)?;
        ctx.db
            .pos_session()
            .session_by_config()
            .filter(&config_id)
            .find(|row| row.user_id == ctx.sender() && row.state == SessionState::Opened)
            .map(|s| s.id)
            .ok_or_else(|| "Missing drawer test session".into())
    };
    let get = |id| {
        ctx.db
            .pos_session()
            .id()
            .find(&id)
            .ok_or("Missing drawer session")
    };
    let submit = |id, amount, reason: &str, key: &str| {
        request_pos_session_close(ctx, org, company, id, amount, reason.into(), key.into())
    };
    let id = fresh()?;
    let key = "7732c2d7-749a-4a2d-92be-feb8b68e2a35";
    if limit(8.0).is_ok()
        || close_pos_session(ctx, org, id, 98.75).is_ok()
        || submit(id, 98.75, "  ", key).is_ok()
        || request_pos_session_close(ctx, org, 0, id, 98.75, "Counted".into(), key.into()).is_ok()
    {
        return Err("Drawer limit or reason controls were bypassed".into());
    }
    submit(id, 98.75, "Till shortage", key)?;
    submit(id, 98.75, "Till shortage", key)?;
    let closed = get(id)?;
    let receipt = details(&closed)?;
    if closed.state != SessionState::Closed
        || receipt["drawerClose"]["status"] != "closed"
        || receipt["drawerClose"]["variance"] != -1.25
        || submit(id, 98.75, "Changed", key).is_ok()
    {
        return Err("Exact-limit drawer close or replay mismatch".into());
    }
    for (approve, first_key, review_key) in [
        (
            true,
            "ef495457-e407-47a2-8a25-285515431175",
            "ef495457-e407-47a2-8a25-285515431176",
        ),
        (
            false,
            "ef495457-e407-47a2-8a25-285515431177",
            "ef495457-e407-47a2-8a25-285515431178",
        ),
    ] {
        let id = fresh()?;
        let review = |key: &str, decision, reason: &str| {
            review_pos_session_close(ctx, org, company, id, key.into(), decision, reason.into())
        };
        submit(id, 102.0, "Surplus on recount", first_key)?;
        submit(id, 102.0, "Surplus on recount", first_key)?;
        let pending = get(id)?;
        if pending.state != SessionState::ClosingControl
            || pending.stop_at.is_some()
            || details(&pending)?["drawerClose"]["status"] != "pending"
            || review(first_key, true, "").is_ok()
            || close_pos_session(ctx, org, id, 100.0).is_ok()
            || compute_pos_session_totals(ctx, org, id).is_ok()
            || submit(id, 100.0, "", review_key).is_ok()
        {
            return Err("Pending drawer close was not frozen or allowed self-approval".into());
        }
        seed_other_cashier(ctx, fixture, pending, review_key)?;
        if review(first_key, true, "").is_ok()
            || review(review_key, false, " ").is_ok()
            || review_pos_session_close(ctx, org, 0, id, review_key.into(), true, "".into()).is_ok()
        {
            return Err("Stale, unreasoned or cross-company review accepted".into());
        }
        // A stale opening changes the expected count even if no sale arrived.
        ctx.db.pos_session().id().update(PosSession {
            cash_register_balance_start: 101.0,
            ..get(id)?
        });
        if review(review_key, true, "").is_ok() {
            return Err("Approval failed to recheck drawer totals".into());
        }
        ctx.db.pos_session().id().update(PosSession {
            cash_register_balance_start: 100.0,
            ..get(id)?
        });
        review(review_key, approve, "Checked count")?;
        review(review_key, approve, "Checked count")?;
        let correlation = format!("pos-session:{id}:review_pos_session_close:{review_key}");
        let commits: Vec<_> = ctx
            .db
            .organization_commit()
            .organization_commit_by_organization()
            .filter(&org)
            .filter(|row| {
                row.operation_id == "erp.review_pos_session_close"
                    && row.correlation_id == correlation
            })
            .collect();
        let [commit] = commits.as_slice() else {
            return Err("Missing or repeated drawer decision commit".into());
        };
        let rows: Vec<_> = ctx
            .db
            .organization_row_change()
            .organization_row_change_by_commit()
            .filter((&org, &commit.sequence))
            .map(|row| row.table_name)
            .collect();
        if ![
            "pos_session",
            "audit_log",
            "business_change",
            "accounting_operation_receipt",
        ]
        .iter()
        .all(|table| rows.iter().any(|name| name == *table))
            || rows.iter().any(|name| name == "pos_config") != approve
        {
            return Err("Missing or repeated manager decision evidence".into());
        }
        let result = get(id)?;
        let receipt = details(&result)?;
        let expected = if approve { "approved" } else { "rejected" };
        if (approve
            && (result.state != SessionState::Closed
                || result.cash_register_balance_end_real != 102.0))
            || (!approve && (result.state != SessionState::Opened || result.stop_at.is_some()))
            || receipt["drawerClose"]["status"] != expected
            || receipt["drawerClose"]["reviewedBy"] != ctx.sender().to_hex().to_string()
            || review(review_key, !approve, "Changed decision").is_ok()
        {
            return Err("POS manager decision changed or did not match the reviewed count".into());
        }
    }
    Ok(())
}
