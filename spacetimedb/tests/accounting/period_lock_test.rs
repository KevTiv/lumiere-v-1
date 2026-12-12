use std::time::Duration;

use spacetimedb::{ReducerContext, Table};

use crate::accounting::bank_reconciliation::{
    account_bank_statement_line, delete_account_bank_statement,
    reconcile_account_bank_statement_line, AccountBankStatementLine,
    ReconcileAccountBankStatementLineParams,
};
use crate::accounting::fiscal_periods::{
    account_fiscal_year, account_period, backfill_fiscal_period_organization_ownership,
    close_account_period, close_fiscal_year, open_account_period, update_fiscal_year,
    AccountFiscalYear, UpdateFiscalYearParams,
};
use crate::accounting::journal_entries::{
    account_move, account_move_line, post_invoice, AccountMove,
};
use crate::accounting::payments::{
    account_payment, cancel_payment, create_payment, post_payment, register_payment_on_invoice,
    unregister_payment_allocations, CreatePaymentParams,
};
use crate::core::audit::audit_log;
use crate::core::organization::company;
use crate::core::permissions::{role, Role};
use crate::core::users::{
    find_user_profile_for_organization, user_organization, user_profile, UserProfile,
};
use crate::test_harness::{chart_keys, ensure_test_superuser, OrgFixture};
use crate::types::{AccountMoveState, PartnerType, PaymentState, PaymentType, PeriodState};

use super::helpers::{create_balanced_customer_invoice, seed_bank_journal, seed_sibling_company};
use super::payments_test::create_bank_test_line;

pub fn test_fiscal_ownership_is_derived_and_tenant_scoped(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;

    let fiscal_year_a = ctx
        .db
        .account_fiscal_year()
        .id()
        .find(&fixture_a.fiscal_year_id)
        .ok_or("organization A fiscal year missing")?;
    let cross_tenant_update = update_fiscal_year(
        ctx,
        fixture_b.organization_id,
        fixture_b.company_id,
        fiscal_year_a.id,
        UpdateFiscalYearParams {
            name: Some("cross-tenant overwrite".to_string()),
            date_from: None,
            date_to: None,
            type_: None,
            carry_over_accounts: None,
            closing_move_id: None,
            opening_move_id: None,
            is_adjustment: None,
            notes: None,
            metadata: None,
        },
    );
    match cross_tenant_update {
        Err(error) if error.contains("organization") => {}
        Err(error) => return Err(format!("unexpected cross-tenant update error: {error}")),
        Ok(()) => return Err("cross-tenant fiscal year update succeeded".to_string()),
    }

    ctx.db.account_fiscal_year().id().update(AccountFiscalYear {
        organization_id: fixture_b.organization_id,
        ..fiscal_year_a
    });
    if backfill_fiscal_period_organization_ownership(ctx).is_ok() {
        return Err("conflicting fiscal year ownership was accepted".to_string());
    }

    let quarantined_update = update_fiscal_year(
        ctx,
        fixture_a.organization_id,
        fixture_a.company_id,
        fixture_a.fiscal_year_id,
        UpdateFiscalYearParams {
            name: Some("must remain quarantined".to_string()),
            date_from: None,
            date_to: None,
            type_: None,
            carry_over_accounts: None,
            closing_move_id: None,
            opening_move_id: None,
            is_adjustment: None,
            notes: None,
            metadata: None,
        },
    );
    if quarantined_update.is_ok() {
        return Err("quarantined fiscal year remained mutable".to_string());
    }

    Ok(())
}

fn seed_closed_period(ctx: &ReducerContext, fixture: &OrgFixture) -> Result<(), String> {
    let period_id = ctx
        .db
        .account_period()
        .period_by_fiscal_year()
        .filter(&fixture.fiscal_year_id)
        .find(|period| period.organization_id == fixture.organization_id)
        .map(|p| p.id)
        .ok_or("Fixture period not found")?;

    close_account_period(ctx, fixture.organization_id, fixture.company_id, period_id)?;
    let closed = ctx
        .db
        .account_period()
        .id()
        .find(&period_id)
        .ok_or("Closed period disappeared")?;
    match close_account_period(ctx, fixture.organization_id, fixture.company_id, period_id) {
        Err(error) if error.contains("Only open periods") => {}
        Err(error) => return Err(format!("unexpected period-close replay error: {error}")),
        Ok(()) => return Err("period-close replay unexpectedly succeeded".to_string()),
    }
    let after_replay = ctx
        .db
        .account_period()
        .id()
        .find(&period_id)
        .ok_or("Period disappeared after replay")?;
    if after_replay.state != closed.state || after_replay.write_date != closed.write_date {
        return Err("period-close replay changed the canonical period".to_string());
    }

    Ok(())
}

pub fn test_close_rechecks_records_and_preserves_sign_off(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let period = ctx
        .db
        .account_period()
        .period_by_fiscal_year()
        .filter(&fixture.fiscal_year_id)
        .next()
        .ok_or("period missing before review")?;
    let close = || close_account_period(ctx, org, company, period.id);
    let reopen = || open_account_period(ctx, org, company, period.id);
    let assert_blocked = |reason: &str| -> Result<(), String> {
        match close() {
            Err(error) if error.contains(reason) => {}
            other => return Err(format!("expected {reason} denial, got {other:?}")),
        }
        let current = ctx
            .db
            .account_period()
            .id()
            .find(&period.id)
            .ok_or("period missing after denial")?;
        if current.state != PeriodState::Open || current.write_date != period.write_date {
            return Err("denied close modified the open period".into());
        }
        Ok(())
    };

    // Both blockers arrive after an initially clear review. Resolve them
    // through the real posting and bank reconciliation paths.
    let invoice = create_balanced_customer_invoice(ctx, &fixture, 50.0, false)?;
    assert_blocked("draft journal entries")?;
    let revenue = *fixture
        .chart_account_ids
        .get(chart_keys::REVENUE)
        .ok_or("missing revenue account")?;
    post_invoice(ctx, org, invoice, revenue, revenue)?;
    let ar = *fixture
        .chart_account_ids
        .get(chart_keys::AR)
        .ok_or("missing receivable account")?;
    let receivable = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice)
        .find(|row| row.account_id == ar)
        .ok_or("missing invoice receivable")?;
    let (journal, _) = seed_bank_journal(ctx, &fixture)?;
    let bank = create_bank_test_line(ctx, &fixture, journal, 50.0, "period-close")?;
    assert_blocked("unreconciled bank lines")?;
    let line = ctx
        .db
        .account_bank_statement_line()
        .id()
        .find(&bank)
        .ok_or("missing bank line")?;
    if delete_account_bank_statement(ctx, org, company, line.statement_id).is_ok() {
        return Err("statement deletion orphaned a pending bank line".into());
    }
    reconcile_account_bank_statement_line(
        ctx,
        org,
        company,
        bank,
        ReconcileAccountBankStatementLineParams {
            move_ids: vec![receivable.id],
            amount_residual: 0.0,
        },
    )?;

    // Older versions allowed deleting a statement while it still had lines.
    let orphan = ctx
        .db
        .account_bank_statement_line()
        .insert(AccountBankStatementLine {
            id: 0,
            statement_id: u64::MAX,
            ..line.clone()
        });
    assert_blocked("missing bank statement")?;
    ctx.db.account_bank_statement_line().id().delete(&orphan.id);

    // Noise from an adjacent period or a sibling company must not leak into
    // the decision. The bank statement itself still has an in-period date.
    let sibling = seed_sibling_company(ctx, &fixture)?;
    let posted = ctx
        .db
        .account_move()
        .id()
        .find(&invoice)
        .ok_or("posted invoice missing")?;
    let outside_drafts = [
        (sibling, ctx.timestamp),
        (company, period.date_from - Duration::from_micros(1)),
    ]
    .map(|(company_id, date)| {
        ctx.db
            .account_move()
            .insert(AccountMove {
                id: 0,
                company_id,
                date,
                state: AccountMoveState::Draft,
                ..posted.clone()
            })
            .id
    });
    let later_line = ctx
        .db
        .account_bank_statement_line()
        .insert(AccountBankStatementLine {
            id: 0,
            date: period.date_to + Duration::from_micros(1),
            ..line
        });
    seed_closed_period(ctx, &fixture)?;
    for id in outside_drafts {
        ctx.db.account_move().id().delete(&id);
    }
    ctx.db
        .account_bank_statement_line()
        .id()
        .delete(&later_line.id);
    assert_writer_cannot_reopen(ctx, org, company, period.id)?;
    reopen()?;

    let decisions: Vec<_> = ctx
        .db
        .audit_log()
        .audit_by_org()
        .filter(&org)
        .filter(|row| {
            row.table_name == "account_period"
                && row.record_id == period.id
                && matches!(row.action.as_str(), "CLOSE" | "REOPEN")
        })
        .collect();
    if decisions.len() != 2
        || decisions
            .iter()
            .any(|row| row.user_identity != ctx.sender() || row.company_id != Some(company))
    {
        return Err("period decisions lost actor, company, or replay protection".into());
    }
    let closed = decisions
        .iter()
        .find(|row| row.action == "CLOSE")
        .ok_or("missing close decision")?;
    let opened = decisions
        .iter()
        .find(|row| row.action == "REOPEN")
        .ok_or("missing reopen decision")?;
    let sign_off: serde_json::Value =
        serde_json::from_str(closed.metadata.as_deref().ok_or("missing sign-off")?)
            .map_err(|error| error.to_string())?;
    if closed.id >= opened.id
        || closed.old_values.as_deref() != Some(r#"{"state":"Open"}"#)
        || closed.new_values.as_deref() != Some(r#"{"state":"Closed"}"#)
        || opened.old_values != closed.new_values
        || opened.new_values != closed.old_values
        || sign_off["date_from_micros"] != period.date_from.to_micros_since_unix_epoch()
        || sign_off["date_to_micros"] != period.date_to.to_micros_since_unix_epoch()
    {
        return Err("close and reopen evidence did not preserve the exact transition".into());
    }

    close()?;
    close_fiscal_year(ctx, org, company, fixture.fiscal_year_id)?;
    match reopen() {
        Err(error) if error.contains("Fiscal year must be open") => Ok(()),
        other => Err(format!("closed fiscal year allowed reopening: {other:?}")),
    }
}

fn assert_writer_cannot_reopen(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    period: u64,
) -> Result<(), String> {
    let membership = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .find(|row| row.organization_id == org)
        .ok_or("missing period writer membership")?;
    let original = ctx
        .db
        .role()
        .id()
        .find(&membership.role_id)
        .ok_or("missing period writer role")?;
    let profile = find_user_profile_for_organization(ctx, ctx.sender(), org)
        .ok_or("missing period writer profile")?;
    let profile_id = profile.id;
    let was_superuser = profile.is_superuser;
    ctx.db.role().id().update(Role {
        permissions: vec!["account_period:write".into()],
        ..original.clone()
    });
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: false,
        ..profile
    });
    let denied = open_account_period(ctx, org, company, period);
    ctx.db.role().id().update(original);
    let profile = ctx
        .db
        .user_profile()
        .id()
        .find(&profile_id)
        .ok_or("missing writer after denial")?;
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: was_superuser,
        ..profile
    });
    match denied {
        Err(error) if error.contains("Permission denied: admin on account_period") => Ok(()),
        other => Err(format!("expected a period admin denial, got {other:?}")),
    }
}

pub fn test_payment_allocation_unwind_blocked_in_closed_period(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let amount = 35.0;
    let invoice_id = create_balanced_customer_invoice(ctx, &fixture, amount, true)?;
    let (bank_journal_id, _) = seed_bank_journal(ctx, &fixture)?;
    let currency_id = ctx
        .db
        .company()
        .id()
        .find(&fixture.company_id)
        .ok_or("Fixture company not found")?
        .currency_id;
    create_payment(
        ctx,
        fixture.organization_id,
        CreatePaymentParams {
            idempotency_key: "closed-period-allocation-unwind".to_string(),
            company_id: fixture.company_id,
            payment_type: PaymentType::InBound,
            partner_type: PartnerType::Customer,
            partner_id: fixture.partner_id,
            amount,
            currency_id,
            date: Some(ctx.timestamp),
            journal_id: bank_journal_id,
            ref_: Some("Closed period unwind".to_string()),
            memo: None,
        },
    )?;
    let payment_id = ctx
        .db
        .account_payment()
        .iter()
        .find(|payment| payment.ref_.as_deref() == Some("Closed period unwind"))
        .ok_or("closed-period payment missing")?
        .id;
    post_payment(ctx, fixture.organization_id, payment_id)?;
    register_payment_on_invoice(
        ctx,
        fixture.organization_id,
        payment_id,
        vec![invoice_id],
        false,
    )?;
    seed_closed_period(ctx, &fixture)?;

    let before_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("payment missing before closed-period unwind")?;
    let before_invoice = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_id)
        .ok_or("invoice missing before closed-period unwind")?;
    let before_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .iter()
        .filter(|line| line.move_id == invoice_id || Some(line.move_id) == before_payment.move_id)
        .map(|line| {
            (
                line.id,
                line.amount_residual,
                line.matching_number.clone(),
                line.write_date,
            )
        })
        .collect();

    match unregister_payment_allocations(ctx, fixture.organization_id, payment_id) {
        Err(error) if error.contains("closed") => {}
        Err(error) => return Err(format!("unexpected unwind period-lock error: {error}")),
        Ok(()) => return Err("allocation unwind succeeded in a closed period".to_string()),
    }
    match cancel_payment(ctx, fixture.organization_id, payment_id) {
        Err(error) if error.contains("closed") => {}
        Err(error) => return Err(format!("unexpected cancel period-lock error: {error}")),
        Ok(()) => return Err("reconciled cancellation succeeded in a closed period".to_string()),
    }

    let after_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("payment missing after closed-period denial")?;
    let after_invoice = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_id)
        .ok_or("invoice missing after closed-period denial")?;
    let after_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .iter()
        .filter(|line| before_lines.iter().any(|snapshot| snapshot.0 == line.id))
        .map(|line| {
            (
                line.id,
                line.amount_residual,
                line.matching_number.clone(),
                line.write_date,
            )
        })
        .collect();
    if after_payment.state != before_payment.state
        || after_payment.reconciled_invoice_ids != before_payment.reconciled_invoice_ids
        || after_invoice.amount_residual != before_invoice.amount_residual
        || after_invoice.payment_state != before_invoice.payment_state
        || after_lines != before_lines
    {
        return Err("closed-period denial changed payment allocation state".to_string());
    }
    Ok(())
}

pub fn test_post_blocked_in_closed_period(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;

    seed_closed_period(ctx, &fixture)?;

    let move_id = create_balanced_customer_invoice(ctx, &fixture, 50.0, false)?;
    let revenue_id = *fixture
        .chart_account_ids
        .get(crate::test_harness::chart_keys::REVENUE)
        .ok_or("Harness missing revenue account")?;
    let move_before = ctx
        .db
        .account_move()
        .id()
        .find(&move_id)
        .ok_or("Invoice move not found before post")?;
    if move_before.state != AccountMoveState::Draft {
        return Err("Expected draft invoice before post".to_string());
    }
    let line_count_before = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .count();

    let result = post_invoice(
        ctx,
        fixture.organization_id,
        move_id,
        revenue_id,
        revenue_id,
    );

    match result {
        Ok(()) => return Err("Expected post to fail in closed accounting period".to_string()),
        Err(msg) if msg.contains("closed") => {}
        Err(msg) => return Err(format!("Unexpected error: {msg}")),
    }

    let move_after = ctx
        .db
        .account_move()
        .id()
        .find(&move_id)
        .ok_or("Invoice move disappeared after rejected post")?;
    let line_count_after = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .count();
    if move_after.state != move_before.state
        || move_after.posted_before != move_before.posted_before
        || move_after.secure_sequence_number != move_before.secure_sequence_number
        || line_count_after != line_count_before
    {
        return Err("Rejected invoice post changed persisted accounting state".to_string());
    }

    Ok(())
}

pub fn test_post_payment_blocked_in_closed_period(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;

    seed_closed_period(ctx, &fixture)?;

    let (bank_journal_id, _bank_account_id) = seed_bank_journal(ctx, &fixture)?;
    let currency_id = ctx
        .db
        .company()
        .id()
        .find(&fixture.company_id)
        .ok_or("Fixture company not found")?
        .currency_id;

    create_payment(
        ctx,
        fixture.organization_id,
        CreatePaymentParams {
            idempotency_key: "period-lock-payment-test".to_string(),
            company_id: fixture.company_id,
            payment_type: PaymentType::InBound,
            partner_type: PartnerType::Customer,
            partner_id: fixture.partner_id,
            amount: 25.0,
            currency_id,
            date: Some(ctx.timestamp),
            journal_id: bank_journal_id,
            ref_: Some("Period lock payment test".to_string()),
            memo: None,
        },
    )?;

    let payment_id = ctx
        .db
        .account_payment()
        .iter()
        .find(|p| {
            p.organization_id == fixture.organization_id
                && p.ref_ == Some("Period lock payment test".to_string())
        })
        .map(|p| p.id)
        .ok_or("Payment record not found after create")?;

    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment not found before post")?;
    if payment.state != PaymentState::NotPaid {
        return Err("Expected draft payment before post".to_string());
    }
    let payment_move_count_before = ctx.db.account_move().iter().count();
    let move_id_before = payment.move_id;
    let name_before = payment.name;

    let result = post_payment(ctx, fixture.organization_id, payment_id);

    match result {
        Ok(()) => {
            return Err("Expected post_payment to fail in closed accounting period".to_string())
        }
        Err(msg) if msg.contains("closed") => {}
        Err(msg) => return Err(format!("Unexpected error: {msg}")),
    }

    let payment_after = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment disappeared after rejected post")?;
    if payment_after.state != PaymentState::NotPaid
        || payment_after.move_id != move_id_before
        || payment_after.name != name_before
        || ctx.db.account_move().iter().count() != payment_move_count_before
    {
        return Err("Rejected payment post changed persisted accounting state".to_string());
    }

    Ok(())
}
