pub mod action_draft_bridge;
pub mod actions;
pub mod alpha_analytics;
pub mod context;
pub mod distributor;
pub(crate) mod document_evidence;
pub mod document_triage;
pub mod evidence;
pub mod forms;
mod guide_retrieval;
pub mod harness_descriptor;
pub mod harness_skills;
pub mod health;
pub mod import;
pub mod inventory;
pub mod local_runner;
pub mod ocr;
pub(crate) mod passage_retrieval;
pub mod policy;
pub mod rag;
pub(crate) mod rag_outcome;
pub(crate) mod rag_ui_actions;
pub(crate) mod read_plan;
pub mod report;
pub mod reviewed_plans;
pub mod run_lifecycle;
pub(crate) mod runner_inventory;
pub mod search;
pub mod skill_bindings;
pub mod skills;
pub(crate) mod workbook_actions;
pub(crate) mod workbook_activity;

pub mod platform_profile;

use crate::error::{AppError, AppResult};

fn validate_harness_scope(org_id: u64, company_id: u64, stdb_token: &str) -> AppResult<()> {
    if org_id == 0 {
        return Err(AppError::BadRequest("org_id is required".into()));
    }
    if company_id == 0 {
        return Err(AppError::BadRequest("company_id is required".into()));
    }
    if stdb_token.trim().is_empty() {
        return Err(AppError::BadRequest("stdb_token is required".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn harness_scope_rejects_missing_values_in_request_order() {
        for (org, company, token, expected) in [
            (0, 0, "", "org_id is required"),
            (1, 0, "", "company_id is required"),
            (1, 2, " \t", "stdb_token is required"),
        ] {
            assert!(matches!(
                validate_harness_scope(org, company, token),
                Err(AppError::BadRequest(message)) if message == expected
            ));
        }
        assert!(validate_harness_scope(1, 2, " token ").is_ok());
    }
}
