/// Dev-only seed reducer — populates the local SpacetimeDB with realistic mock data.
///
/// # Usage
/// ```bash
/// spacetime call lumiere-v1 seed_dev_data '{}'
/// ```
///
/// Idempotent: exits immediately if "Lumiere Demo Corp" org already exists.
/// Safe to re-run after `spacetime publish --clear-database`.
use spacetimedb::{ReducerContext, Table};

use crate::core::organization::{company, organization};
use crate::workflow::calendar::activate_foundation_calendar_packs;
use crate::workflow::packs::activate_foundation_workflow_template_packs;

mod accounting_advanced;
mod accounting_bills_payments;
mod accounting_coa;
mod accounting_extra_moves;
mod accounting_invoices;
mod accounting_tax_analytic;
mod ai;
mod core;
mod crm;
mod dev_admin;
mod documents_analytics;
mod e2e_fixtures;
mod expenses_subscriptions;
mod helpers;
mod hr_projects;
mod inventory;
mod manufacturing_hr_ext;
mod meta_infra;
mod meta_workflow;
mod ops_inventory;
mod ops_manufacturing;
mod ops_pos;
mod ops_reports_fleet;
mod sales_purchasing;
mod state;

pub(crate) use helpers::seed_posted_payment;

use e2e_fixtures::{ensure_canonical_e2e_seed_rows, ensure_finance_e2e_company_prerequisites};
use helpers::require_dev_reducers_enabled;
use state::SeedState;

#[spacetimedb::reducer]
pub fn seed_dev_data(ctx: &ReducerContext) -> Result<(), String> {
    require_dev_reducers_enabled()?;

    // ── Idempotency guard ─────────────────────────────────────────────────────
    if let Some(existing_org) = ctx
        .db
        .organization()
        .iter()
        .find(|o| o.name == "Lumiere Demo Corp")
    {
        // Older local databases can contain the original demo organization
        // without the later proposal/manufacturing coverage rows. Backfill
        // only those canonical rows instead of rerunning the full seed (which
        // would duplicate every ERP fixture).
        ensure_canonical_e2e_seed_rows(ctx, existing_org.id)?;
        log::info!("[seed] Already seeded — canonical coverage verified.");
        return Ok(());
    }
    log::info!("[seed] Starting seed_dev_data…");

    let mut state = SeedState::new(ctx.sender());

    core::seed_core(ctx, &mut state)?;
    crm::seed_crm(ctx, &mut state)?;
    inventory::seed_inventory(ctx, &mut state)?;
    sales_purchasing::seed_sales_purchasing(ctx, &mut state)?;
    accounting_coa::seed_accounting_coa(ctx, &mut state)?;
    accounting_invoices::seed_accounting_invoices(ctx, &mut state)?;
    accounting_extra_moves::seed_accounting_extra_moves(ctx, &mut state)?;
    accounting_bills_payments::seed_accounting_bills_payments(ctx, &mut state)?;
    accounting_tax_analytic::seed_accounting_tax_analytic(ctx, &mut state)?;
    accounting_advanced::seed_accounting_advanced(ctx, &mut state)?;
    hr_projects::seed_hr_projects(ctx, &mut state)?;
    manufacturing_hr_ext::seed_manufacturing_hr_ext(ctx, &mut state)?;
    expenses_subscriptions::seed_expenses_subscriptions(ctx, &state)?;
    documents_analytics::seed_documents_analytics(ctx, &mut state)?;
    ai::seed_ai(ctx, &mut state)?;
    meta_infra::seed_meta_infra(ctx, &mut state)?;
    meta_workflow::seed_meta_workflow(ctx, &mut state)?;
    ops_pos::seed_ops_pos(ctx, &mut state)?;
    ops_inventory::seed_ops_inventory(ctx, &mut state)?;
    ops_manufacturing::seed_ops_manufacturing(ctx, &state)?;
    ops_reports_fleet::seed_ops_reports_fleet(ctx, &state)?;

    let org_id = state.org_id;
    let company_id = state.company_id;
    activate_foundation_calendar_packs(ctx)?;
    activate_foundation_workflow_template_packs(ctx, org_id)?;

    let seeded_company_ids = ctx
        .db
        .company()
        .iter()
        .filter(|company| company.organization_id == org_id)
        .map(|company| company.id)
        .collect::<Vec<_>>();
    for seeded_company_id in seeded_company_ids {
        ensure_finance_e2e_company_prerequisites(ctx, org_id, seeded_company_id)?;
    }

    log::info!(
        "[seed] Complete. org_id={} company_id={} products=3 contacts=5 leads=5 opportunities=3 tickets=3 \
        workcenters=2 boms=1 employees=3 leave_types=3 contracts=3 payslips=2 expenses=2 \
        subscriptions=1 timesheets=3 folders=2 documents=2 dashboards=1 ai_agents=1 \
        pos_orders=1 pickings=1 manufacturing_orders=1 financial_reports=4 coverage_phase=enabled",
        org_id, company_id
    );

    Ok(())
}

/// Provisions an admin user for local development and tests.
///
/// Finds the first seeded organization (creating a minimal dev org if needed),
/// ensures the caller has an active `UserOrganization` and `UserProfile`, and
/// assigns the `owner` role.
#[spacetimedb::reducer]
pub fn ensure_dev_admin(ctx: &ReducerContext) -> Result<(), String> {
    dev_admin::ensure_dev_admin_impl(ctx)
}
