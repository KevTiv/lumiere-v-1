/// Lumiere ERP — SpacetimeDB Module
///
/// # Directory Structure
///
/// ```
/// src/
/// ├── lib.rs          ← crate root: lifecycle reducers + module map (this file)
/// ├── types.rs        ← shared SpacetimeType enums used across domains
/// ├── helpers.rs      ← check_permission, write_audit_log
/// │
/// ├── core/           ← Foundation & Infrastructure  [Phase 1]
/// │   ├── mod.rs
/// │   ├── organization.rs   Organization · OrganizationSettings · Company
/// │   ├── users.rs          UserProfile · UserOrganization · UserSession
/// │   ├── permissions.rs    Role · OrgPermission · FieldPermission · …
/// │   ├── reference.rs      Country · Currency · CurrencyRate · UOM*
/// │   ├── audit.rs          AuditLog · AuditRule
/// │   ├── queue.rs          QueueJob · QueueWorker
/// │   └── privacy.rs        DataClassification* · PrivacyConsent
/// │
/// ├── integrations/   ← External Service Integrations
/// │   ├── mod.rs            Shared integration utilities
/// │   ├── google_drive.rs   Google Drive connections
/// │   └── whatsapp_business.rs  WhatsApp Business accounts
/// │
/// ├── crm/            ← CRM & Contacts              [Phase 2]  (add next)
/// ├── inventory/      ← Products & Stock             [Phase 3–4]
/// ├── sales/          ← Quotations, POS, Delivery    [Phase 5]
/// ├── purchasing/     ← Purchase Orders & Vendors    [Phase 6] ✓
/// ├── accounting/     ← COA, Journals, Tax, Bank     [Phase 7–8]
/// ├── subscriptions/  ← Plans & Deferred Revenue     [Phase 9]
/// ├── manufacturing/  ← BOM, Work Orders             [Phase 10]
/// ├── projects/       ← Projects, Tasks, Timesheets  [Phase 11]
/// ├── documents/      ← Docs & Knowledge Base        [Phase 12]
/// ├── workflow/       ← Workflow Engine              [Phase 13]
/// ├── ai/             ← AI Agents & Embeddings       [Phase 14]
/// ├── data_ops/       ← Import/Export                [Phase 15]
/// ├── analytics/      ← Dashboards & Metrics         [Phase 16]
/// └── iot/            ← IoT Integration              [Phase 20]
/// ```
///
/// # Adding a new domain
/// 1. `mkdir src/<domain>/`
/// 2. Create `src/<domain>/mod.rs` declaring sub-modules
/// 3. In each sub-module file: define `#[spacetimedb::table]` structs and
///    `#[spacetimedb::reducer]` fns — tables and reducers co-located
/// 4. Add `pub mod <domain>;` below in this file
/// 5. Use `crate::helpers::check_permission` and `crate::helpers::write_audit_log`
///    for multi-tenancy and auditing
use spacetimedb::ReducerContext;

// ── Shared utilities ─────────────────────────────────────────────────────────
mod generated_reconstruction_apply;
pub mod helpers;
pub mod types;

// ── Domain modules ────────────────────────────────────────────────────────────
pub mod accounting; // Phase 7–8 — Chart of Accounts, Journal Entries, Tax, Bank
pub mod ai; // Phase 14 — AI Agents & Embeddings
pub mod analytics; // Phase 16 — Dashboards & Metrics
pub mod core;
pub mod crm;
pub mod data_ops; // Phase 15 — CSV Import/Export
pub mod documents; // Phase 12 — Docs & Knowledge Base
pub mod expenses; // Phase 19 — Employee Expenses
pub mod fleet; // Phase 22 — Fleet Vehicles, POS Terminals & Warehouse Geo
pub mod formalities;
pub mod forms; // Unified form configuration system
pub mod helpdesk; // Phase 18 — Helpdesk & Support Tickets
pub mod hr; // Phase 17 — HR, Leaves, Contracts, Payroll
pub mod integrations; // Phase 2 — CRM & Contacts
pub mod inventory; // Phase 3–4 — Products & Inventory
pub mod iot; // Phase 20 — IoT Integration (devices, telemetry, actions)
pub mod manufacturing; // Phase 10 — BOM, Work Orders
pub mod presentation;
pub mod projects; // Phase 11 — Projects, Tasks, Timesheets
pub mod proposals; // Phase 21 — Sales Proposals & Tenders
pub mod purchasing; // Phase 6 — Purchase Orders & Supply Chain
pub mod sales; // Phase 5 — Quotations, POS, Delivery
#[cfg(feature = "dev-module")]
pub mod seed;
pub mod submissions;
pub mod subscriptions; // Phase 9 — Subscription & Advanced Billing
pub mod workflow; // Phase 13 — Workflow Engine // Dev-only — seed_dev_data reducer for local development

/// Shared org/company/COA fixture for domain test reducers.
/// Source lives in `tests/harness/mod.rs`.
#[path = "../tests/harness/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod test_harness;

/// Inventory domain tests — call `run_all_inventory_tests` reducer to execute.
#[path = "../tests/inventory/tests/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod inventory_tests;

/// Accounting domain tests — call `run_all_accounting_tests` reducer to execute.
#[path = "../tests/accounting/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod accounting_tests;

/// Sales domain tests — call `run_all_sales_tests` reducer to execute.
#[path = "../tests/sales/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod sales_tests;

/// CRM domain tests — call `run_all_crm_tests` reducer to execute.
#[path = "../tests/crm/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod crm_tests;

/// Purchasing domain tests — call `run_purchasing_bill_balanced_test` reducer to execute.
#[path = "../tests/purchasing/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod purchasing_tests;

/// Expenses domain tests — call `run_all_expenses_tests` reducer to execute.
#[path = "../tests/expenses/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod expenses_tests;

/// HR domain tests — call `run_all_hr_tests` reducer to execute.
#[path = "../tests/hr/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod hr_tests;

/// Subscriptions domain tests — call `run_all_subscriptions_tests` reducer to execute.
#[path = "../tests/subscriptions/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod subscriptions_tests;

/// Projects / PSA domain tests — call `run_all_projects_tests` reducer to execute.
#[path = "../tests/projects/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod projects_tests;

/// Fleet / field-assets domain tests — call `run_all_fleet_tests` reducer to execute.
#[path = "../tests/fleet/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod fleet_tests;

/// Proposals / tenders domain tests — call `run_all_proposals_tests` reducer to execute.
#[path = "../tests/proposals/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod proposals_tests;

/// Platform module smoke tests — helpdesk, HR, manufacturing, documents, workflow, subscriptions.
#[path = "../tests/platform/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod platform_tests;

/// Workflow definition, queue-adjacent, and calendar foundation tests.
#[path = "../tests/workflow/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod workflow_tests;

/// Core domain tests — call `run_all_core_tests` reducer to execute.
#[path = "../tests/core/tests/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod core_tests;

/// Manufacturing domain tests — call `run_all_manufacturing_tests` reducer to execute.
#[path = "../tests/manufacturing/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod manufacturing_tests;

/// AI domain tests — call `run_all_ai_tests` reducer to execute.
#[path = "../tests/ai/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod ai_tests;

/// Analytics domain tests — call `run_all_analytics_tests` reducer to execute.
#[path = "../tests/analytics/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod analytics_tests;

/// IoT domain tests — call `run_all_iot_tests` reducer to execute.
#[path = "../tests/iot/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod iot_tests;

/// Helpdesk domain tests — call `run_all_helpdesk_tests` reducer to execute.
#[path = "../tests/helpdesk/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod helpdesk_tests;

/// Integrations domain tests — call `run_all_integrations_tests` reducer to execute.
#[path = "../tests/integrations/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod integrations_tests;

/// Data-operations tests — call `run_data_ops_commit_test` reducer.
#[path = "../tests/data_ops/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod data_ops_tests;

/// Pre-tenant adversarial certification cases — invoked from existing domain test reducers.
#[path = "../tests/pretenant/mod.rs"]
#[cfg(feature = "dev-module")]
pub mod pretenant_cert;

use crate::core::migrations::apply_pending_global_migrations;
use crate::core::users::{
    ensure_user_profile_for_organization, find_user_profile_for_identity, user_organization,
    user_profile, user_session, UserProfile, UserSession,
};
use crate::crm::presence::opportunity_presence;
use crate::proposals::proposals::proposal_presence;

/// Run accounting, inventory, sales, and CRM domain test suites in one call.
/// Core tests run separately via `run_all_core_tests` (e2e-smoke Makefile).
/// `spacetime call <db> run_all_domain_tests`
#[spacetimedb::reducer]
#[cfg(feature = "dev-module")]
pub fn run_all_domain_tests(ctx: &ReducerContext) -> Result<(), String> {
    accounting_tests::run_all_accounting_tests(ctx).map_err(|e| format!("accounting: {e}"))?;
    inventory_tests::run_all_inventory_tests(ctx).map_err(|e| format!("inventory: {e}"))?;
    sales_tests::run_all_sales_tests(ctx).map_err(|e| format!("sales: {e}"))?;
    crm_tests::run_all_crm_tests(ctx).map_err(|e| format!("crm: {e}"))?;
    purchasing_tests::run_all_purchasing_tests(ctx).map_err(|e| format!("purchasing: {e}"))?;
    expenses_tests::run_all_expenses_tests(ctx).map_err(|e| format!("expenses: {e}"))?;
    hr_tests::run_all_hr_tests(ctx).map_err(|e| format!("hr: {e}"))?;
    subscriptions_tests::run_all_subscriptions_tests(ctx)
        .map_err(|e| format!("subscriptions: {e}"))?;
    projects_tests::run_all_projects_tests(ctx).map_err(|e| format!("projects: {e}"))?;
    fleet_tests::run_all_fleet_tests(ctx).map_err(|e| format!("fleet: {e}"))?;
    proposals_tests::run_all_proposals_tests(ctx).map_err(|e| format!("proposals: {e}"))?;
    manufacturing_tests::run_all_manufacturing_tests(ctx)
        .map_err(|e| format!("manufacturing: {e}"))?;
    platform_tests::run_all_platform_tests(ctx).map_err(|e| format!("platform: {e}"))?;
    workflow_tests::run_all_workflow_foundation_tests(ctx)
        .map_err(|e| format!("workflow foundations: {e}"))?;
    workflow_tests::run_all_workflow_deterministic_core_tests(ctx)
        .map_err(|e| format!("workflow deterministic core: {e}"))?;
    workflow_tests::run_all_workflow_human_effect_tests(ctx)
        .map_err(|e| format!("workflow human effects: {e}"))?;
    ai_tests::run_all_ai_tests(ctx).map_err(|e| format!("ai: {e}"))?;
    analytics_tests::run_all_analytics_tests(ctx).map_err(|e| format!("analytics: {e}"))?;
    iot_tests::run_all_iot_tests(ctx).map_err(|e| format!("iot: {e}"))?;
    helpdesk_tests::run_all_helpdesk_tests(ctx).map_err(|e| format!("helpdesk: {e}"))?;
    integrations_tests::run_all_integrations_tests(ctx)
        .map_err(|e| format!("integrations: {e}"))?;
    data_ops_tests::run_data_ops_commit_test(ctx).map_err(|e| format!("data_ops: {e}"))?;
    log::info!("✅ run_all_domain_tests complete");
    Ok(())
}

// ── Lifecycle reducers ────────────────────────────────────────────────────────

/// Called once when the module is first published.
/// Use this to seed system roles, default currencies, etc.
#[spacetimedb::reducer(init)]
pub fn init(ctx: &ReducerContext) {
    crate::ai::platform_defaults::ensure_builtin_skill_catalog(ctx)
        .expect("compiled AI skill catalog must be valid");
    if let Err(error) = apply_pending_global_migrations(ctx) {
        log::warn!("Global migrations skipped during init: {error}");
    }
    log::info!("Lumiere ERP module initialised");
}

/// Called every time a client connects.
/// Updates the organization-owned profile on connection. A newly provisioned
/// identity has no ERP profile until it joins its first organization; this
/// prevents a shared/sentinel global profile row from being created.
#[spacetimedb::reducer(client_connected)]
pub fn identity_connected(ctx: &ReducerContext) {
    if let Some(profile) = find_user_profile_for_identity(ctx, ctx.sender()) {
        if crate::core::reconstruction::require_writes_unfenced(ctx, profile.organization_id)
            .is_err()
        {
            return;
        }
        ctx.db.user_profile().id().update(UserProfile {
            last_login: Some(ctx.timestamp),
            updated_at: ctx.timestamp,
            ..profile
        });
    } else if let Some(membership) = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .find(|membership| membership.is_active && membership.is_default)
        .or_else(|| {
            ctx.db
                .user_organization()
                .user_org_by_user()
                .filter(&ctx.sender())
                .find(|membership| membership.is_active)
        })
    {
        if crate::core::reconstruction::require_writes_unfenced(ctx, membership.organization_id)
            .is_err()
        {
            return;
        }
        ensure_user_profile_for_organization(ctx, ctx.sender(), membership.organization_id);
    }
}

/// Called every time a client disconnects.
/// Marks all active sessions for this identity as inactive and cleans up presence rows.
#[spacetimedb::reducer(client_disconnected)]
pub fn identity_disconnected(ctx: &ReducerContext) {
    let sessions: Vec<_> = ctx
        .db
        .user_session()
        .session_by_user()
        .filter(&ctx.sender())
        .filter(|s| s.is_active)
        .collect();

    for session in sessions {
        ctx.db.user_session().id().update(UserSession {
            is_active: false,
            ..session
        });
    }

    // Clean up proposal presence rows for this user
    let presence_ids: Vec<u64> = ctx
        .db
        .proposal_presence()
        .presence_by_user()
        .filter(&ctx.sender())
        .map(|p| p.id)
        .collect();

    for id in presence_ids {
        ctx.db.proposal_presence().id().delete(&id);
    }

    // Clean up opportunity presence rows for this user
    let opp_presence_ids: Vec<u64> = ctx
        .db
        .opportunity_presence()
        .opp_presence_by_user()
        .filter(&ctx.sender())
        .map(|p| p.id)
        .collect();

    for id in opp_presence_ids {
        ctx.db.opportunity_presence().id().delete(&id);
    }

    crate::documents::presence::clear_all_presence_for_sender(ctx);
}
