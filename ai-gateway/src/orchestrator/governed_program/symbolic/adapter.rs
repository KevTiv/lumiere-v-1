//! Internal actor-bound Reports transport. The caller selects an existing
//! reservation. Only Reports supplies the manifest, policy and execution pins.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use anyhow::{anyhow, ensure, Context, Result};
use async_trait::async_trait;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{post, MethodRouter},
    Json,
};
use lumiere_auth_context::ActorContext;
use lumiere_policy_core::symbolic::{APPLICATION_CONTRACT, GRAPH_HASH, INPUT, RENDERER};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use stdb_client::StdbClient;
use uuid::Uuid;

use super::{
    acknowledgement, validate_ack, CapabilityAdmission, CapabilityProposal,
    CompiledSymbolicProgram, ConfirmedRun, DecisionOutcome, DesignV1, EffectivePrivacy,
    ExecutionRecovery, ExpenseOffer, GovernedProgramExecutor, PolicyDecision, PrivateReportRef,
    ProtectedReports, RunBinding, SkillVersionRef, ToolOutput, SYMBOLIC_EXPENSE_READ,
    SYMBOLIC_EXPENSE_SKILL,
};
use crate::{
    harness::audit::{CorrelationMetadata, DecisionHashes},
    orchestrator::{
        governed_program::{hash_json, StdbProgramCheckpointStore},
        governed_services::StdbExecutionRecovery,
        work_program::WorkProgramReleaseBinding,
    },
    state::AppState,
    wire_decode::{is_sha256_hex, row_string, unprefixed_identity},
};

const SECRET: &str = "x-lumiere-gateway-secret";
const CALLBACK: &str = "/v1/reports/internal/symbolic-expense";
const MAX_RESPONSE: usize = 128 * 1024;

pub(super) fn uuid<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Uuid, D::Error> {
    let value = String::deserialize(input)?;
    Uuid::parse_str(&value)
        .ok()
        .filter(|id| {
            id.get_version() == Some(uuid::Version::Random)
                && id.get_variant() == uuid::Variant::RFC4122
                && id.to_string() == value
        })
        .ok_or_else(|| serde::de::Error::custom("expected canonical UUID"))
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Confirm,
    Resume,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    action: Action,
    organization_id: u64,
    company_id: u64,
    #[serde(deserialize_with = "uuid")]
    request_id: Uuid,
    #[serde(deserialize_with = "uuid")]
    nonce: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Grant {
    binding: RunBinding,
    manifest_json: String,
    privacy: EffectivePrivacy,
    confirmed: bool,
    #[serde(deserialize_with = "uuid")]
    nonce: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Observed {}

struct ReportsClient<'a> {
    http: reqwest::Client,
    url: reqwest::Url,
    secret: &'a str,
    actor: ActorContext,
    request: Request,
}

impl<'a> ReportsClient<'a> {
    fn new(origin: &str, secret: &'a str, actor: ActorContext, request: Request) -> Result<Self> {
        ensure!(
            request.organization_id == actor.organization_id
                && request.company_id == actor.company_id
                && !secret.trim().is_empty(),
            "private report actor mismatch"
        );
        let mut url = reqwest::Url::parse(origin)?;
        let host = url.host_str().context("missing Reports host")?;
        ensure!(
            url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/"
                && (url.scheme() == "https"
                    || (url.scheme() == "http"
                        && (matches!(host, "localhost" | "127.0.0.1" | "[::1]")
                            || host.ends_with(".railway.internal")))),
            "invalid private Reports origin"
        );
        url.set_path(CALLBACK);
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(90))
            .build()?;
        Ok(Self {
            http,
            url,
            secret,
            actor,
            request,
        })
    }

    async fn call<T: DeserializeOwned>(&self, action: &str) -> Result<T> {
        let mut response = self.http.post(self.url.clone())
            .header(SECRET, self.secret)
            .bearer_auth(&self.actor.token)
            .header("x-stdb-identity", &self.actor.identity)
            .json(&json!({
                "organizationId": self.actor.organization_id, "companyId": self.actor.company_id,
                "requestId": self.request.request_id.to_string(), "nonce": self.request.nonce.to_string(),
                "action": action,
            }))
            .send().await?;
        ensure!(
            response.status() == StatusCode::OK
                && response
                    .content_length()
                    .is_none_or(|length| length <= MAX_RESPONSE as u64),
            "private Reports callback rejected"
        );
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                chunk.len() <= MAX_RESPONSE - bytes.len(),
                "oversized Reports response"
            );
            bytes.extend_from_slice(&chunk);
        }
        ensure!(
            bytes.iter().find(|c| !c.is_ascii_whitespace()) == Some(&b'{'),
            "expected Reports record"
        );
        serde_json::from_slice(&bytes).map_err(|_| anyhow!("invalid private Reports response"))
    }

    async fn grant(&self, action: &str) -> Result<Grant> {
        let grant: Grant = self.call(action).await?;
        ensure!(
            grant.nonce == self.request.nonce
                && grant.binding.observation != grant.nonce
                && grant.binding.observation != self.request.request_id
                && grant.binding.organization_id == self.actor.organization_id
                && grant.binding.company_id == self.actor.company_id
                && grant.binding.actor_identity
                    == unprefixed_identity(&self.actor.identity).to_ascii_lowercase(),
            "private Reports grant mismatch"
        );
        Ok(grant)
    }
}

/// Each HTTP invocation constructs a fresh resolver from the actor's current
/// reservation. All subsequent grants must still name exactly those bytes.
struct Owner<'a> {
    client: ReportsClient<'a>,
    pin: RunBinding,
    program: CompiledSymbolicProgram,
    canonical: String,
    confirmed: AtomicBool,
}

impl<'a> Owner<'a> {
    async fn resolve(client: ReportsClient<'a>) -> Result<Self> {
        let grant = client.grant("grant").await?;
        let program = CompiledSymbolicProgram::resolve(
            grant.manifest_json.as_bytes(),
            &WorkProgramReleaseBinding {
                manifest_sha256: &grant.binding.manifest_sha256,
                application_contract: APPLICATION_CONTRACT,
                input_schema_ref: INPUT,
                output_schema_ref: RENDERER,
            },
        )?;
        let canonical = program.manifest().canonical().map_err(anyhow::Error::msg)?;
        ensure!(
            program.manifest().graph_hash == GRAPH_HASH && canonical == grant.manifest_json,
            "private release pin mismatch"
        );
        grant.binding.context(&program)?;
        let owner = Self {
            client,
            pin: grant.binding,
            program,
            canonical,
            confirmed: AtomicBool::new(grant.confirmed),
        };
        owner.pin.validate_privacy(&grant.privacy)?;
        Ok(owner)
    }

    fn check(&self, grant: Grant, confirmed: bool) -> Result<EffectivePrivacy> {
        ensure!(
            grant.binding == self.pin
                && grant.confirmed == confirmed
                && grant.manifest_json == self.canonical,
            "stale private reservation"
        );
        self.pin.validate_privacy(&grant.privacy)?;
        Ok(grant.privacy)
    }

    /// Match the public key derived by ai/symbolic_runs/state.rs. Equal numeric
    /// IDs on another deployment must not authorize writing its run ledger.
    async fn check_native_run(&self, reader: &StdbClient) -> Result<()> {
        let pin = &self.pin;
        let request = Sha256::digest(format!(
            "symbolic:intent:v1:{}:{}:{}:{}",
            pin.organization_id, pin.company_id, pin.actor_identity, self.client.request.request_id
        ));
        let expected = format!(
            "symbolic-{:x}",
            Sha256::digest(format!("symbolic:run:v1:{request:x}"))
        );
        let rows = reader
            .query_sql(&format!(
                "SELECT run_key, status FROM ai_agent_run WHERE organization_id = {} \
             AND company_id = {} AND id = {} LIMIT 2",
                pin.organization_id, pin.company_id, pin.run_id
            ))
            .await?;
        let [row] = rows.as_slice() else {
            anyhow::bail!("private native run unavailable");
        };
        let status = row_string(row, "status");
        ensure!(
            row_string(row, "runKey") == Some(expected)
                && matches!(
                    (self.confirmed.load(Ordering::Acquire), status.as_deref()),
                    (false, Some("pending")) | (true, Some("completed"))
                ),
            "private native run mismatch"
        );
        Ok(())
    }

    async fn confirmation(&self) -> Result<ConfirmedRun> {
        if self.confirmed.load(Ordering::Acquire) {
            // A repeated confirmation may recover the same durable receipt.
            return ConfirmedRun::restore(&self.program, self.pin.run_id, self).await;
        }
        ensure!(
            self.client.request.action == Action::Confirm,
            "unconfirmed reservation"
        );
        let nonce = self.client.request.nonce;
        ExpenseOffer::prepare(&self.program, self.pin.clone(), nonce, self)
            .await?
            .confirm(nonce, self)
            .await
    }
}

#[async_trait]
impl ProtectedReports for Owner<'_> {
    async fn current_grant(&self, run_id: u64) -> Result<(RunBinding, EffectivePrivacy)> {
        ensure!(run_id == self.pin.run_id, "private grant run mismatch");
        let grant = self.client.grant("grant").await?;
        let privacy = self.check(grant, self.confirmed.load(Ordering::Acquire))?;
        Ok((self.pin.clone(), privacy))
    }

    async fn confirm_once(&self, pin: &RunBinding, nonce: Uuid) -> Result<()> {
        ensure!(
            *pin == self.pin
                && nonce == self.client.request.nonce
                && !self.confirmed.load(Ordering::Acquire),
            "private confirmation mismatch"
        );
        self.check(self.client.grant("confirm").await?, true)?;
        self.confirmed.store(true, Ordering::Release);
        Ok(())
    }

    async fn confirmed_run(&self, run_id: u64) -> Result<RunBinding> {
        ensure!(
            run_id == self.pin.run_id && self.confirmed.load(Ordering::Acquire),
            "unconfirmed private run"
        );
        Ok(self.pin.clone())
    }

    async fn observe_once(&self, pin: &RunBinding, design: &DesignV1) -> Result<()> {
        ensure!(
            *pin == self.pin
                && *design == self.program.manifest().design
                && self.confirmed.load(Ordering::Acquire),
            "private observation mismatch"
        );
        self.client.call::<Observed>("observe").await?;
        Ok(())
    }

    async fn verified_report(&self, pin: &RunBinding) -> Result<PrivateReportRef> {
        ensure!(
            *pin == self.pin && self.confirmed.load(Ordering::Acquire),
            "private release mismatch"
        );
        let receipt: PrivateReportRef = self.client.call("verify").await?;
        ensure!(
            receipt.binding == self.pin && is_sha256_hex(&receipt.artifact_sha256),
            "invalid private receipt"
        );
        Ok(receipt)
    }
}

#[async_trait]
impl CapabilityAdmission for Owner<'_> {
    async fn admit(&self, proposal: &CapabilityProposal, completed: u32) -> Result<PolicyDecision> {
        // The enclosing Observation gate reauthorizes through current_grant
        // immediately before calling this adapter, including on recovery.
        let expected = self.pin.context(&self.program)?.bounded_state;
        ensure!(
            self.confirmed.load(Ordering::Acquire)
                && completed == 0
                && proposal.capability == SYMBOLIC_EXPENSE_READ
                && proposal.arguments == expected
                && !proposal.poll
                && proposal.rationale.is_none(),
            "unexpected private report capability"
        );
        Ok(PolicyDecision {
            outcome: DecisionOutcome::Allow,
            skill: SkillVersionRef::new(SYMBOLIC_EXPENSE_SKILL, 1),
            risk: None,
            reasons: vec![],
            correlation: CorrelationMetadata {
                correlation_id: self.client.request.request_id.to_string(),
                organization_id: self.pin.organization_id,
                company_id: self.pin.company_id,
                actor_id: Some(self.pin.actor_identity.clone()),
                causation_id: None,
            },
            hashes: DecisionHashes {
                request_hash: self.pin.request_sha256.clone(),
                input_hash: hash_json(&expected)?,
                manifest_hash: Some(self.pin.manifest_sha256.clone()),
            },
            enforced_limits: None,
        })
    }

    async fn protect_output(
        &self,
        _: &CapabilityProposal,
        _: u32,
        ack: ToolOutput,
    ) -> Result<ToolOutput> {
        validate_ack(&ack)?;
        Ok(ack)
    }
}

/// A process may lose the observation response after registration. Verify the
/// exact protected artifact before settling its existing, unresolved claim.
struct Recovery<'a> {
    ledger: StdbExecutionRecovery<'a>,
    owner: &'a Owner<'a>,
    resume: bool,
}

#[async_trait]
impl ExecutionRecovery for Recovery<'_> {
    fn recovery_key(&self, run_id: u64, proposal: &CapabilityProposal) -> Result<String> {
        self.ledger.recovery_key(run_id, proposal)
    }

    async fn already_executed(
        &self,
        run_id: u64,
        proposal: &CapabilityProposal,
        key: &str,
    ) -> Result<Option<ToolOutput>> {
        if !self.resume {
            return self.ledger.already_executed(run_id, proposal, key).await;
        }
        if let Some(output) = self
            .ledger
            .existing_private_observation(run_id, proposal, key)
            .await?
        {
            return Ok(Some(output));
        }
        self.owner.verified_report(&self.owner.pin).await?;
        self.owner.pin.authorize(self.owner).await?;
        let ack = acknowledgement();
        self.record_outcome(run_id, proposal, key, &ack).await?;
        Ok(Some(ack))
    }

    async fn record_outcome(
        &self,
        run_id: u64,
        proposal: &CapabilityProposal,
        key: &str,
        output: &ToolOutput,
    ) -> Result<()> {
        validate_ack(output)?;
        self.ledger
            .record_outcome(run_id, proposal, key, output)
            .await
    }
}

async fn execute(state: &AppState, client: ReportsClient<'_>) -> Result<PrivateReportRef> {
    let writer = state
        .stdb
        .as_ref()
        .clone()
        .with_http_client(client.http.clone());
    let reader = state
        .spend_read_stdb
        .as_deref()
        .context("private execution ledger unavailable")?
        .with_query_limits(2, 64 * 1024)?
        .with_http_client(client.http.clone());
    // The actor authenticates only to Reports. Checkpoint and recovery clients
    // are the existing separate service principals on the same placement.
    let tokens = [
        writer.token(),
        reader.token(),
        &client.actor.token,
        client.secret,
    ];
    ensure!(
        writer.base_url() == reader.base_url()
            && writer.module() == reader.module()
            && tokens.iter().enumerate().all(|(index, token)| {
                !token.is_empty() && token.trim() == *token && !tokens[..index].contains(token)
            }),
        "invalid private service credentials"
    );
    let checkpoint_reader = writer.with_query_limits(2, 64 * 1024)?;
    let owner = Owner::resolve(client).await?;
    owner.check_native_run(&checkpoint_reader).await?;
    let run = owner.confirmation().await?;
    let recovery = Recovery {
        ledger: StdbExecutionRecovery {
            writer: &writer,
            reader: &reader,
            organization_id: owner.pin.organization_id,
            company_id: owner.pin.company_id,
        },
        owner: &owner,
        resume: run.resume_only,
    };
    let checkpoints = StdbProgramCheckpointStore {
        writer: &writer,
        reader: &checkpoint_reader,
    };
    GovernedProgramExecutor::run_symbolic(&owner.program, run, &owner, &checkpoints, &recovery)
        .await
}

async fn handle(
    enabled: bool,
    state: AppState,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let unavailable = StatusCode::SERVICE_UNAVAILABLE;
    if !enabled {
        return Err(StatusCode::NOT_FOUND);
    }
    let secret = state.config.internal_secret.as_deref().ok_or(unavailable)?;
    let supplied = headers.get(SECRET).ok_or(StatusCode::UNAUTHORIZED)?;
    let secret_mismatch = Sha256::digest(secret.as_bytes())
        .iter()
        .zip(Sha256::digest(supplied.as_bytes()))
        .fold(0u8, |acc, (a, b)| acc | (a ^ b));
    if headers.contains_key(header::ORIGIN)
        || headers.contains_key("sec-fetch-site")
        || headers.contains_key(header::COOKIE)
        || headers.contains_key(header::AUTHORIZATION)
        || headers.get_all(SECRET).iter().count() != 1
        || secret_mismatch != 0
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let actor = ActorContext::from_headers(&headers).map_err(|_| StatusCode::FORBIDDEN)?;
    if bytes.iter().find(|c| !c.is_ascii_whitespace()) != Some(&b'{') {
        return Err(StatusCode::BAD_REQUEST);
    }
    let request: Request = serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;
    if request.request_id == request.nonce {
        return Err(StatusCode::BAD_REQUEST);
    }
    let origin = state.config.api_server_url.as_deref().ok_or(unavailable)?;
    let client = ReportsClient::new(origin, secret, actor, request).map_err(|_| unavailable)?;
    let receipt = execute(&state, client).await.map_err(|_| unavailable)?;
    Ok(Json(
        json!({"reportId":receipt.report_id.get(),"artifactSha256":receipt.artifact_sha256}),
    ))
}

pub(crate) fn symbolic_expense_route() -> MethodRouter<AppState> {
    let enabled = std::env::var("LUMIERE_SYMBOLIC_EXPENSE_PILOT").as_deref() == Ok("true");
    route(enabled)
}

fn route(enabled: bool) -> MethodRouter<AppState> {
    post(
        move |State(state): State<AppState>, headers: HeaderMap, bytes: Bytes| async move {
            let mut response: Response =
                handle(enabled, state, headers, bytes).await.into_response();
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("private, no-store"),
            );
            response
        },
    )
    .layer(DefaultBodyLimit::max(2048))
}

#[cfg(test)]
mod tests;
