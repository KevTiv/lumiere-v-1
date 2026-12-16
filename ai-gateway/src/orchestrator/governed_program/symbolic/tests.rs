use std::sync::Mutex;

use lumiere_policy_core::{symbolic::ManifestV2, tenant_privacy::PrivacyPolicyDocument};
use sha2::{Digest, Sha256};

use super::*;
use crate::{
    harness::audit::{CorrelationMetadata, DecisionHashes},
    orchestrator::{
        governed_program::{
            graph_hash, run_generation_only_program, NoopIntelligenceEventRecorder,
        },
        governed_programs::governed_program_for_skill,
        governed_services::InMemoryExecutionRecovery,
        intelligence::{GenerationProvider, GenerationRequest, GenerationResponse},
        work_program::{
            WorkProgramManifest, WorkProgramReleaseBinding, PRODUCTION_WORK_PROGRAMS_ADMITTED,
        },
    },
};

const GOLDEN: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../crates/policy-core/src/symbolic/expense-v2.json"
));

fn release<'a>(digest: &'a str) -> WorkProgramReleaseBinding<'a> {
    WorkProgramReleaseBinding {
        manifest_sha256: digest,
        application_contract: "v0.3.197",
        input_schema_ref: "symbolic_expense_input_v1",
        output_schema_ref: "private_expense_review_v1",
    }
}

fn program() -> CompiledSymbolicProgram {
    let digest = ManifestV2::parse(GOLDEN).unwrap().content_hash().unwrap();
    CompiledSymbolicProgram::resolve(GOLDEN, &release(&digest)).unwrap()
}

fn pin(program: &CompiledSymbolicProgram) -> RunBinding {
    RunBinding {
        organization_id: 7,
        company_id: 42,
        actor_identity: "a".repeat(64),
        run_id: 4711,
        manifest_sha256: program.manifest_sha256().into(),
        request_sha256: "c".repeat(64),
        observation: Uuid::new_v4(),
        placement_generation: 9,
        authorization_revision: 23,
        privacy_revision: 6,
        expires_at_unix: Utc::now().timestamp() + 600,
    }
}

struct State {
    grant: RunBinding,
    confirmed: Option<RunBinding>,
    observed: usize,
    denied: bool,
    tamper_ack: bool,
    tamper_receipt: bool,
    revoke_on_verify: bool,
    service: bool,
}

struct Owner(Mutex<State>);

impl Owner {
    fn new(pin: &RunBinding) -> Self {
        Self(Mutex::new(State {
            grant: pin.clone(),
            confirmed: None,
            observed: 0,
            denied: false,
            tamper_ack: false,
            tamper_receipt: false,
            revoke_on_verify: false,
            service: false,
        }))
    }
}

#[async_trait]
impl CapabilityAdmission for Owner {
    async fn admit(&self, proposal: &CapabilityProposal, completed: u32) -> Result<PolicyDecision> {
        let state = self.0.lock().unwrap();
        assert_eq!(completed, 0);
        assert_eq!(proposal.capability, SYMBOLIC_EXPENSE_READ);
        assert_eq!(proposal.arguments.as_object().unwrap().len(), 1);
        assert!(is_sha256_hex(
            proposal.arguments["binding"].as_str().unwrap()
        ));
        assert!(proposal.rationale.is_none() && !proposal.poll);
        Ok(PolicyDecision {
            outcome: if state.denied {
                DecisionOutcome::Deny
            } else {
                DecisionOutcome::Allow
            },
            skill: SkillVersionRef::new(SYMBOLIC_EXPENSE_SKILL, 1),
            risk: None,
            reasons: vec![],
            correlation: CorrelationMetadata {
                correlation_id: "correlation".into(),
                organization_id: state.grant.organization_id,
                company_id: state.grant.company_id,
                actor_id: Some(state.grant.actor_identity.clone()),
                causation_id: None,
            },
            hashes: DecisionHashes {
                request_hash: "request".into(),
                input_hash: "input".into(),
                manifest_hash: None,
            },
            enforced_limits: None,
        })
    }

    async fn protect_output(
        &self,
        _: &CapabilityProposal,
        _: u32,
        mut output: ToolOutput,
    ) -> Result<ToolOutput> {
        validate_ack(&output)?;
        if self.0.lock().unwrap().tamper_ack {
            output.summary = "private canary".into();
        }
        Ok(output)
    }
}

#[async_trait]
impl ProtectedReports for Owner {
    async fn current_grant(&self, _: u64) -> Result<(RunBinding, EffectivePrivacy)> {
        let state = self.0.lock().unwrap();
        let mut policy = PrivacyPolicyDocument {
            revision: state.grant.privacy_revision,
            ..Default::default()
        };
        policy
            .policy
            .operation_grants
            .insert(ProtectedOperation::ExpensePostingReviewV1, true);
        let privacy = if state.service {
            policy.for_service()
        } else {
            policy.for_actor(&[], &state.grant.actor_identity)
        };
        Ok((state.grant.clone(), privacy))
    }

    async fn confirm_once(&self, pin: &RunBinding, nonce: Uuid) -> Result<()> {
        let mut state = self.0.lock().unwrap();
        ensure!(!nonce.is_nil() && state.grant == *pin && state.confirmed.is_none());
        state.confirmed = Some(pin.clone());
        Ok(())
    }

    async fn confirmed_run(&self, _: u64) -> Result<RunBinding> {
        self.0
            .lock()
            .unwrap()
            .confirmed
            .clone()
            .ok_or_else(|| anyhow!("unconfirmed"))
    }

    async fn observe_once(&self, pin: &RunBinding, design: &DesignV1) -> Result<()> {
        let mut state = self.0.lock().unwrap();
        assert_eq!(design.operation_id, "expense_posting_review_v1");
        assert!(state.confirmed.as_ref() == Some(pin));
        state.observed += 1;
        Ok(())
    }

    async fn verified_report(&self, pin: &RunBinding) -> Result<PrivateReportRef> {
        let mut state = self.0.lock().unwrap();
        ensure!(state.observed == 1, "private canary");
        let mut binding = pin.clone();
        if state.tamper_receipt {
            binding.observation = Uuid::new_v4();
        }
        if state.revoke_on_verify {
            state.grant.authorization_revision += 1;
        }
        Ok(PrivateReportRef {
            binding,
            report_id: NonZeroU64::new(u64::MAX - 21).unwrap(),
            artifact_sha256: "d".repeat(64),
        })
    }
}

/// Persist through JSON even in tests so replay verifies the actual continuation.
#[derive(Default)]
struct Store(Mutex<Vec<String>>);

#[async_trait]
impl ProgramCheckpointStore for Store {
    async fn load(
        &self,
        _: &GovernedProgramContext,
        _: &str,
    ) -> Result<Option<GovernedProgramCheckpoint>> {
        let stored = self.0.lock().unwrap();
        let Some(raw) = stored.last() else {
            return Ok(None);
        };
        let mut checkpoint: GovernedProgramCheckpoint = serde_json::from_str(raw)?;
        checkpoint.persisted_hash = Some(format!("{:x}", Sha256::digest(raw.as_bytes())));
        Ok(Some(checkpoint))
    }

    async fn save(
        &self,
        context: &GovernedProgramContext,
        checkpoint: &GovernedProgramCheckpoint,
        status: &str,
    ) -> Result<()> {
        assert_eq!(status, "running");
        assert!(context.evidence.is_empty() && context.generation_instructions.is_none());
        assert_eq!(context.bounded_state.as_object().unwrap().len(), 1);
        let previous = self.load(context, &checkpoint.graph_hash).await?;
        let mut checkpoint = checkpoint.clone();
        checkpoint.prepare_for_save(context, previous.as_ref())?;
        self.0
            .lock()
            .unwrap()
            .push(serde_json::to_string(&checkpoint)?);
        Ok(())
    }
}

async fn confirmed(program: &CompiledSymbolicProgram, owner: &Owner) -> ConfirmedRun {
    let pin = owner.0.lock().unwrap().grant.clone();
    let offer = ExpenseOffer::prepare(program, pin, owner).await.unwrap();
    let nonce = offer.nonce();
    offer.confirm(nonce, owner).await.unwrap()
}

#[test]
fn shared_v2_fixture_binds_the_exact_graph_and_never_resolves_as_a_v1_skill() {
    let program = program();
    assert_eq!(graph_hash(program.graph()), program.manifest().graph_hash);
    assert!(!PRODUCTION_WORK_PROGRAMS_ADMITTED);
    assert!(WorkProgramManifest::parse(GOLDEN).is_err());
    assert!(governed_program_for_skill(SYMBOLIC_EXPENSE_SKILL).is_none());
    assert!(CompiledSymbolicProgram::resolve(GOLDEN, &release(&"f".repeat(64))).is_err());
    let mut stale = program.manifest().clone();
    stale.graph_hash = "e".repeat(64);
    assert!(CompiledSymbolicProgram::resolve(
        stale.canonical().unwrap().as_bytes(),
        &release(&stale.content_hash().unwrap())
    )
    .is_err());
}

struct FailOnGeneration;

#[async_trait]
impl GenerationProvider for FailOnGeneration {
    async fn generate(&self, _: GenerationRequest) -> Result<GenerationResponse> {
        panic!("private graph invoked a provider")
    }
}

#[tokio::test]
async fn generic_executor_cannot_dispatch_the_private_graph_or_the_private_reference() {
    let program = program();
    let mut context = pin(&program).context(&program).unwrap();
    for program_ref in [SYMBOLIC_EXPENSE_PROGRAM, "skill:other@1"] {
        context.program_ref = program_ref.to_owned();
        let result = run_generation_only_program(
            program.graph(),
            &context,
            &FailOnGeneration,
            None,
            &NoopIntelligenceEventRecorder,
        )
        .await;
        assert!(result.unwrap_err().to_string().contains("provider-free"));
    }
}

#[tokio::test]
async fn confirmation_is_single_use_and_rechecks_nonce_expiry_scope_and_policy() {
    let program = program();
    let original = pin(&program);
    let owner = Owner::new(&original);
    assert!(ConfirmedRun::restore(&program, original.run_id, &owner)
        .await
        .is_err());
    let prepare = || ExpenseOffer::prepare(&program, original.clone(), &owner);
    assert!(prepare()
        .await
        .unwrap()
        .confirm(Uuid::new_v4(), &owner)
        .await
        .is_err());
    let mut expired = prepare().await.unwrap();
    expired.expires_at_unix = 0;
    let nonce = expired.nonce();
    assert!(expired.confirm(nonce, &owner).await.is_err());
    for mutate in [
        (|p: &mut RunBinding| p.actor_identity = "e".repeat(64)) as fn(&mut RunBinding),
        |p| p.company_id += 1,
        |p| p.organization_id += 1,
        |p| p.run_id += 1,
        |p| p.placement_generation += 1,
        |p| p.privacy_revision += 1,
        |p| p.authorization_revision += 1,
        |p| p.manifest_sha256 = "e".repeat(64),
        |p| p.request_sha256 = "e".repeat(64),
        |p| p.observation = Uuid::new_v4(),
    ] {
        let offer = prepare().await.unwrap();
        let nonce = offer.nonce();
        mutate(&mut owner.0.lock().unwrap().grant);
        assert!(offer.confirm(nonce, &owner).await.is_err());
        owner.0.lock().unwrap().grant = original.clone();
    }
    owner.0.lock().unwrap().service = true;
    assert!(prepare().await.is_err());
    owner.0.lock().unwrap().service = false;
    let pending = prepare().await.unwrap();
    let nonce = pending.nonce();
    confirmed(&program, &owner).await;
    assert!(pending.confirm(nonce, &owner).await.is_err());
    assert_eq!(owner.0.lock().unwrap().observed, 0);
}

#[tokio::test]
async fn replay_recovers_only_the_bound_report_and_rechecks_admission() {
    let program = program();
    let pin = pin(&program);
    let owner = Owner::new(&pin);
    let confirmed = confirmed(&program, &owner).await;
    let store = Store::default();
    let recovery = InMemoryExecutionRecovery::new();
    let first =
        GovernedProgramExecutor::run_symbolic(&program, confirmed, &owner, &store, &recovery)
            .await
            .unwrap();
    let run = || async {
        let restored = ConfirmedRun::restore(&program, pin.run_id, &owner).await?;
        GovernedProgramExecutor::run_symbolic(&program, restored, &owner, &store, &recovery).await
    };
    let second = run().await.unwrap();
    assert_eq!(first.report_id, second.report_id);
    assert!(first.binding == second.binding && second.binding == pin);
    let journal = store.0.lock().unwrap().clone();
    assert_eq!(journal.len(), 2);
    for raw in journal {
        for canary in [
            &pin.actor_identity,
            &pin.observation.to_string(),
            &pin.request_sha256,
            &first.artifact_sha256,
            &first.report_id.to_string(),
        ] {
            assert!(!raw.contains(canary));
        }
    }
    owner.0.lock().unwrap().denied = true;
    assert!(run().await.is_err());
    owner.0.lock().unwrap().denied = false;
    owner.0.lock().unwrap().tamper_receipt = true;
    assert!(run().await.is_err());
    owner.0.lock().unwrap().tamper_receipt = false;
    owner.0.lock().unwrap().revoke_on_verify = true;
    assert!(run().await.is_err());
    assert_eq!(owner.0.lock().unwrap().observed, 1);
}

#[tokio::test]
async fn missing_recovery_checkpoint_or_changed_binding_never_reads_current_rows_on_resume() {
    let program = program();
    let pin = pin(&program);
    let owner = Owner::new(&pin);
    let run = confirmed(&program, &owner).await;
    let store = Store::default();
    let recovery = InMemoryExecutionRecovery::new();
    GovernedProgramExecutor::run_symbolic(&program, run, &owner, &store, &recovery)
        .await
        .unwrap();
    let restore = || ConfirmedRun::restore(&program, pin.run_id, &owner);
    assert!(GovernedProgramExecutor::run_symbolic(
        &program,
        restore().await.unwrap(),
        &owner,
        &store,
        &InMemoryExecutionRecovery::new()
    )
    .await
    .is_err());
    assert!(GovernedProgramExecutor::run_symbolic(
        &program,
        restore().await.unwrap(),
        &owner,
        &Store::default(),
        &recovery
    )
    .await
    .is_err());
    let mut changed = restore().await.unwrap();
    changed.pin.request_sha256 = "e".repeat(64);
    owner.0.lock().unwrap().grant = changed.pin.clone();
    assert!(
        GovernedProgramExecutor::run_symbolic(&program, changed, &owner, &store, &recovery)
            .await
            .is_err()
    );
    assert_eq!(owner.0.lock().unwrap().observed, 1);
}

#[tokio::test]
async fn private_values_never_reach_recovery_and_uncertain_execution_is_not_repeated() {
    let program = program();
    let owner = Owner::new(&pin(&program));
    let first = confirmed(&program, &owner).await;
    let resumed = ConfirmedRun::restore(&program, first.pin.run_id, &owner)
        .await
        .unwrap();
    let store = Store::default();
    let recovery = InMemoryExecutionRecovery::new();
    owner.0.lock().unwrap().tamper_ack = true;
    for run in [first, resumed] {
        let result =
            GovernedProgramExecutor::run_symbolic(&program, run, &owner, &store, &recovery).await;
        assert!(!result.err().unwrap().to_string().contains("private canary"));
        owner.0.lock().unwrap().tamper_ack = false;
    }
    assert_eq!(owner.0.lock().unwrap().observed, 1);
    assert_eq!(store.0.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn lost_verify_checkpoint_recovers_by_receipt_and_tainted_continuation_is_rejected() {
    let program = program();
    let pin = pin(&program);
    let owner = Owner::new(&pin);
    let store = Store::default();
    let recovery = InMemoryExecutionRecovery::new();
    let run = |run| GovernedProgramExecutor::run_symbolic(&program, run, &owner, &store, &recovery);
    let restore = || ConfirmedRun::restore(&program, pin.run_id, &owner);
    run(confirmed(&program, &owner).await).await.unwrap();
    // Simulate a crash after durable recovery recorded the observation but
    // before the next checkpoint could commit.
    store.0.lock().unwrap().truncate(1);
    let receipt = run(restore().await.unwrap()).await.unwrap();
    assert!(receipt.binding == pin);
    {
        let mut journal = store.0.lock().unwrap();
        assert_eq!(journal.len(), 2);
        let mut saved: Value = serde_json::from_str(&journal[1]).unwrap();
        saved["trace"] =
            json!([{"node_id":"observe","kind":"capability","summary":"private canary"}]);
        journal[1] = saved.to_string();
    }
    let error = run(restore().await.unwrap()).await.err().unwrap();
    assert!(!error.to_string().contains("private canary"));
    assert_eq!(owner.0.lock().unwrap().observed, 1);
}
