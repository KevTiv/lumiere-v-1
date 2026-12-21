//! Route-specific mutations for symbolic expense reports. These contracts
//! remain denied to generic dispatch, with distinct actor and writer authority.

use chrono::Utc;

use super::*;
#[cfg(test)]
use crate::reports::symbolic::program::digest_text;
use crate::reports::symbolic::program::{Receipt, RunBinding};

pub(crate) enum ActorAction {
    Decide,
    Reserve,
    Confirm,
    ConfigureEndpoint,
    SetEndpointEnabled,
    SetGrant,
}

impl ActorAction {
    fn signature(&self) -> (&'static str, &'static str) {
        match self {
            Self::Decide => (
                "decide_ai_symbolic_proposal",
                "DecideAiSymbolicProposalParams",
            ),
            Self::Reserve => ("reserve_ai_symbolic_run", "ReserveAiSymbolicRunParams"),
            Self::Confirm => ("confirm_ai_symbolic_run", "ConfirmAiSymbolicRunParams"),
            Self::ConfigureEndpoint => (
                "configure_ai_symbolic_endpoint",
                "ConfigureAiSymbolicEndpointParams",
            ),
            Self::SetEndpointEnabled => (
                "set_ai_symbolic_endpoint_enabled",
                "SetAiSymbolicEndpointEnabledParams",
            ),
            Self::SetGrant => ("set_ai_symbolic_grant", "SetAiSymbolicGrantParams"),
        }
    }

    fn requires_admitted_company(&self) -> bool {
        // The native endpoint reducers deliberately admit a platform operator
        // or tenant administrator even without personal report access.
        !matches!(self, Self::ConfigureEndpoint | Self::SetEndpointEnabled)
    }
}

enum WriterAction {
    Claim,
    PinObservation,
    Register,
    Fail,
}

impl WriterAction {
    fn signature(&self) -> (&'static str, &'static str) {
        match self {
            Self::Claim => ("claim_ai_symbolic_run", "ClaimAiSymbolicRunParams"),
            Self::PinObservation => (
                "pin_ai_symbolic_observation",
                "PinAiSymbolicObservationParams",
            ),
            Self::Register => (
                "register_ai_symbolic_report",
                "RegisterAiSymbolicReportParams",
            ),
            Self::Fail => ("fail_ai_symbolic_run", "FailAiSymbolicRunParams"),
        }
    }
}

fn unavailable() -> ApiError {
    ApiError::Unavailable("Private report unavailable".into())
}

fn fixed_contract(
    (name, target): (&'static str, &'static str),
) -> Result<&'static ReducerContract, ApiError> {
    let contract = stdb_client::reducer_contract(name).ok_or_else(unavailable)?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger, None),
        ("params", ScalarKind::Composite, Some(target)),
    ];
    if contract.name != name
        || contract.contract_operation_id != format!("erp.{name}")
        || contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position.is_some()
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(param, (name, kind, target))| {
                param.name == name && param.kind == kind && param.ref_target == target
            })
    {
        return Err(unavailable());
    }
    Ok(contract)
}

fn scoped_call(
    contract: &'static ReducerContract,
    organization_id: u64,
    company_id: u64,
    params: Value,
) -> Result<ReducerCall, ApiError> {
    let args = [json!(organization_id), params];
    if organization_id == 0
        || company_id == 0
        || args[1].get("company_id").and_then(Value::as_u64) != Some(company_id)
        || validate_reducer_scope(contract, &args, organization_id).map_err(|_| unavailable())?
            != [company_id]
    {
        return Err(unavailable());
    }
    ReducerCall::from_name(contract.name, json!(args)).map_err(|_| unavailable())
}

pub(crate) fn transport() -> Result<reqwest::Client, ApiError> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| unavailable())?;
    Ok(CLIENT.get_or_init(|| client).clone())
}

pub(crate) async fn dispatch_actor(
    state: &AppState,
    context: &TrustedOperationContext,
    action: ActorAction,
    company_id: u64,
    params: Value,
) -> Result<(), ApiError> {
    let contract = fixed_contract(action.signature())?;
    let call = scoped_call(contract, context.organization_id(), company_id, params)?;
    if action.requires_admitted_company() {
        context.require_company_scope(&[company_id])?;
    }
    context.require_current_placement(&state.organization_placements)?;
    context
        .client()
        .clone()
        .with_http_client(transport()?)
        .call_reducer(call)
        .await
        .map_err(|error| {
            if matches!(
                action,
                ActorAction::ConfigureEndpoint
                    | ActorAction::SetEndpointEnabled
                    | ActorAction::SetGrant
            ) && matches!(
                error.downcast_ref::<StdbClientError>(),
                Some(StdbClientError::Http(status, _))
                    if ["400", "401", "403"].iter().any(|code| status.starts_with(*code))
            ) {
                return ApiError::Forbidden("Symbolic consent action denied".into());
            }
            unavailable()
        })
}

pub(crate) fn check_distinct_principals(
    state: &AppState,
    gateway_secret: &str,
    writer_token: &str,
    actor_token: &str,
) -> Result<(), ApiError> {
    let tokens = [
        gateway_secret,
        writer_token,
        state.stdb.token(),
        actor_token,
    ];
    if !tokens.iter().enumerate().all(|(index, token)| {
        !token.is_empty() && token.trim() == *token && !tokens[..index].contains(token)
    }) {
        return Err(unavailable());
    }
    Ok(())
}

/// Only the internal Reports callback can construct a writer. Its credential
/// cannot be used for reads, proposal decisions or user confirmation.
/// Native reducers verify active service identity, owner separation and
/// that the run belongs to the exact organization/company pair.
pub(crate) struct ReportWriter<'a> {
    state: &'a AppState,
    client: StdbClient,
    #[cfg(test)]
    isolated_test: bool,
}
impl<'a> ReportWriter<'a> {
    pub(crate) fn new(
        state: &'a AppState,
        session: &ApiSession,
        gateway_secret: &str,
        writer_token: &str,
    ) -> Result<Self, ApiError> {
        check_distinct_principals(state, gateway_secret, writer_token, &session.stdb_token)?;
        let client = state
            .client_with_token(writer_token)
            .with_http_client(transport()?);
        Ok(Self {
            state,
            client,
            #[cfg(test)]
            isolated_test: false,
        })
    }

    #[cfg(test)]
    pub(crate) fn for_test(state: &'a AppState) -> Self {
        Self {
            state,
            client: state.client_with_token("report-writer"),
            isolated_test: true,
        }
    }

    async fn write(
        &self,
        run: &RunBinding,
        action: WriterAction,
        params: Value,
    ) -> Result<(), ApiError> {
        let placement = self
            .state
            .organization_placements
            .resolve(run.organization_id)
            .map_err(|_| unavailable())?;
        if !placement.lifecycle().permits_business_execution()
            || placement.generation().get() != run.placement_generation
            || run.expires_at_unix <= Utc::now().timestamp()
        {
            return Err(ApiError::Conflict(
                "Please refresh the private report offer".into(),
            ));
        }
        let call = scoped_call(
            fixed_contract(action.signature())?,
            run.organization_id,
            run.company_id,
            params,
        )?;
        self.client
            .call_reducer(call)
            .await
            .map_err(|_| unavailable())
    }

    pub(crate) async fn claim(&self, run: &RunBinding, nonce: &str) -> Result<(), ApiError> {
        self.write(
            run,
            WriterAction::Claim,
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
    pub(crate) async fn interrupted(&self, run: &RunBinding) {
        let _ = self
            .write(
                run,
                WriterAction::Fail,
                json!({
                    "company_id": run.company_id,
                    "run_id": run.run_id,
                    "placement_generation": run.placement_generation,
                    "uncertain": true
                }),
            )
            .await;
    }

    pub(crate) async fn pin_observation(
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
            WriterAction::PinObservation,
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

    pub(crate) async fn register(
        &self,
        run: &RunBinding,
        receipt: &Receipt,
    ) -> Result<(), ApiError> {
        self.write(
            run,
            WriterAction::Register,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_commands_require_denied_contracts_with_exact_company() {
        let actor = [
            ActorAction::Decide,
            ActorAction::Reserve,
            ActorAction::Confirm,
            ActorAction::ConfigureEndpoint,
            ActorAction::SetEndpointEnabled,
            ActorAction::SetGrant,
        ];
        let writer = [
            WriterAction::Claim,
            WriterAction::PinObservation,
            WriterAction::Register,
            WriterAction::Fail,
        ];
        for signature in actor
            .iter()
            .map(ActorAction::signature)
            .chain(writer.iter().map(WriterAction::signature))
        {
            let contract = fixed_contract(signature).unwrap();
            let call = scoped_call(contract, 7, 11, json!({"company_id": 11})).unwrap();
            assert_eq!(call.contract().exposure, Exposure::Denied);
            assert_eq!(call.args(), &[json!(7), json!({"company_id": 11})]);
            assert!(scoped_call(contract, 7, 11, json!({"company_id": 12})).is_err());
            assert!(scoped_call(contract, 7, 11, json!({})).is_err());
            assert!(scoped_call(contract, 0, 11, json!({"company_id": 11})).is_err());
        }
    }
}
