//! Typed boundaries around native procedures and reducers. The generated registry
//! rejects missing contracts. A private procedure must return one JSON string.
//! The native SATS codec separates numeric suffixes (`request_sha_256`).
//! The procedure and gateway JSON use the explicitly defined `requestSha256`.
use std::time::Duration;

use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use stdb_client::{ReducerCall, StdbClient};

use super::*;

pub(super) enum Lookup<'a> {
    Inbox,
    Request(&'a str),
    Report(u64),
}

pub(super) async fn lookup<T: DeserializeOwned>(
    context: &TrustedOperationContext,
    company: u64,
    key: Lookup<'_>,
) -> Result<T, ApiError> {
    let org = context.organization_id();
    let (name, args) = match key {
        Lookup::Inbox => ("list_ai_symbolic_proposals", json!([org, company])),
        Lookup::Request(id) => ("get_ai_symbolic_run", json!([org, company, id])),
        Lookup::Report(id) => ("get_ai_symbolic_report_run", json!([org, company, id])),
    };
    let client = context.client();
    let url = format!(
        "{}/v1/database/{}/call/{}",
        client.base_url(),
        client.module(),
        name
    );
    let response = transport()?
        .post(url)
        .bearer_auth(client.token())
        .json(&args)
        .send()
        .await
        .map_err(|_| unavailable())?;
    let encoded: String = read_bounded(response, 256 * 1024).await?;
    serde_json::from_str::<Option<T>>(&encoded)
        .map_err(|_| unavailable())?
        .ok_or_else(stale)
}

pub(super) fn transport() -> Result<reqwest::Client, ApiError> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| unavailable())?;
    Ok(CLIENT.get_or_init(|| client).clone())
}

pub(super) async fn read_bounded<T: DeserializeOwned>(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<T, ApiError> {
    if response.status() != StatusCode::OK {
        return Err(unavailable());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if chunk.len() > limit - bytes.len() {
            return Err(unavailable());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| unavailable())
}

pub(super) enum Decision {
    Decide,
    Reserve,
    Confirm,
}

pub(super) async fn decide(
    state: &AppState,
    context: &TrustedOperationContext,
    action: Decision,
    params: Value,
) -> Result<(), ApiError> {
    let name = match action {
        Decision::Decide => "decide_ai_symbolic_proposal",
        Decision::Reserve => "reserve_ai_symbolic_run",
        Decision::Confirm => "confirm_ai_symbolic_run",
    };
    context.require_current_placement(&state.organization_placements)?;
    let call = ReducerCall::from_name(name, json!([context.organization_id(), params]))
        .map_err(|_| unavailable())?;
    context
        .client()
        .clone()
        .with_http_client(transport()?)
        .call_reducer(call)
        .await
        .map_err(|_| unavailable())
}

/// Only the internal Reports callback can construct a writer. Its credential
/// cannot be used for reads, proposal decisions or user confirmation.
pub(in crate::routes::reports) struct ReportWriter<'a> {
    state: &'a AppState,
    client: StdbClient,
    #[cfg(test)]
    isolated_test: bool,
}
impl<'a> ReportWriter<'a> {
    pub(super) fn new(
        state: &'a AppState,
        session: &ApiSession,
        pilot: &Pilot,
    ) -> Result<Self, ApiError> {
        if pilot.writer_token.is_empty()
            || pilot.writer_token == session.stdb_token
            || state.stdb.token() == pilot.writer_token
        {
            return Err(unavailable());
        }
        let client = state
            .client_with_token(&pilot.writer_token)
            .with_http_client(transport()?);
        Ok(Self {
            state,
            client,
            #[cfg(test)]
            isolated_test: false,
        })
    }

    #[cfg(test)]
    pub(in crate::routes::reports) fn for_test(state: &'a AppState) -> Self {
        Self {
            state,
            client: state.client_with_token("report-writer"),
            isolated_test: true,
        }
    }

    async fn write(
        &self,
        run: &RunBinding,
        name: &'static str,
        params: Value,
    ) -> Result<(), ApiError> {
        use crate::organization_placement::OrganizationPlacementResolver;
        let placement = self
            .state
            .organization_placements
            .resolve(run.organization_id)
            .map_err(|_| unavailable())?;
        if !placement.lifecycle().permits_business_execution()
            || placement.generation().get() != run.placement_generation
            || run.expires_at_unix <= Utc::now().timestamp()
        {
            return Err(stale());
        }
        let call = ReducerCall::from_name(name, json!([run.organization_id, params]))
            .map_err(|_| unavailable())?;
        self.client
            .call_reducer(call)
            .await
            .map_err(|_| unavailable())
    }

    pub(super) async fn claim(&self, run: &RunBinding, nonce: &str) -> Result<(), ApiError> {
        self.write(
            run,
            "claim_ai_symbolic_run",
            json!({
                "company_id": run.company_id,
                "run_id": run.run_id,
                "nonce": nonce,
                "request_sha_256": run.request_sha256,
                "observation": run.observation,
                "placement_generation": run.placement_generation
            }),
        )
        .await
    }

    /// Best effort after an exclusive claim. If the owner is unavailable
    /// the reservation sweep closes expired claims without repeating a read.
    pub(super) async fn interrupted(&self, run: &RunBinding) {
        let _ = self
            .write(
                run,
                "fail_ai_symbolic_run",
                json!({
                    "company_id": run.company_id,
                    "run_id": run.run_id,
                    "placement_generation": run.placement_generation,
                    "uncertain": true
                }),
            )
            .await;
    }

    pub(in crate::routes::reports) async fn pin_observation(
        &self,
        run: &RunBinding,
        observation_sha256: &str,
    ) -> Result<(), ApiError> {
        #[cfg(test)]
        if self.isolated_test {
            assert!(run.valid() && digest_text(observation_sha256));
            return Ok(());
        }
        self.write(
            run,
            "pin_ai_symbolic_observation",
            json!({
                "company_id": run.company_id,
                "run_id": run.run_id,
                "observation": run.observation,
                "observation_sha_256": observation_sha256,
                "placement_generation": run.placement_generation
            }),
        )
        .await
    }

    pub(super) async fn register(
        &self,
        run: &RunBinding,
        receipt: &Receipt,
    ) -> Result<(), ApiError> {
        self.write(
            run,
            "register_ai_symbolic_report",
            json!({
                "company_id": run.company_id,
                "run_id": run.run_id,
                "report_id": receipt.report_id,
                "observation_sha_256": receipt.observation_sha256,
                "artifact_sha_256": receipt.artifact_sha256,
                "placement_generation": run.placement_generation
            }),
        )
        .await
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Run {
    pub binding: RunBinding,
    pub manifest_json: String,
    pub month: String,
    pub timezone: String,
    pub nonce: String,
    pub state: String,
    pub confirmed: bool,
    pub proposal_id: Option<u64>,
    pub program_version_id: u64,
    pub report_id: Option<u64>,
    pub artifact_sha256: Option<String>,
    pub observation_sha256: Option<String>,
}

impl Run {
    pub(super) fn receipt(&self) -> Result<Receipt, ApiError> {
        if self.state != "completed" || !self.confirmed {
            return Err(unavailable());
        }
        Ok(Receipt {
            report_id: self
                .report_id
                .filter(|id| *id > 0)
                .ok_or_else(unavailable)?,
            artifact_sha256: self
                .artifact_sha256
                .clone()
                .filter(|v| digest_text(v))
                .ok_or_else(unavailable)?,
            observation_sha256: self
                .observation_sha256
                .clone()
                .filter(|v| digest_text(v))
                .ok_or_else(unavailable)?,
        })
    }

    pub(super) fn authorize(
        &self,
        admission: &ProtectedReportAdmission,
        nonce: &str,
    ) -> Result<ManifestV2, ApiError> {
        let pin = &self.binding;
        if !pin.valid()
            || pin.organization_id != admission.context.organization_id()
            || pin.actor_identity != admission.context.actor_identity()
            || pin.company_id != admission.company
            || pin.privacy_revision != admission.revision
            || pin.placement_generation != admission.context.placement_generation()?.get()
            || pin.expires_at_unix <= Utc::now().timestamp()
            || self.nonce != nonce
            || self.proposal_id.is_none_or(|id| id == 0)
            || self.program_version_id == 0
        {
            return Err(stale());
        }
        let manifest = ManifestV2::parse(self.manifest_json.as_bytes()).map_err(|_| stale())?;
        if manifest.content_hash().map_err(|_| stale())? != pin.manifest_sha256
            || manifest.canonical().map_err(|_| stale())? != self.manifest_json
            || manifest.graph_hash != GRAPH_HASH
            || manifest.application_contract != APPLICATION_CONTRACT
        {
            return Err(stale());
        }
        Ok(manifest)
    }
}
