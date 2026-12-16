//! Current policy derived from the session authority or an internal tenant job.
use std::time::Duration;

use anyhow::{ensure, Context, Result};
use lumiere_policy_core::tenant_privacy::EffectivePrivacy;
use serde::Deserialize;
use stdb_client::StdbClient;

use crate::{harness::ActorCredentials, state::AppState};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ScopedPrivacy {
    organization_id: u64,
    company_id: u64,
    actor_identity: String,
    privacy: EffectivePrivacy,
}

pub(crate) async fn resolve(
    state: &AppState,
    org_id: u64,
    company_id: u64,
    actor: &ActorCredentials,
) -> Result<EffectivePrivacy> {
    let api = state
        .config
        .api_server_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .context("Harness privacy authority is unavailable")?;
    let expected = lumiere_auth_context::ActorContext::new(
        &actor.identity_hex,
        &actor.stdb_token,
        org_id,
        company_id,
    )?;
    let response = state
        .http
        .get(format!(
            "{}/v1/ai/harness/privacy-policy/effective",
            api.trim_end_matches('/')
        ))
        .query(&[("companyId", company_id)])
        .bearer_auth(&expected.token)
        .header("x-stdb-identity", &expected.identity)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .context("Harness privacy authority is unavailable")?;
    ensure!(
        response.status().is_success(),
        "Harness privacy authority denied the request"
    );
    let scoped: ScopedPrivacy = response
        .json()
        .await
        .context("Invalid harness privacy authority response")?;
    let identity = expected.identity.to_ascii_lowercase();
    ensure!(
        scoped.organization_id == org_id
            && scoped.company_id == company_id
            && scoped.actor_identity == identity.trim_start_matches("0x"),
        "Harness privacy authority scope mismatch"
    );
    Ok(scoped.privacy)
}

pub(crate) async fn resolve_for_service(
    stdb: &StdbClient,
    org_id: u64,
) -> Result<EffectivePrivacy> {
    ensure!(org_id > 0, "Harness privacy organization is required");
    let rows = stdb
        .with_query_limits(2, 262_144)?
        .query_sql(&format!(
            "SELECT feature_flags FROM organization_settings WHERE organization_id = {org_id} LIMIT 2"
        ))
        .await?;
    Ok(stdb_auth::harness_privacy_document(&rows)
        .map_err(anyhow::Error::msg)?
        .for_service())
}
