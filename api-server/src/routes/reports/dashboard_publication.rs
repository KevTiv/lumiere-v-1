use std::sync::Arc;

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;

use crate::{
    commands::dispatch_session_reducer, error::ApiError, state::AppState, web_session::OrgSession,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Publish {
    organization_id: String,
    expected_revision: u64,
    publication: serde_json::Value,
}

impl Publish {
    fn arguments(
        self,
        org: u64,
        company: u64,
        dashboard: u64,
    ) -> Result<serde_json::Value, ApiError> {
        if org == 0 || self.organization_id != org.to_string() || company == 0 || dashboard == 0 {
            return Err(ApiError::Forbidden("Dashboard scope mismatch".into()));
        }
        let publication = self.publication.to_string();
        if !self.publication.is_object() || publication.len() > 32_768 {
            return Err(ApiError::BadRequest("Invalid dashboard publication".into()));
        }
        Ok(serde_json::json!([
            org,
            company,
            dashboard,
            self.expected_revision,
            publication
        ]))
    }
}

pub(super) async fn publish(
    State(state): State<Arc<AppState>>,
    Path((company, dashboard)): Path<(u64, u64)>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(request): Json<Publish>,
) -> Result<StatusCode, ApiError> {
    let args = request.arguments(organization_id, company, dashboard)?;
    dispatch_session_reducer(&state, &session, "publish_dashboard", args).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn enforces_session_scope_and_retains_reviewed_revision() {
        let request = || Publish {
            organization_id: "9".into(),
            expected_revision: 4,
            publication: serde_json::json!({"placements":[]}),
        };
        assert!(request().arguments(8, 2, 1).is_err());
        assert!(request().arguments(9, 0, 1).is_err());
        assert_eq!(
            request().arguments(9, 2, u64::MAX).unwrap(),
            serde_json::json!([9, 2, u64::MAX, 4, r#"{"placements":[]}"#])
        );
    }
}
