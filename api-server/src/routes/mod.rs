//! Domain routes mirroring Next.js `/api/*` (Phase 2). Mounted under `/v1` in `http_app`.

mod accounting;
mod admin;
mod ai_capabilities;
mod ai_certifications;
pub(crate) mod ai_chat_acceptance;
mod ai_evidence;
mod ai_index_jobs;
pub(crate) mod ai_privacy;
mod ai_skill_user_access;
mod assistant_chat_references;
pub(crate) mod auth;
mod bootstrap;
mod chat_context;
mod country_packs;
mod document_triage;
mod documents;
pub(crate) use documents::workbook_remote::automation::start_worker as start_workbook_automation;
mod evidence_inspection;
pub(crate) mod farm_batches;
mod finance_reviews;
mod harness_plans;
pub(crate) mod health;
mod history;
mod import;
mod import_inspection;
mod import_reviews;
pub(crate) use import_reviews::full_administrator;
pub(crate) mod spreadsheet_writeback;
pub(crate) use import_reviews::rollout_guard::verify_at_startup as verify_import_writer_schema;
pub(crate) use import_reviews::{start_import_assessments, start_import_runs};
mod calendar_bridge;
mod inventory;
mod knowledge_guides;
mod mail;
mod messaging;
mod meta_groups;
mod meta_outbound;
mod mobile_money;
mod offline;
pub(crate) mod operations;
mod pagination;
mod presentation;
mod product_discount_comparison;
mod proposals;
pub(crate) mod queries;
mod register_reports;
pub(crate) mod reports;
mod rwanda_statutory_readiness;
mod sales;
mod session;
mod settings;
mod statement_imports;
mod statutory_adapters;
mod submissions;
mod team_chat;
mod vertical_packs;
mod whatsapp_history;
pub(crate) mod whatsapp_meta;
mod whatsapp_webhooks;

use std::sync::Arc;

use axum::Router;

use crate::state::AppState;

pub fn domain_router() -> Router<Arc<AppState>> {
    Router::new()
        .merge(ai_capabilities::router())
        .merge(ai_chat_acceptance::router())
        .merge(ai_certifications::router())
        .merge(ai_evidence::router())
        .merge(ai_index_jobs::router())
        .merge(ai_privacy::router())
        .merge(ai_skill_user_access::router())
        .merge(product_discount_comparison::router())
        .merge(assistant_chat_references::router())
        .merge(chat_context::router())
        .merge(crate::evidence_ingestion::router())
        .merge(evidence_inspection::router())
        .merge(finance_reviews::router())
        .merge(harness_plans::router())
        .merge(farm_batches::router())
        .merge(auth::router())
        .merge(session::router())
        .merge(sales::router())
        .merge(accounting::router())
        .merge(history::router())
        .merge(document_triage::router())
        .merge(documents::router())
        .merge(knowledge_guides::router())
        .merge(mail::router())
        .merge(messaging::router())
        .merge(inventory::router())
        .merge(offline::router())
        .merge(settings::router())
        .merge(statement_imports::router())
        .merge(bootstrap::router())
        .merge(import::router())
        .merge(import_inspection::router())
        .merge(spreadsheet_writeback::router())
        .merge(import_reviews::router())
        .merge(admin::router())
        .merge(proposals::router())
        .merge(presentation::router())
        .merge(submissions::router())
        .merge(reports::router())
        .merge(country_packs::router())
        .merge(statutory_adapters::router())
        .merge(rwanda_statutory_readiness::router())
        .merge(vertical_packs::router())
        .merge(calendar_bridge::router())
        .merge(team_chat::router())
        .merge(register_reports::router())
        .merge(meta_groups::router())
        .merge(whatsapp_history::router())
        .merge(meta_outbound::router())
        .merge(whatsapp_webhooks::router())
        .merge(whatsapp_meta::router())
        .merge(mobile_money::router())
}
