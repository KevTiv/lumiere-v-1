//! Dev seed section: `accounting_advanced`.

use super::state::{SeedRef, SeedState};
use crate::accounting::bank_reconciliation::{
    account_bank_statement, account_bank_statement_line, account_reconciliation_widget,
    bank_match_candidate, AccountBankStatement, AccountBankStatementLine,
    AccountReconciliationWidget, BankMatchCandidate,
};
use crate::accounting::budgeting::{
    budget_post, crossovered_budget, crossovered_budget_lines, BudgetPost, CrossoveredBudget,
    CrossoveredBudgetLines,
};
use crate::accounting::consolidation::{
    consolidation_account, consolidation_elimination_entry, consolidation_journal,
    ConsolidationAccount, ConsolidationEliminationEntry, ConsolidationJournal,
};
use crate::accounting::fiscal_periods::{
    account_fiscal_year, account_period, AccountFiscalYear, AccountPeriod,
};
use crate::accounting::fixed_assets::{
    account_asset, account_asset_depreciation_line, AccountAsset, AccountAssetDepreciationLine,
};
use crate::accounting::intercompany::{
    intercompany_rule, intercompany_transaction, IntercompanyRule, IntercompanyTransaction,
};
use crate::accounting::payment_terms::{
    account_payment_term, account_payment_term_line, AccountPaymentTerm, AccountPaymentTermLine,
};
use crate::core::organization::{company, new_external_id, Company};
use crate::types::{
    AssetState, AssetType, BankStatementState, BudgetState, ConsolidationState, DepreciationMethod,
    FiscalYearState, IntercompanyState, PaymentTermValue, PeriodState, RuleType,
};
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_accounting_advanced(
    ctx: &ReducerContext,
    state: &mut SeedState,
) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let company_id = state.company_id;
    let contact_acme = state.contact_acme;
    let contact_globex = state.contact_globex;
    let acc_ar = &state.acc_ar;
    let acc_ap = state.acc_ap;
    let acc_revenue = &state.acc_revenue;
    let acc_bank = state.acc_bank;
    let journal_sales = state.journal_sales;
    let journal_purchase = state.journal_purchase;
    let invoice1 = state.invoice1;
    let vendor_bill = state.vendor_bill;
    let payment1 = state.payment1;
    let analytic_account_sales = state.analytic_account_sales;
    let analytic_account_marketing = state.analytic_account_marketing;

    // ── 5.8 Payment Terms ─────────────────────────────────────────────────────
    let payment_term_30 = ctx.db.account_payment_term().insert(AccountPaymentTerm {
        id: 0,
        organization_id: org_id,
        name: "30 Days Net".to_string(),
        note: Some("Payment due within 30 days".to_string()),
        is_active: true,
        created_at: ctx.timestamp,
    });

    let _ = ctx
        .db
        .account_payment_term_line()
        .insert(AccountPaymentTermLine {
            id: 0,
            payment_term_id: payment_term_30.id,
            organization_id: org_id,
            value: PaymentTermValue::Balance,
            value_amount: 0.0,
            days: 30,
            months: 0,
            days_after_end_of_month: false,
            sequence: 1,
        });

    let payment_term_50_50 = ctx.db.account_payment_term().insert(AccountPaymentTerm {
        id: 0,
        organization_id: org_id,
        name: "50% Now, 50% in 30 Days".to_string(),
        note: Some("Half upfront, half in 30 days".to_string()),
        is_active: true,
        created_at: ctx.timestamp,
    });

    let _ = ctx
        .db
        .account_payment_term_line()
        .insert(AccountPaymentTermLine {
            id: 0,
            payment_term_id: payment_term_50_50.id,
            organization_id: org_id,
            value: PaymentTermValue::Percent,
            value_amount: 50.0,
            days: 0,
            months: 0,
            days_after_end_of_month: false,
            sequence: 1,
        });

    let _ = ctx
        .db
        .account_payment_term_line()
        .insert(AccountPaymentTermLine {
            id: 0,
            payment_term_id: payment_term_50_50.id,
            organization_id: org_id,
            value: PaymentTermValue::Balance,
            value_amount: 0.0,
            days: 30,
            months: 0,
            days_after_end_of_month: false,
            sequence: 2,
        });

    // ── 5.9 Bank Reconciliation ───────────────────────────────────────────────
    let bank_statement = ctx
        .db
        .account_bank_statement()
        .insert(AccountBankStatement {
            id: 0,
            organization_id: org_id,
            name: Some("Bank Statement March 2026".to_string()),
            reference: Some("BS-2026-03".to_string()),
            date: Some(ctx.timestamp),
            balance_start: 50_000.0,
            balance_end_real: 53_600.0,
            balance_end: 53_600.0,
            company_id: company_id,
            journal_id: journal_sales.id,
            currency_id: usd_currency_id,
            state: BankStatementState::Open,
            line_ids: vec![],
            move_line_ids: vec![],
            total_entry_encoding: 3_600.0,
            total_amount: 3_600.0,
            total_amount_currency: 3_600.0,
            date_done: None,
            is_valid_balance_start: true,
            is_valid_balance_end: true,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    let bank_statement_line =
        ctx.db
            .account_bank_statement_line()
            .insert(AccountBankStatementLine {
                id: 0,
                organization_id: org_id,
                date: ctx.timestamp,
                amount: 3_600.0,
                amount_currency: 3_600.0,
                currency_id: Some(usd_currency_id),
                journal_currency_id: usd_currency_id,
                foreign_currency_id: None,
                partner_id: Some(contact_acme.id),
                bank_account_id: None,
                account_number: Some("****1234".to_string()),
                statement_id: bank_statement.id,
                journal_id: journal_sales.id,
                move_id: Some(invoice1.id),
                is_reconciled: true,
                transaction_type: Some("credit".to_string()),
                move_ids: vec![],
                payment_ids: vec![payment1.id],
                amount_residual: 0.0,
                auto_reconcile_ids: vec![],
                create_uid: Some(seeder),
                create_date: Some(ctx.timestamp),
                write_uid: Some(seeder),
                write_date: Some(ctx.timestamp),
                metadata: Some("{\"seed\":true}".to_string()),
            });

    let bank_stmt_line_pending =
        ctx.db
            .account_bank_statement_line()
            .insert(AccountBankStatementLine {
                id: 0,
                organization_id: org_id,
                date: ctx.timestamp,
                amount: -1_200.0,
                amount_currency: -1_200.0,
                currency_id: Some(usd_currency_id),
                journal_currency_id: usd_currency_id,
                foreign_currency_id: None,
                partner_id: Some(contact_globex.id),
                bank_account_id: None,
                account_number: Some("****7788".to_string()),
                statement_id: bank_statement.id,
                journal_id: journal_purchase.id,
                move_id: None,
                is_reconciled: false,
                transaction_type: Some("debit".to_string()),
                move_ids: vec![],
                payment_ids: vec![],
                amount_residual: -1_200.0,
                auto_reconcile_ids: vec![],
                create_uid: Some(seeder),
                create_date: Some(ctx.timestamp),
                write_uid: Some(seeder),
                write_date: Some(ctx.timestamp),
                metadata: Some("{\"seed\":true,\"pending_reconcile\":true}".to_string()),
            });

    let _ = ctx.db.bank_match_candidate().insert(BankMatchCandidate {
        id: 0,
        organization_id: org_id,
        statement_line_id: bank_stmt_line_pending.id,
        match_type: "bill".to_string(),
        entity_id: vendor_bill.id,
        amount: 1_200.0,
        rule_id: None,
        score: 91,
        created_at: ctx.timestamp,
    });

    let _ = ctx
        .db
        .account_reconciliation_widget()
        .insert(AccountReconciliationWidget {
            id: 0,
            organization_id: org_id,
            partner_id: Some(contact_acme.id),
            account_id: acc_ar.id,
            move_line_ids: vec![],
            to_check: false,
            mode: "manual".to_string(),
            company_id: company_id,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    // ── 5.10 Fixed Assets ─────────────────────────────────────────────────────
    let asset_laptop_fleet = ctx.db.account_asset().insert(AccountAsset {
        id: 0,
        code: "LAPTOP-001".to_string(),
        name: "Developer Laptop Fleet".to_string(),
        active: true,
        organization_id: org_id,
        company_id: company_id,
        state: AssetState::Running,
        asset_type: AssetType::Purchase,
        currency_id: usd_currency_id,
        parent_id: None,
        children_ids: vec![],
        original_value: 12_000.0,
        book_value: 10_000.0,
        value_residual: 2_000.0,
        salvage_value: 2_000.0,
        salvage_value_percentage: 16.67,
        account_analytic_id: Some(analytic_account_sales.id),
        account_analytic_tag_ids: vec![],
        analytic_line_ids: vec![],
        depreciation_move_ids: vec![],
        method: DepreciationMethod::Linear,
        method_number: 36,
        method_period: 1,
        method_progress_factor: 0.0,
        prorata: false,
        prorata_date: None,
        account_asset_id: acc_ar.id,
        account_depreciation_id: acc_revenue.id,
        account_depreciation_expense_id: acc_bank.id,
        journal_id: journal_sales.id,
        gain_account_id: Some(acc_revenue.id),
        loss_account_id: Some(acc_bank.id),
        account_disposal_id: None,
        acquisition_date: ctx.timestamp,
        disposal_date: None,
        first_depreciation_date: Some(ctx.timestamp),
        first_depreciation_date_manual: None,
        already_depreciated_amount_import: 2_000.0,
        original_move_line_ids: vec![],
        total_depreciable_amount: 10_000.0,
        is_imported: false,
        asset_lifetime_days: 1095,
        asset_paused_days: 0,
        close_date: None,
        depreciation_sequence: 0,
        salvage_move_id: None,
        depreciation_schedule: None,
        depreciation_board_ids: vec![],
        modification_ids: vec![],
        activity_ids: vec![],
        message_follower_ids: vec![],
        message_ids: vec![],
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx
        .db
        .account_asset_depreciation_line()
        .insert(AccountAssetDepreciationLine {
            id: 0,
            organization_id: org_id,
            company_id: Some(company_id),
            asset_id: asset_laptop_fleet.id,
            name: Some("Month 1 Depreciation".to_string()),
            sequence: 1,
            move_id: None,
            move_check: false,
            move_posted_check: false,
            amount: 277.78,
            depreciation_date: ctx.timestamp,
            remaining_value: 9_722.22,
            depreciated_value: 277.78,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    // ── 5.11 Fiscal Periods ───────────────────────────────────────────────────
    // Real ranges (not zero-width seed instants) so period-lock gates accept "today".
    let day = std::time::Duration::from_secs(86400);
    let fy_from = ctx.timestamp - day * 180;
    let fy_to = ctx.timestamp + day * 180;
    let closed_a_from = fy_from;
    let closed_a_to = ctx.timestamp - day * 90;
    let closed_b_from = closed_a_to + day;
    let closed_b_to = ctx.timestamp - day * 30;
    let open_from = closed_b_to + day;
    let open_to = fy_to;

    let fiscal_year_2026 = ctx.db.account_fiscal_year().insert(AccountFiscalYear {
        id: 0,
        name: "Fiscal Year 2026".to_string(),
        date_from: fy_from,
        date_to: fy_to,
        organization_id: org_id,
        company_id: company_id,
        state: FiscalYearState::Running,
        type_: "standard".to_string(),
        carry_over_accounts: vec![],
        closing_move_id: None,
        opening_move_id: None,
        is_adjustment: false,
        notes: Some("Standard fiscal year".to_string()),
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx.db.account_period().insert(AccountPeriod {
        id: 0,
        name: "January 2026".to_string(),
        code: "JAN-2026".to_string(),
        date_from: closed_a_from,
        date_to: closed_a_to,
        organization_id: org_id,
        company_id: company_id,
        fiscal_year_id: fiscal_year_2026.id,
        state: PeriodState::Closed,
        is_adjustment: false,
        notes: None,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx.db.account_period().insert(AccountPeriod {
        id: 0,
        name: "February 2026".to_string(),
        code: "FEB-2026".to_string(),
        date_from: closed_b_from,
        date_to: closed_b_to,
        organization_id: org_id,
        company_id: company_id,
        fiscal_year_id: fiscal_year_2026.id,
        state: PeriodState::Closed,
        is_adjustment: false,
        notes: None,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx.db.account_period().insert(AccountPeriod {
        id: 0,
        name: "March 2026".to_string(),
        code: "MAR-2026".to_string(),
        date_from: open_from,
        date_to: open_to,
        organization_id: org_id,
        company_id: company_id,
        fiscal_year_id: fiscal_year_2026.id,
        state: PeriodState::Open,
        is_adjustment: false,
        notes: None,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 5.12 Budgeting ────────────────────────────────────────────────────────
    let _ = ctx.db.budget_post().insert(BudgetPost {
        id: 0,
        organization_id: org_id,
        name: "Sales & Marketing".to_string(),
        code: Some("SALES-MKT".to_string()),
        description: Some("Sales and marketing expenses".to_string()),
        account_ids: vec![acc_revenue.id, acc_bank.id],
        company_id: company_id,
        is_active: true,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let budget_2026 = ctx.db.crossovered_budget().insert(CrossoveredBudget {
        id: 0,
        organization_id: org_id,
        name: "Annual Budget 2026".to_string(),
        description: Some("Company-wide annual budget".to_string()),
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        state: BudgetState::Confirm,
        company_id: company_id,
        crossovered_budget_line: vec![],
        total_planned: 100_000.0,
        total_practical: 45_000.0,
        total_theoretical: 50_000.0,
        variance_percentage: -10.0,
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx
        .db
        .crossovered_budget_lines()
        .insert(CrossoveredBudgetLines {
            id: 0,
            organization_id: org_id,
            general_budget_id: budget_2026.id,
            analytic_account_id: Some(analytic_account_sales.id),
            project_id: None,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp,
            paid_date: None,
            planned_amount: 50_000.0,
            practical_amount: 22_500.0,
            theoretical_amount: 25_000.0,
            achieve_percentage: 45.0,
            company_id: company_id,
            is_above_budget: false,
            variance: -2_500.0,
            variance_percentage: -10.0,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    let _ = ctx
        .db
        .crossovered_budget_lines()
        .insert(CrossoveredBudgetLines {
            id: 0,
            organization_id: org_id,
            general_budget_id: budget_2026.id,
            analytic_account_id: Some(analytic_account_marketing.id),
            project_id: None,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp,
            paid_date: None,
            planned_amount: 50_000.0,
            practical_amount: 22_500.0,
            theoretical_amount: 25_000.0,
            achieve_percentage: 45.0,
            company_id: company_id,
            is_above_budget: false,
            variance: -2_500.0,
            variance_percentage: -10.0,
            create_uid: Some(seeder),
            create_date: Some(ctx.timestamp),
            write_uid: Some(seeder),
            write_date: Some(ctx.timestamp),
            metadata: Some("{\"seed\":true}".to_string()),
        });

    // ── 5.13 Subsidiary company, intercompany, consolidation ───────────────────
    let company_sub = ctx.db.company().insert(Company {
        id: 0,
        external_id: new_external_id(ctx),
        organization_id: org_id,
        name: "Lumiere EU Demo Ltd.".to_string(),
        code: "LTI-EU".to_string(),
        is_parent: false,
        parent_id: Some(company_id),
        currency_id: usd_currency_id,
        fiscal_year_end_month: 12,
        fiscal_year_end_day: 31,
        tax_id: None,
        company_registry: None,
        address_street: Some("12 Seed Square".to_string()),
        address_city: Some("Berlin".to_string()),
        address_zip: Some("10115".to_string()),
        address_country_code: Some("DE".to_string()),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx.db.intercompany_rule().insert(IntercompanyRule {
        id: 0,
        organization_id: org_id,
        name: "HQ → EU — mirrored invoices".to_string(),
        rule_type: RuleType::Invoice,
        source_company_id: company_id,
        destination_company_id: company_sub.id,
        auto_validation: false,
        auto_generate_invoice: true,
        auto_generate_bill: false,
        journal_id: Some(journal_sales.id),
        account_id: Some(acc_revenue.id),
        pricelist_id: None,
        is_active: true,
        sequence: 1,
        notes: Some("Seed intercompany rule for UI testing".to_string()),
        created_by: Some(seeder),
        created_at: ctx.timestamp,
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let _ = ctx
        .db
        .intercompany_transaction()
        .insert(IntercompanyTransaction {
            id: 0,
            organization_id: org_id,
            name: "IC-INV-SEED-001".to_string(),
            origin_company_id: company_id,
            destination_company_id: company_sub.id,
            origin_document_id: invoice1.id,
            origin_document_model: "account.move".to_string(),
            destination_document_id: None,
            destination_document_model: None,
            amount: 3_600.0,
            currency_id: usd_currency_id,
            state: IntercompanyState::Draft,
            transaction_type: RuleType::Invoice,
            notes: Some("Awaiting counterparty posting".to_string()),
            created_by: Some(seeder),
            created_at: ctx.timestamp,
            processed_at: None,
            processed_by: None,
            error_message: None,
            auto_process: false,
            requires_approval: true,
            approved_by: None,
            approved_at: None,
            metadata: Some("{\"seed\":true}".to_string()),
        });

    let cons_acct = ctx.db.consolidation_account().insert(ConsolidationAccount {
        id: 0,
        organization_id: org_id,
        name: "Elimination — Intercompany AR".to_string(),
        code: "ELIM-AR-IC".to_string(),
        account_type: "asset".to_string(),
        company_ids: vec![company_id, company_sub.id],
        consolidation_rate: 1.0,
        elimination_account_id: Some(acc_ap.id),
        currency_id: usd_currency_id,
        is_active: true,
        is_intercompany: true,
        elimination_method: Some("full".to_string()),
        notes: Some("Seed consolidation mapping".to_string()),
        create_uid: Some(seeder),
        create_date: Some(ctx.timestamp),
        write_uid: Some(seeder),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let cons_journal = ctx.db.consolidation_journal().insert(ConsolidationJournal {
        id: 0,
        organization_id: org_id,
        name: "FY2026 Q1 elimination (seed)".to_string(),
        period_id: fiscal_year_2026.id,
        period_name: fiscal_year_2026.name.clone(),
        date_from: ctx.timestamp,
        date_to: ctx.timestamp,
        company_ids: vec![company_id, company_sub.id],
        state: ConsolidationState::Draft,
        total_debit: 0.0,
        total_credit: 0.0,
        elimination_entries: vec![],
        elimination_total: 0.0,
        currency_id: usd_currency_id,
        exchange_rate: 1.0,
        exchange_rate_date: Some(ctx.timestamp),
        notes: Some("Seeded consolidation journal".to_string()),
        created_by: Some(seeder),
        created_at: ctx.timestamp,
        processed_at: None,
        processed_by: None,
        validated_at: None,
        validated_by: None,
        posted_at: None,
        posted_by: None,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    let elim_entry =
        ctx.db
            .consolidation_elimination_entry()
            .insert(ConsolidationEliminationEntry {
                id: 0,
                organization_id: org_id,
                journal_id: cons_journal.id,
                sequence: 1,
                name: "IC receivable elimination".to_string(),
                account_id: cons_acct.id,
                account_code: cons_acct.code.clone(),
                account_name: cons_acct.name.clone(),
                company_id: company_id,
                counterparty_company_id: Some(company_sub.id),
                debit: 1_000.0,
                credit: 0.0,
                currency_id: usd_currency_id,
                amount_currency: 1_000.0,
                elimination_type: "intercompany_receivable".to_string(),
                reference: Some("IC-ELIM-1".to_string()),
                move_id: None,
                is_matched: false,
                matched_entry_id: None,
                notes: None,
                created_at: ctx.timestamp,
                metadata: Some("{\"seed\":true}".to_string()),
            });

    ctx.db
        .consolidation_journal()
        .id()
        .update(ConsolidationJournal {
            elimination_entries: vec![elim_entry.id],
            elimination_total: 1_000.0,
            total_debit: 1_000.0,
            total_credit: 0.0,
            ..cons_journal
        });

    state.payment_term_30 = SeedRef {
        id: payment_term_30.id,
    };
    state.bank_statement_line = SeedRef {
        id: bank_statement_line.id,
    };

    Ok(())
}
