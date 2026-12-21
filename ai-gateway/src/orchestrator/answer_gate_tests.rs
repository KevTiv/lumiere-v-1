use super::*;
use crate::orchestrator::intelligence::{DecisionResponse, MaterialClaim};
use crate::tools::types::SkillCitation;
use std::sync::Mutex;

#[test]
fn review_and_block_reasons_have_independent_recovery_rules() {
    for word in ["Evidence", "Citation", "SOURCE", "support", "grounding"] {
        assert!(answer_reason_needs_retrieval(word));
    }
    assert!(!answer_reason_needs_retrieval("malformed answer"));
    assert!(answer_reason_is_repairable("malformed answer"));
    for word in [
        "Forbidden",
        "DENIED",
        "revoked",
        "withdrawn",
        "out of scope",
        "unauthorized",
    ] {
        let reason = format!("source {word}");
        assert!(answer_reason_needs_retrieval(&reason));
        assert!(!answer_reason_is_repairable(&reason));
    }
}

const AS_OF: i64 = 1_700_000_000_000_000;

struct MemoryCatalog(Vec<SourcePassage>);

#[async_trait]
impl PassageCatalog for MemoryCatalog {
    async fn source_passages(
        &self,
        _organization_id: u64,
        _company_id: u64,
        kind: &str,
        source_key: &str,
    ) -> Result<Vec<SourcePassage>> {
        Ok(self
            .0
            .iter()
            .filter(|p| p.kind == kind && p.source_key == source_key)
            .cloned()
            .collect())
    }
}

fn passage(version: &str, key: &str, text: &str) -> SourcePassage {
    SourcePassage {
        id: 1,
        kind: "policy".into(),
        source_key: "vat-guide".into(),
        version: version.into(),
        passage_key: key.into(),
        content_hash: text_hash(text),
        text: text.into(),
        effective_from_micros: Some(AS_OF - 1_000),
        effective_to_micros: None,
        applicability: vec!["jurisdiction:US".into()],
        status: PassageStatus::Current,
    }
}

fn cite(version: &str, key: &str) -> PassageCitation {
    PassageCitation {
        kind: "policy".into(),
        id: "vat-guide".into(),
        source_version: version.into(),
        passage_key: key.into(),
    }
}

fn claim(text: &str, supports: Vec<PassageCitation>) -> MaterialClaim {
    MaterialClaim {
        text: text.into(),
        support_refs: Vec::new(),
        supports,
    }
}

fn draft(content: &str, claims: Vec<MaterialClaim>) -> FinalDraft {
    FinalDraft {
        content: content.into(),
        claims,
        ..Default::default()
    }
}

struct FixedChecker(ClaimSupport, Mutex<u32>);

#[async_trait]
impl ClaimCoverageChecker for FixedChecker {
    async fn check(&self, _claim: &str, _p: &[&SourcePassage]) -> Result<ClaimVerdict> {
        *self.1.lock().unwrap() += 1;
        Ok(ClaimVerdict {
            support: self.0,
            rationale: None,
        })
    }
}

struct FailingChecker;

#[async_trait]
impl ClaimCoverageChecker for FailingChecker {
    async fn check(&self, _claim: &str, _p: &[&SourcePassage]) -> Result<ClaimVerdict> {
        anyhow::bail!("provider down")
    }
}

async fn run_gate(
    catalog: &MemoryCatalog,
    checker: Option<&dyn ClaimCoverageChecker>,
    draft: &FinalDraft,
    required: &[&str],
    data_figures: &[f64],
) -> AnswerAdmissionReport {
    // The draft's own run-level citations count as server-known here;
    // use `run_gate_known` to exercise a fabricated one.
    let known: HashSet<EvidenceRef> = draft.citations.iter().cloned().collect();
    run_gate_known(catalog, checker, draft, required, data_figures, &known).await
}

async fn run_gate_known(
    catalog: &MemoryCatalog,
    checker: Option<&dyn ClaimCoverageChecker>,
    draft: &FinalDraft,
    required: &[&str],
    data_figures: &[f64],
    known: &HashSet<EvidenceRef>,
) -> AnswerAdmissionReport {
    let gate = EvidenceGatedAnswerAdmission {
        scope: GateScope {
            organization_id: 1,
            company_id: 1,
            as_of_micros: AS_OF,
            required_applicability: required.iter().map(|s| s.to_string()).collect(),
        },
        policy: GatePolicy::default(),
        catalog,
        claim_checker: checker,
        reviewed_claims: None,
    };
    gate.admit_with_report(
        draft,
        &AdmissionEvidence {
            known,
            data_figures,
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn server_known_non_passage_support_requires_semantic_review() {
    let support = EvidenceRef {
        kind: "named_resource".into(),
        id: "reports.daily_business_summary.v1".into(),
    };
    let draft = FinalDraft {
        content: "Revenue is 1250.".into(),
        citations: vec![support.clone()],
        claims: vec![MaterialClaim {
            text: "Revenue is 1250.".into(),
            support_refs: vec![support],
            supports: Vec::new(),
        }],
        calculations: Vec::new(),
    };

    let report = run_gate(&MemoryCatalog(Vec::new()), None, &draft, &[], &[1250.0]).await;

    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason }
            if reason.contains("not semantically verified")
    ));
    assert_eq!(report.methods, vec![VerificationMethod::Deterministic]);
}

fn blocked_or_review_reason(report: &AnswerAdmissionReport) -> String {
    match &report.outcome {
        AnswerAdmissionOutcome::Blocked { reason }
        | AnswerAdmissionOutcome::RequiresReview { reason } => reason.clone(),
        other => panic!("expected blocked/review, got {other:?}"),
    }
}

#[tokio::test]
async fn supported_claim_with_current_passage_is_admitted_and_marked_model_assisted() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "Standard rate applies to goods.")]);
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let d = draft(
        "The standard rate applies to goods.",
        vec![claim(
            "standard rate applies to goods",
            vec![cite("2", "s1")],
        )],
    );
    let report = run_gate(&catalog, Some(&checker), &d, &["jurisdiction:US"], &[]).await;
    assert_eq!(report.outcome, AnswerAdmissionOutcome::Admitted);
    assert_eq!(
        report.methods,
        vec![
            VerificationMethod::Deterministic,
            VerificationMethod::ModelAssisted
        ]
    );
}

// ── Reviewed-claim reuse ────────────────────────────────────────────────

use crate::orchestrator::reviewed_claims::testkit::{claim_row, store, Rows};
use crate::orchestrator::reviewed_claims::StdbReviewedClaimResolver;

const REUSED_CLAIM: &str = "standard rate applies to goods";
const REUSED_TEXT: &str = "Standard rate applies to goods.";

/// One answer judged with a real resolver over in-memory evidence rows,
/// returning the provenance the gate learned as well as its decision.
async fn run_reviewed(
    catalog: &MemoryCatalog,
    checker: Option<&dyn ClaimCoverageChecker>,
    rows: &Rows,
    draft: &FinalDraft,
    required: &[&str],
) -> (AnswerAdmissionReport, AnswerProvenance) {
    let resolver = StdbReviewedClaimResolver { rows };
    let gate = EvidenceGatedAnswerAdmission {
        scope: GateScope {
            organization_id: 7,
            company_id: 3,
            as_of_micros: AS_OF,
            required_applicability: required.iter().map(|s| s.to_string()).collect(),
        },
        policy: GatePolicy::default(),
        catalog,
        claim_checker: checker,
        reviewed_claims: Some(&resolver),
    };
    let known: HashSet<EvidenceRef> = draft.citations.iter().cloned().collect();
    gate.evaluate(
        draft,
        &AdmissionEvidence {
            known: &known,
            data_figures: &[],
        },
    )
    .await
    .unwrap()
}

fn reused_draft() -> FinalDraft {
    draft(
        REUSED_TEXT,
        vec![claim(REUSED_CLAIM, vec![cite("2", "s1")])],
    )
}

fn reused_catalog() -> MemoryCatalog {
    MemoryCatalog(vec![passage("2", "s1", REUSED_TEXT)])
}

fn reviewed_rows(assumptions: &[&str]) -> Rows {
    store(claim_row(REUSED_CLAIM, &[1], assumptions))
}

#[tokio::test]
async fn an_exact_human_review_replaces_only_the_semantic_check() {
    // The model would have rejected this claim; the person's review stands.
    let checker = FixedChecker(ClaimSupport::Unsupported, Mutex::new(0));
    let rows = reviewed_rows(&["applicability:jurisdiction:US"]);
    let (report, provenance) = run_reviewed(
        &reused_catalog(),
        Some(&checker),
        &rows,
        &reused_draft(),
        &["jurisdiction:US"],
    )
    .await;
    assert_eq!(report.outcome, AnswerAdmissionOutcome::Admitted);
    assert_eq!(
        report.methods,
        vec![
            VerificationMethod::Deterministic,
            VerificationMethod::HumanReviewed
        ]
    );
    assert_eq!(*checker.1.lock().unwrap(), 0, "no model call is needed");
    match &provenance.claims[0].verification {
        ClaimVerification::HumanReviewed {
            claim_id,
            outcome,
            reviewer_hex,
            ..
        } => {
            assert_eq!(*claim_id, 40);
            assert_eq!(*outcome, ReviewedOutcome::Supported);
            assert_eq!(reviewer_hex.len(), 64);
        }
        other => panic!("expected a reused human review, got {other:?}"),
    }
    assert_eq!(
        provenance.claims[0].assumptions,
        vec!["applicability:jurisdiction:US".to_string()]
    );
}

#[tokio::test]
async fn deterministic_checks_still_run_when_a_review_is_reused() {
    let rows = reviewed_rows(&["applicability:jurisdiction:US"]);
    let required = ["jurisdiction:US"];

    // Arithmetic is recomputed, so a wrong figure blocks despite the review.
    let mut wrong = reused_draft();
    wrong.calculations = vec![ClaimedCalculation {
        label: "total".into(),
        op: CalculationOp::Sum,
        operands: vec![2.0, 3.0],
        claimed_result: 9.0,
    }];
    let (report, _) = run_reviewed(&reused_catalog(), None, &rows, &wrong, &required).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Blocked { .. }
    ));

    // A tampered passage fails its hash check, and a withdrawn one is refused.
    let mut tampered = reused_catalog();
    tampered.0[0].text = "Something else entirely.".into();
    let (report, _) = run_reviewed(&tampered, None, &rows, &reused_draft(), &required).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Blocked { .. }
    ));
    let mut withdrawn = reused_catalog();
    withdrawn.0[0].status = PassageStatus::Withdrawn;
    let (report, _) = run_reviewed(&withdrawn, None, &rows, &reused_draft(), &required).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Blocked { .. }
    ));

    // Figures the answer cannot trace still qualify it.
    let ungrounded = draft(
        "Standard rate applies to goods; the fee is 417.50.",
        vec![claim(REUSED_CLAIM, vec![cite("2", "s1")])],
    );
    let (report, _) = run_reviewed(&reused_catalog(), None, &rows, &ungrounded, &required).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Qualified { .. }
    ));
}

#[tokio::test]
async fn a_qualified_review_is_never_admitted_in_full() {
    let mut claim = claim_row(REUSED_CLAIM, &[1], &["applicability:jurisdiction:US"]);
    claim["verificationOutcome"] = serde_json::json!("qualified");
    claim["verificationNote"] = serde_json::json!("EU customers only");
    let (report, provenance) = run_reviewed(
        &reused_catalog(),
        None,
        &store(claim),
        &reused_draft(),
        &["jurisdiction:US"],
    )
    .await;
    match report.outcome {
        AnswerAdmissionOutcome::Qualified { limitations } => {
            assert!(limitations.iter().any(|l| l.contains("EU customers only")));
        }
        other => panic!("a qualified review must stay qualified, got {other:?}"),
    }
    assert!(report.methods.contains(&VerificationMethod::HumanReviewed));
    assert!(matches!(
        provenance.claims[0].verification,
        ClaimVerification::HumanReviewed {
            outcome: ReviewedOutcome::Qualified,
            ..
        }
    ));
}

#[tokio::test]
async fn an_unsupported_review_blocks_and_is_not_overridden_by_a_model() {
    let mut claim = claim_row(REUSED_CLAIM, &[1], &["applicability:jurisdiction:US"]);
    claim["verificationOutcome"] = serde_json::json!("unsupported");
    claim["status"] = serde_json::json!("needs_review");
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let (report, provenance) = run_reviewed(
        &reused_catalog(),
        Some(&checker),
        &store(claim),
        &reused_draft(),
        &["jurisdiction:US"],
    )
    .await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Blocked { .. }
    ));
    assert_eq!(
        *checker.1.lock().unwrap(),
        0,
        "the model is not asked to overrule a person"
    );
    assert!(!report.methods.contains(&VerificationMethod::HumanReviewed));
    assert!(matches!(
        provenance.claims[0].verification,
        ClaimVerification::ReviewRejected { claim_id: 40 }
    ));
}

/// Everything that is not an exact match falls back to the model-assisted
/// check and never records `HumanReviewed`.
async fn assert_falls_back_to_model(
    catalog: MemoryCatalog,
    rows: Rows,
    draft: FinalDraft,
    required: &[&str],
    label: &str,
) {
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let (report, provenance) =
        run_reviewed(&catalog, Some(&checker), &rows, &draft, required).await;
    assert_eq!(
        *checker.1.lock().unwrap(),
        1,
        "{label}: the model check must run"
    );
    assert!(
        !report.methods.contains(&VerificationMethod::HumanReviewed),
        "{label}: no human review may be recorded"
    );
    assert!(matches!(
        provenance.claims[0].verification,
        ClaimVerification::Model { .. }
    ));
}

#[tokio::test]
async fn changed_wording_support_source_or_applicability_need_a_new_review() {
    let rows = || reviewed_rows(&["applicability:jurisdiction:US"]);
    let required = ["jurisdiction:US"];

    // Changed wording.
    assert_falls_back_to_model(
        reused_catalog(),
        rows(),
        draft(
            REUSED_TEXT,
            vec![claim(
                "the reduced rate applies to goods",
                vec![cite("2", "s1")],
            )],
        ),
        &required,
        "changed statement",
    )
    .await;

    // Changed support set: the answer also cites a second passage.
    let mut two = reused_catalog();
    let mut second = passage("2", "s2", "Reduced rate applies to food.");
    second.id = 2;
    two.0.push(second);
    assert_falls_back_to_model(
        two,
        rows(),
        draft(
            REUSED_TEXT,
            vec![claim(REUSED_CLAIM, vec![cite("2", "s1"), cite("2", "s2")])],
        ),
        &required,
        "changed support set",
    )
    .await;

    // Changed source version: the passage now lives under a new id.
    let mut moved = reused_catalog();
    moved.0[0].id = 9;
    assert_falls_back_to_model(
        moved,
        rows(),
        reused_draft(),
        &required,
        "changed source version",
    )
    .await;

    // Changed applicability: the answer now requires another jurisdiction.
    let mut fr = reused_catalog();
    fr.0[0].applicability = vec!["jurisdiction:FR".into()];
    assert_falls_back_to_model(
        fr,
        rows(),
        reused_draft(),
        &["jurisdiction:FR"],
        "changed applicability",
    )
    .await;

    // A claim that also rests on run evidence is not the reviewed tuple.
    let support = EvidenceRef {
        kind: "named_resource".into(),
        id: "reports.daily.v1".into(),
    };
    let mut mixed = reused_draft();
    mixed.citations = vec![support.clone()];
    mixed.claims[0].support_refs = vec![support];
    assert_falls_back_to_model(reused_catalog(), rows(), mixed, &required, "mixed support").await;
}

#[tokio::test]
async fn changed_calculation_identity_needs_a_new_review() {
    let calculation = |result: f64| ClaimedCalculation {
        label: "vat".into(),
        op: CalculationOp::Product,
        operands: vec![100.0, 0.2],
        claimed_result: result,
    };
    let statement = "The VAT due is 20.00.";
    let with_calc = |claim_text: &str, calc: ClaimedCalculation| FinalDraft {
        content: format!("{claim_text} (100 x 0.2)"),
        claims: vec![claim(claim_text, vec![cite("2", "s1")])],
        calculations: vec![calc],
        ..Default::default()
    };
    let catalog = || {
        MemoryCatalog(vec![passage(
            "2",
            "s1",
            "VAT is 20 percent of the net price of 100.",
        )])
    };
    let token = calculation_token(&calculation(20.0));
    let reviewed = store(claim_row(
        statement,
        &[1],
        &["applicability:jurisdiction:US", token.as_str()],
    ));
    let checker = FixedChecker(ClaimSupport::Unsupported, Mutex::new(0));
    let (report, _) = run_reviewed(
        &catalog(),
        Some(&checker),
        &reviewed,
        &with_calc(statement, calculation(20.0)),
        &["jurisdiction:US"],
    )
    .await;
    assert!(
        report.methods.contains(&VerificationMethod::HumanReviewed),
        "the same statement, evidence and arithmetic reuses the review: {report:?}"
    );

    // Different arithmetic behind the same words is a different identity.
    let changed = ClaimedCalculation {
        operands: vec![100.0, 0.25],
        claimed_result: 25.0,
        ..calculation(20.0)
    };
    assert_ne!(calculation_token(&changed), token);
    assert_falls_back_to_model(
        catalog(),
        store(claim_row(
            statement,
            &[1],
            &["applicability:jurisdiction:US", token.as_str()],
        )),
        with_calc(statement, changed),
        &["jurisdiction:US"],
        "changed calculation",
    )
    .await;
}

#[tokio::test]
async fn revoked_evidence_or_an_unavailable_lookup_never_reuses_a_review() {
    let required = ["jurisdiction:US"];
    // Retracted or otherwise invalid required dependency.
    let mut invalid = reviewed_rows(&["applicability:jurisdiction:US"]);
    invalid.dependencies[0]["state"] = serde_json::json!("invalid");
    assert_falls_back_to_model(
        reused_catalog(),
        invalid,
        reused_draft(),
        &required,
        "revoked evidence",
    )
    .await;
    // A claim flagged for review after a source correction.
    let mut flagged = claim_row(REUSED_CLAIM, &[1], &["applicability:jurisdiction:US"]);
    flagged["status"] = serde_json::json!("needs_review");
    assert_falls_back_to_model(
        reused_catalog(),
        store(flagged),
        reused_draft(),
        &required,
        "stale claim",
    )
    .await;
    // A lookup that fails is only a missing optimisation.
    let mut unavailable = reviewed_rows(&["applicability:jurisdiction:US"]);
    unavailable.fail_lookup = true;
    assert_falls_back_to_model(
        reused_catalog(),
        unavailable,
        reused_draft(),
        &required,
        "lookup outage",
    )
    .await;
}

#[tokio::test]
async fn another_company_or_organization_review_is_never_reused() {
    for (field, value) in [("companyId", 4), ("organizationId", 8)] {
        let mut claim = claim_row(REUSED_CLAIM, &[1], &["applicability:jurisdiction:US"]);
        claim[field] = serde_json::json!(value);
        assert_falls_back_to_model(
            reused_catalog(),
            store(claim),
            reused_draft(),
            &["jurisdiction:US"],
            field,
        )
        .await;
    }
}

#[tokio::test]
async fn a_model_named_claim_id_is_ignored() {
    // The draft's claim JSON carries an id the model invented. Nothing in
    // the draft type can carry it, and with no server-side match the claim
    // takes the ordinary model check.
    let forged: MaterialClaim = serde_json::from_value(serde_json::json!({
        "text": "the reduced rate applies to goods",
        "supports": [cite("2", "s1")],
        "claim_id": 40,
        "reviewedClaimId": 40,
    }))
    .unwrap();
    assert_falls_back_to_model(
        reused_catalog(),
        reviewed_rows(&["applicability:jurisdiction:US"]),
        draft(REUSED_TEXT, vec![forged]),
        &["jurisdiction:US"],
        "model-named claim id",
    )
    .await;
}

#[tokio::test]
async fn without_a_resolver_every_claim_takes_the_model_check() {
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let report = run_gate(
        &reused_catalog(),
        Some(&checker),
        &reused_draft(),
        &["jurisdiction:US"],
        &[],
    )
    .await;
    assert_eq!(*checker.1.lock().unwrap(), 1);
    assert!(!report.methods.contains(&VerificationMethod::HumanReviewed));
}

#[tokio::test]
async fn fabricated_passage_or_version_blocks() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "text")]);
    for support in [cite("9", "s1"), cite("2", "nope")] {
        let d = draft("x", vec![claim("c", vec![support])]);
        let report = run_gate(&catalog, None, &d, &[], &[]).await;
        assert!(matches!(
            report.outcome,
            AnswerAdmissionOutcome::Blocked { .. }
        ));
    }
}

#[tokio::test]
async fn unknown_source_and_fabricated_run_citation_block() {
    let catalog = MemoryCatalog(vec![]);
    let d = FinalDraft {
        content: "x".into(),
        citations: vec![EvidenceRef {
            kind: "erp_record".into(),
            id: "PO-1".into(),
        }],
        claims: vec![claim("c", vec![cite("1", "s1")])],
        ..Default::default()
    };
    let report = run_gate_known(&catalog, None, &d, &[], &[], &HashSet::new()).await;
    let reason = blocked_or_review_reason(&report);
    assert!(reason.contains("erp_record:PO-1"));
    assert!(reason.contains("does not resolve"));
}

#[tokio::test]
async fn tampered_passage_text_blocks() {
    let mut bad = passage("2", "s1", "original");
    bad.text = "tampered".into();
    let catalog = MemoryCatalog(vec![bad]);
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);
    let report = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(blocked_or_review_reason(&report).contains("content hash"));
}

#[tokio::test]
async fn withdrawn_and_not_yet_effective_passages_block() {
    let mut withdrawn = passage("2", "s1", "t");
    withdrawn.status = PassageStatus::Withdrawn;
    let mut future = passage("3", "s2", "t");
    future.effective_from_micros = Some(AS_OF + 1_000);
    let catalog = MemoryCatalog(vec![withdrawn, future]);
    for support in [cite("2", "s1"), cite("3", "s2")] {
        let d = draft("x", vec![claim("c", vec![support])]);
        let report = run_gate(&catalog, None, &d, &[], &[]).await;
        assert!(matches!(
            report.outcome,
            AnswerAdmissionOutcome::Blocked { .. }
        ));
    }
}

#[tokio::test]
async fn expired_passage_blocks() {
    let mut old = passage("1", "s1", "t");
    old.effective_to_micros = Some(AS_OF - 1);
    old.status = PassageStatus::Superseded;
    let catalog = MemoryCatalog(vec![old]);
    let d = draft("x", vec![claim("c", vec![cite("1", "s1")])]);
    let report = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(blocked_or_review_reason(&report).contains("not effective"));
}

#[tokio::test]
async fn conflicting_versions_effective_together_require_review() {
    let catalog = MemoryCatalog(vec![
        passage("1", "s1", "rate is 5"),
        passage("2", "s1", "rate is 7"),
    ]);
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);
    let report = run_gate(&catalog, Some(&checker), &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason } if reason.contains("conflicts")
    ));
}

#[tokio::test]
async fn applicability_mismatch_requires_review_and_undeclared_qualifies() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "t")]);
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);

    let report = run_gate(&catalog, Some(&checker), &d, &["jurisdiction:EU"], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));

    let report = run_gate(&catalog, Some(&checker), &d, &["entity:llc"], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Qualified { .. }
    ));
}

#[tokio::test]
async fn arithmetic_is_checked_but_does_not_replace_claim_coverage() {
    let catalog = MemoryCatalog(vec![]);
    let mut d = FinalDraft {
        content: "Total is 60.".into(),
        citations: vec![EvidenceRef {
            kind: "run".into(),
            id: "1".into(),
        }],
        calculations: vec![ClaimedCalculation {
            label: "total".into(),
            op: CalculationOp::Sum,
            operands: vec![10.0, 20.0, 30.0],
            claimed_result: 66.0,
        }],
        ..Default::default()
    };
    let bad = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(blocked_or_review_reason(&bad).contains("recomputes to 60"));
    d.calculations[0].claimed_result = 60.0;
    let good = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(matches!(
        good.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason }
            if reason.contains("does not identify its material claims")
    ));
}

#[test]
fn ratio_by_zero_blocks() {
    let mut findings = Findings::default();
    check_calculation(
        &ClaimedCalculation {
            label: "margin".into(),
            op: CalculationOp::Ratio,
            operands: vec![1.0, 0.0],
            claimed_result: 0.0,
        },
        &mut findings,
    );
    assert!(matches!(
        findings.into_outcome(),
        AnswerAdmissionOutcome::Blocked { .. }
    ));
}

#[tokio::test]
async fn unsupported_or_unchecked_claims_force_review() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "t")]);
    let mut d = draft("x", vec![claim("no source", vec![])]);
    d.citations = vec![EvidenceRef {
        kind: "capability_output".into(),
        id: "analytics".into(),
    }];
    let report = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));

    // With no citation of any kind the answer needs review instead.
    let d = draft("x", vec![claim("no source", vec![])]);
    let report = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));

    // A supported claim with no checker must not be admitted.
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);
    let report = run_gate(&catalog, None, &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));
    assert_eq!(report.methods, vec![VerificationMethod::Deterministic]);
}

#[tokio::test]
async fn model_can_only_lower_never_offset_a_deterministic_failure() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "t")]);
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let d = draft(
        "x",
        vec![
            claim("good", vec![cite("2", "s1")]),
            claim("fabricated", vec![cite("9", "s1")]),
        ],
    );
    let report = run_gate(&catalog, Some(&checker), &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Blocked { .. }
    ));
}

#[tokio::test]
async fn model_verdicts_lower_the_outcome() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "t")]);
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);

    let partial = FixedChecker(ClaimSupport::Partial, Mutex::new(0));
    let report = run_gate(&catalog, Some(&partial), &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::Qualified { .. }
    ));

    let unsupported = FixedChecker(ClaimSupport::Unsupported, Mutex::new(0));
    let report = run_gate(&catalog, Some(&unsupported), &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));
}

#[tokio::test]
async fn checker_failure_and_exhausted_budget_never_admit() {
    let catalog = MemoryCatalog(vec![passage("2", "s1", "t")]);
    let d = draft("x", vec![claim("c", vec![cite("2", "s1")])]);
    let report = run_gate(&catalog, Some(&FailingChecker), &d, &[], &[]).await;
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { .. }
    ));

    let claims = (0..3)
        .map(|i| claim(&format!("c{i}"), vec![cite("2", "s1")]))
        .collect();
    let d = draft("x", claims);
    let checker = FixedChecker(ClaimSupport::Supported, Mutex::new(0));
    let gate = EvidenceGatedAnswerAdmission {
        scope: GateScope {
            organization_id: 1,
            company_id: 1,
            as_of_micros: AS_OF,
            required_applicability: vec![],
        },
        policy: GatePolicy {
            max_claims_model_checked: 1,
            max_sources_resolved: 16,
        },
        catalog: &catalog,
        claim_checker: Some(&checker),
        reviewed_claims: None,
    };
    let known = HashSet::new();
    let report = gate
        .admit_with_report(
            &d,
            &AdmissionEvidence {
                known: &known,
                data_figures: &[],
            },
        )
        .await
        .unwrap();
    assert_eq!(*checker.1.lock().unwrap(), 1);
    assert!(matches!(
        report.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason } if reason.contains("not semantically checked")
    ));
}

#[tokio::test]
async fn claimless_drafts_never_admit_even_when_figures_are_grounded() {
    let catalog = MemoryCatalog(vec![]);
    let known: HashSet<EvidenceRef> = [EvidenceRef {
        kind: "capability_output".into(),
        id: "analytics".into(),
    }]
    .into();
    let make = |content: &str| FinalDraft {
        content: content.into(),
        citations: known.iter().cloned().collect(),
        ..Default::default()
    };
    let gate = EvidenceGatedAnswerAdmission {
        scope: GateScope {
            organization_id: 1,
            company_id: 1,
            as_of_micros: AS_OF,
            required_applicability: vec![],
        },
        policy: GatePolicy::default(),
        catalog: &catalog,
        claim_checker: None,
        reviewed_claims: None,
    };
    let data = [1234.5678, 0.125];
    let evidence = AdmissionEvidence {
        known: &known,
        data_figures: &data,
    };
    let grounded = gate
        .admit_with_report(
            &make("Revenue was $1,234.57, up 12.5%. We had 3 orders in 2024."),
            &evidence,
        )
        .await
        .unwrap();
    assert!(matches!(
        grounded.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason }
            if reason.contains("does not identify its material claims")
    ));

    let ungrounded = gate
        .admit_with_report(&make("Revenue was $9,999.99."), &evidence)
        .await
        .unwrap();
    assert!(matches!(
        ungrounded.outcome,
        AnswerAdmissionOutcome::RequiresReview { ref reason }
            if reason.contains("does not identify its material claims")
    ));
}

#[test]
fn figure_extraction_handles_scale_percent_and_identifiers() {
    let figures = extract_figures("PO42 shipped 3 units; total $1.5m, margin 12.50%, 15,000 units");
    let raws: Vec<_> = figures.iter().map(|f| f.raw.as_str()).collect();
    assert_eq!(raws, vec!["3", "1.5m", "12.50%", "15,000"]);
    assert_eq!(figures[1].value, 1_500_000.0);
    assert!(!figures[0].is_material());
    assert!(figures[1].is_material());
    assert!(figures[3].is_material());
    assert!(figures[1].grounded_in(&[1_520_000.0]));
    assert!(!figures[1].grounded_in(&[1_600_000.0]));
}

#[test]
fn passage_rows_parse_and_unknown_status_fails_closed() {
    let text = "Standard rate applies.";
    let row = json!({
        "sourceKind": "policy", "sourceKey": "vat-guide", "sourceVersion": "2",
        "passageKey": "s1", "contentHash": text_hash(text), "passageText": text,
        "effectiveFromMicros": 10, "effectiveToMicros": null,
        "applicability": ["jurisdiction:US"], "status": "current",
    });
    let parsed = passage_from_row(&row).unwrap();
    assert_eq!(parsed.effective_from_micros, Some(10));
    assert_eq!(parsed.effective_to_micros, None);
    assert_eq!(parsed.applicability, vec!["jurisdiction:US".to_string()]);
    assert_eq!(parsed.status, PassageStatus::Current);
    assert!(parsed.integrity_ok());

    let mut odd = row.clone();
    odd["status"] = json!("restored");
    assert_eq!(
        passage_from_row(&odd).unwrap().status,
        PassageStatus::Withdrawn
    );

    let mut missing = row;
    missing.as_object_mut().unwrap().remove("passageText");
    assert!(passage_from_row(&missing).is_none());
}

#[test]
fn sql_literals_escape_quotes_and_reject_unusable_keys() {
    assert_eq!(sql_literal("o'brien"), Some("o''brien".to_string()));
    assert_eq!(sql_literal("  "), None);
    assert_eq!(sql_literal("a\nb"), None);
    assert_eq!(sql_literal(&"x".repeat(257)), None);
}

#[test]
fn json_figures_include_numeric_strings() {
    let mut out = Vec::new();
    collect_json_figures(
        &json!({"a": 1.5, "b": ["2,500.25", "n/a"], "c": {"d": 7}}),
        &mut out,
    );
    out.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert_eq!(out, vec![1.5, 7.0, 2500.25]);
}

fn output(data: Value, row_count: Option<u32>, citations: Vec<SkillCitation>) -> ToolOutput {
    ToolOutput {
        summary: "ok".into(),
        data,
        citations,
        row_count,
    }
}

#[tokio::test]
async fn verification_rejects_degraded_inconsistent_and_untraceable_output() {
    let service = EvidenceBackedVerificationService;
    let degraded = output(
        json!({"snapshots": [], "retrieval_degraded": true}),
        Some(0),
        vec![],
    );
    assert!(matches!(
        service.verify(&degraded, &[]).await.unwrap(),
        VerificationOutcome::RequiresReview { .. }
    ));

    let miscounted = output(json!({"snapshots": [1, 2]}), Some(5), vec![]);
    assert!(matches!(
        service.verify(&miscounted, &[]).await.unwrap(),
        VerificationOutcome::Failed { .. }
    ));

    let untraceable = output(
        json!({"snapshots": [1]}),
        Some(1),
        vec![SkillCitation {
            kind: "live".into(),
            trust: "authoritative".into(),
            content_type: None,
            entity_id: None,
            score: None,
            text_snippet: None,
            label: None,
            snapshot_at: None,
            url: None,
            title: None,
            fetched_at: None,
        }],
    );
    assert!(matches!(
        service.verify(&untraceable, &[]).await.unwrap(),
        VerificationOutcome::Failed { .. }
    ));

    let fine = output(json!({"snapshots": [1, 2]}), Some(2), vec![]);
    assert_eq!(
        service.verify(&fine, &[]).await.unwrap(),
        VerificationOutcome::Verified
    );
}

struct ScriptedReviewer(&'static str);

#[async_trait]
impl DecisionProvider for ScriptedReviewer {
    async fn decide(&self, request: DecisionRequest) -> Result<DecisionResponse> {
        assert_eq!(request.decision_type.name, CLAIM_SUPPORT_DECISION_TYPE);
        assert!(request.bounded_state["passages"][0]["text"].is_string());
        Ok(DecisionResponse {
            kind: DecisionKind::Choice,
            choice: Some(self.0.to_string()),
            score: None,
            probability: None,
            confidence: None,
            rationale: Some("because".into()),
            model: "m".into(),
            provider: "p".into(),
            input_tokens: 1,
            output_tokens: 1,
        })
    }
}

#[tokio::test]
async fn decision_checker_maps_choices_to_support_levels() {
    let p = passage("2", "s1", "text");
    for (choice, expected) in [
        ("supported", ClaimSupport::Supported),
        ("partial", ClaimSupport::Partial),
        ("unsupported", ClaimSupport::Unsupported),
    ] {
        let reviewer = ScriptedReviewer(choice);
        let checker = DecisionClaimCoverageChecker {
            reviewer: &reviewer,
        };
        let verdict = checker.check("claim", &[&p]).await.unwrap();
        assert_eq!(verdict.support, expected);
    }
}
