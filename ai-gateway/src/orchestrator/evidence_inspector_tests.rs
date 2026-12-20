use std::collections::HashMap;

use serde_json::json;

use super::*;

const VIEWER: Viewer = Viewer {
    organization_id: 1,
    company_id: 10,
    actor_identity: None,
};

#[test]
fn inspector_and_queue_require_both_numeric_scope_ids() {
    assert!(owned_by(
        &json!({"organizationId": 1, "companyId": 10}),
        VIEWER
    ));
    for row in [
        json!({"organizationId": 1}),
        json!({"organizationId": 2, "companyId": 10}),
        json!({"organizationId": 1, "companyId": 11}),
        json!({"organizationId": 1, "companyId": "10"}),
        json!({"organizationId": 1, "companyId": null, "company_id": 10}),
    ] {
        assert!(!owned_by(&row, VIEWER));
    }
}

#[derive(Default)]
struct FakeRows {
    guide_source_allowed: bool,
    guide_source_max_checks: Option<usize>,
    guide_source_checks: std::sync::atomic::AtomicUsize,
    tables: HashMap<(&'static str, u64), Value>,
    dependencies: Vec<Value>,
    entries: Vec<Value>,
    versions: Vec<Value>,
    reviews: Vec<Value>,
    steps: Vec<Value>,
    team_department_id: Option<u64>,
    has_active_membership: bool,
    source_versions: Vec<Value>,
    source_passages: Vec<Value>,
    source_changes: Vec<Value>,
}

#[async_trait]
impl EvidenceRows for FakeRows {
    async fn guide_source_read_allowed(&self, _viewer: Viewer) -> Result<bool> {
        let check = self
            .guide_source_checks
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(self.guide_source_allowed
            && self
                .guide_source_max_checks
                .is_none_or(|limit| check < limit))
    }
    async fn row(&self, table: &'static str, id: u64) -> Result<Option<Value>> {
        Ok(self.tables.get(&(table, id)).cloned())
    }
    async fn dependencies_of(
        &self,
        organization_id: u64,
        dependent_kind: &'static str,
        id: u64,
    ) -> Result<Vec<Value>> {
        Ok(self
            .dependencies
            .iter()
            .filter(|edge| {
                number(edge, "organizationId") == Some(organization_id)
                    && text(edge, "dependentKind").as_deref() == Some(dependent_kind)
                    && number(edge, "dependentId") == Some(id)
            })
            .cloned()
            .collect())
    }
    async fn knowledge_entry_by_key(
        &self,
        organization_id: u64,
        company_id: u64,
        entry_key: &str,
    ) -> Result<Option<Value>> {
        Ok(self
            .entries
            .iter()
            .find(|entry| {
                number(entry, "organizationId") == Some(organization_id)
                    && number(entry, "companyId") == Some(company_id)
                    && text(entry, "entryKey").as_deref() == Some(entry_key)
            })
            .cloned())
    }
    async fn knowledge_versions_of(&self, entry_id: u64) -> Result<Vec<Value>> {
        Ok(self
            .versions
            .iter()
            .filter(|row| number(row, "entryId") == Some(entry_id))
            .cloned()
            .collect())
    }
    async fn knowledge_reviews_of(&self, version_id: u64) -> Result<Vec<Value>> {
        Ok(self
            .reviews
            .iter()
            .filter(|row| number(row, "versionId") == Some(version_id))
            .cloned()
            .collect())
    }
    async fn workflow_step_component(
        &self,
        organization_id: u64,
        company_id: u64,
        workflow_version_id: u64,
        node_key: &str,
    ) -> Result<Option<Value>> {
        if !is_stable_key(node_key) {
            return Ok(None);
        }
        Ok(self
            .steps
            .iter()
            .find(|row| {
                number(row, "organizationId") == Some(organization_id)
                    && number(row, "companyId") == Some(company_id)
                    && text(row, "artifactRef").as_deref()
                        == Some(&format!("workflow-version:{workflow_version_id}"))
                    && text(row, "componentKey").as_deref() == Some(&format!("node:{node_key}"))
                    && text(row, "status").as_deref() == Some("current")
            })
            .cloned())
    }
    async fn knowledge_membership(
        &self,
        _organization_id: u64,
        _company_id: u64,
        _actor: ActorIdentity,
    ) -> Result<Option<KnowledgeMembership>> {
        Ok(self.has_active_membership.then_some(KnowledgeMembership {
            department_id: self.team_department_id,
        }))
    }
    async fn source_versions_of(&self, source_id: u64) -> Result<Vec<Value>> {
        Ok(self
            .source_versions
            .iter()
            .filter(|row| number(row, "sourceId") == Some(source_id))
            .cloned()
            .collect())
    }
    async fn passages_of_source(
        &self,
        organization_id: u64,
        company_id: u64,
        source_kind: &str,
        source_key: &str,
    ) -> Result<Vec<Value>> {
        Ok(self
            .source_passages
            .iter()
            .filter(|row| {
                number(row, "organizationId") == Some(organization_id)
                    && number(row, "companyId") == Some(company_id)
                    && text(row, "sourceKind").as_deref() == Some(source_kind)
                    && text(row, "sourceKey").as_deref() == Some(source_key)
            })
            .cloned()
            .collect())
    }
    async fn source_changes_of_version(&self, source_version_id: u64) -> Result<Vec<Value>> {
        Ok(self
            .source_changes
            .iter()
            .filter(|row| number(row, "sourceVersionId") == Some(source_version_id))
            .cloned()
            .collect())
    }
}

/// passage 5 -> claim 3 -> decision 2 -> component 1 (v2, parent v1 = 0).
fn healthy() -> FakeRows {
    let mut rows = FakeRows::default();
    let put = |rows: &mut FakeRows, table: &'static str, id: u64, value: Value| {
        rows.tables.insert((table, id), value);
    };
    put(
        &mut rows,
        "ai_artifact_component",
        1,
        json!({
            "id": 1, "organizationId": 1, "companyId": 10, "artifactRef": "wf:1",
            "componentKey": "step-a", "componentKind": "formula", "version": 2,
            "contentHash": "b".repeat(64), "parentComponentId": 9,
            "decisionIds": [2], "claimIds": [], "linkState": "linked", "status": "current"
        }),
    );
    put(
        &mut rows,
        "ai_artifact_component",
        9,
        json!({
            "id": 9, "organizationId": 1, "companyId": 10, "artifactRef": "wf:1",
            "componentKey": "step-a", "componentKind": "formula", "version": 1,
            "contentHash": "a".repeat(64),
            "decisionIds": [2], "claimIds": [], "linkState": "linked", "status": "superseded"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_decision",
        2,
        json!({
            "id": 2, "organizationId": 1, "companyId": 10, "title": "Adopt method",
            "adoptedClaimIds": [3], "supportingClaimIds": [], "applicability": [],
            "alternatives": ["declining balance"], "adaptations": ["5 year life"],
            "assumptions": [], "rationale": "Matches policy", "contributionId": 7,
            "status": "accepted"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_claim",
        3,
        json!({
            "id": 3, "organizationId": 1, "companyId": 10, "kind": "sourced_fact",
            "statement": "Straight line.", "supportingPassageIds": [5],
            "contradictingPassageIds": [], "assumptions": [], "contributionId": 7,
            "verificationMethod": "human_reviewed", "verificationOutcome": "supported",
            "status": "current"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_passage",
        5,
        json!({
            "id": 5, "organizationId": 1, "companyId": 10, "sourceVersionId": 6,
            "passageText": "The full text of the passage.", "contentHash": "c".repeat(64),
            "coordinates": ["page:12"], "textOrigin": "original", "status": "current",
            "textState": "present"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_source_version",
        6,
        json!({
            "id": 6, "organizationId": 1, "companyId": 10, "sourceId": 4, "version": "2e",
            "edition": "2nd", "origin": "book_paper", "verification": "inspected",
            "status": "current", "snapshotState": "retained"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_source",
        4,
        json!({
            "id": 4, "organizationId": 1, "companyId": 10, "sourceKind": "book",
            "sourceKey": "isbn-1", "title": "A Book", "authorAttribution": "known",
            "authors": ["Ada Author"], "scope": "company"
        }),
    );
    put(
        &mut rows,
        "ai_evidence_contribution",
        7,
        json!({
            "id": 7, "organizationId": 1, "companyId": 10, "contributorKind": "user",
            "sessionRef": "s1", "turnRef": "turn-2", "introducedKind": "source_version",
            "sourceVersionId": 6, "inspectionState": "inspected", "isSecondaryQuotation": false
        }),
    );
    rows
}

fn edge(
    dependent_kind: &str,
    dependent_id: u64,
    upstream_kind: &str,
    upstream_id: u64,
    requirement: &str,
    state: &str,
) -> Value {
    json!({
        "organizationId": 1, "dependentKind": dependent_kind, "dependentId": dependent_id,
        "upstreamKind": upstream_kind, "upstreamId": upstream_id,
        "requirement": requirement, "state": state
    })
}

#[tokio::test]
async fn a_healthy_component_reconstructs_source_to_component() {
    let mut rows = healthy();
    rows.dependencies = vec![
        edge("component", 1, "decision", 2, "required", "valid"),
        edge("decision", 2, "claim", 3, "required", "valid"),
        edge("claim", 3, "passage", 5, "required", "valid"),
    ];
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();

    assert!(inspection.lineage_passes, "{:?}", inspection.findings);
    assert_eq!(
        inspection
            .revisions
            .iter()
            .map(|r| r.version)
            .collect::<Vec<_>>(),
        vec![2, 1]
    );
    assert_eq!(inspection.decisions[0].adaptations, vec!["5 year life"]);
    assert_eq!(inspection.claims[0].supporting_passage_ids, vec![5]);
    let passage = &inspection.passages[0];
    assert_eq!(passage.availability, Availability::Available);
    assert_eq!(
        passage.excerpt.as_deref(),
        Some("The full text of the passage.")
    );
    assert_eq!(passage.coordinates, vec!["page:12"]);
    assert_eq!(inspection.source_versions[0].replay, "full_replay");
    assert_eq!(inspection.sources[0].authors, vec!["Ada Author"]);
    // The introducing contribution is distinct from the author.
    assert_eq!(
        inspection.contributions[0].turn_ref.as_deref(),
        Some("turn-2")
    );
    assert_eq!(inspection.dependencies.len(), 3);
}

#[tokio::test]
async fn a_bibliography_without_component_links_does_not_pass() {
    let mut rows = healthy();
    rows.tables.insert(
        ("ai_artifact_component", 1),
        json!({
            "id": 1, "organizationId": 1, "companyId": 10, "artifactRef": "wf:1",
            "componentKey": "step-a", "componentKind": "formula", "version": 1,
            "contentHash": "b".repeat(64), "decisionIds": [], "claimIds": [3],
            "linkState": "linked", "status": "current"
        }),
    );
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(!inspection.lineage_passes);
    let codes: Vec<_> = inspection
        .findings
        .iter()
        .map(|f| f.code.as_str())
        .collect();
    assert!(codes.contains(&"component_without_decision"), "{codes:?}");
    assert!(codes.contains(&"no_decision_chain"), "{codes:?}");
}

#[tokio::test]
async fn changed_or_unresolved_links_require_review() {
    for state in ["changed", "unresolved"] {
        let mut rows = healthy();
        let mut head = rows.tables[&("ai_artifact_component", 1)].clone();
        head["linkState"] = json!(state);
        rows.tables.insert(("ai_artifact_component", 1), head);
        let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
            .await
            .unwrap();
        assert!(!inspection.lineage_passes, "{state}");
        assert!(inspection
            .findings
            .iter()
            .any(|f| f.code == "component_links_unconfirmed"));
    }
}

#[tokio::test]
async fn out_of_scope_sources_reveal_nothing() {
    let mut rows = healthy();
    // Same organization, but a company-scoped source of another company.
    let mut source = rows.tables[&("ai_evidence_source", 4)].clone();
    source["companyId"] = json!(11);
    rows.tables.insert(("ai_evidence_source", 4), source);
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();

    let passage = &inspection.passages[0];
    assert_eq!(passage.availability, Availability::OutOfScope);
    assert!(passage.excerpt.is_none() && passage.content_hash.is_none());
    assert!(passage.coordinates.is_empty() && passage.source_version_id.is_none());
    assert!(
        inspection.sources.is_empty(),
        "denied source must not be described"
    );
    assert!(inspection.source_versions.is_empty());
    let serialized = serde_json::to_string(&inspection).unwrap();
    for leaked in ["The full text", "Ada Author", "A Book", "isbn-1"] {
        assert!(!serialized.contains(leaked), "leaked {leaked}");
    }
    assert!(inspection
        .findings
        .iter()
        .any(|f| f.code == "passage_out_of_scope"));
}

#[tokio::test]
async fn a_source_is_inspected_directly_with_its_versions_changes_and_passages() {
    let mut rows = healthy();
    rows.source_versions
        .push(rows.tables[&("ai_evidence_source_version", 6)].clone());
    let mut passage = rows.tables[&("ai_evidence_passage", 5)].clone();
    passage["sourceKind"] = json!("book");
    passage["sourceKey"] = json!("isbn-1");
    rows.source_passages.push(passage);
    rows.source_changes.push(json!({
        "id": 20, "organizationId": 1, "companyId": 10, "sourceVersionId": 6,
        "changeKind": "corrected", "replacementVersionId": Value::Null,
        "reason": "typo fixed in the second edition"
    }));

    let inspection = inspect(&rows, VIEWER, InspectTarget::Source(4))
        .await
        .unwrap();

    assert_eq!(inspection.target_kind, "source");
    assert_eq!(inspection.target_id, 4);
    assert_eq!(inspection.sources.len(), 1);
    assert!(!inspection.sources[0].out_of_scope);
    assert_eq!(inspection.sources[0].title.as_deref(), Some("A Book"));
    assert_eq!(inspection.source_versions.len(), 1);
    assert_eq!(inspection.source_versions[0].id, 6);
    assert_eq!(inspection.source_changes.len(), 1);
    assert_eq!(inspection.source_changes[0].change_kind, "corrected");
    assert_eq!(inspection.source_changes[0].source_version_id, 6);
    assert_eq!(inspection.passages.len(), 1);
    assert_eq!(inspection.passages[0].availability, Availability::Available);
    assert_eq!(
        inspection.passages[0].excerpt.as_deref(),
        Some("The full text of the passage.")
    );
    // A bare source is not a publishable lineage chain.
    assert!(inspection.decisions.is_empty());
    assert!(inspection.claims.is_empty());
    assert!(inspection.findings.is_empty());
    assert!(inspection.lineage_passes);
}

#[tokio::test]
async fn an_out_of_scope_source_id_is_reported_absent() {
    let mut rows = healthy();
    // Same organization, but a company-scoped source of another company.
    let mut source = rows.tables[&("ai_evidence_source", 4)].clone();
    source["companyId"] = json!(11);
    rows.tables.insert(("ai_evidence_source", 4), source);

    let error = inspect(&rows, VIEWER, InspectTarget::Source(4))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("source 4 not found"));
}

#[tokio::test]
async fn restricted_and_tombstoned_passages_return_no_excerpt() {
    for (text_state, availability) in [
        ("restricted", Availability::Restricted),
        ("tombstoned", Availability::Tombstoned),
    ] {
        let mut rows = healthy();
        let mut passage = rows.tables[&("ai_evidence_passage", 5)].clone();
        passage["textState"] = json!(text_state);
        passage["status"] = json!("withdrawn");
        rows.tables.insert(("ai_evidence_passage", 5), passage);
        let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
            .await
            .unwrap();
        let view = &inspection.passages[0];
        assert_eq!(view.availability, availability);
        assert!(view.excerpt.is_none());
        // The hash is retained, and the chain is reported unavailable.
        assert!(view.content_hash.is_some());
        assert!(!inspection.lineage_passes);
        assert!(inspection
            .findings
            .iter()
            .any(|f| f.code == "passage_unavailable"));
    }
}

#[tokio::test]
async fn foreign_organization_rows_are_reported_absent() {
    let rows = healthy();
    let foreign = Viewer {
        organization_id: 2,
        company_id: 10,
        actor_identity: None,
    };
    let error = inspect(&rows, foreign, InspectTarget::Component(1))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("not found"), "{error}");
    let sibling = Viewer {
        organization_id: 1,
        company_id: 11,
        actor_identity: None,
    };
    assert!(inspect(&rows, sibling, InspectTarget::Component(1))
        .await
        .is_err());
}

#[tokio::test]
async fn unverified_recollections_stay_visibly_unverified() {
    let mut rows = healthy();
    let mut version = rows.tables[&("ai_evidence_source_version", 6)].clone();
    version["verification"] = json!("unverified_recollection");
    rows.tables
        .insert(("ai_evidence_source_version", 6), version);
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(inspection
        .findings
        .iter()
        .any(|f| f.code == "source_unverified"));
    assert_eq!(
        inspection.source_versions[0].verification,
        "unverified_recollection"
    );
}

#[tokio::test]
async fn invalid_required_dependencies_block_and_acknowledged_discretionary_ones_do_not() {
    let mut rows = healthy();
    rows.dependencies = vec![
        edge("claim", 3, "passage", 5, "required", "invalid"),
        edge("decision", 2, "claim", 3, "discretionary", "needs_review"),
    ];
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(!inspection.lineage_passes);
    assert_eq!(
        inspection
            .findings
            .iter()
            .filter(|f| f.code == "dependency_not_valid")
            .count(),
        2
    );

    let mut acknowledged = edge("decision", 2, "claim", 3, "discretionary", "needs_review");
    acknowledged["acknowledgedBy"] = json!("abc");
    rows.dependencies = vec![acknowledged];
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(inspection.lineage_passes, "{:?}", inspection.findings);
}

#[tokio::test]
async fn superseded_evidence_is_reviewed_history_but_withdrawn_evidence_blocks() {
    // A correction supersedes the source; a reviewer reaffirmed the edges.
    let mut rows = healthy();
    let mut passage = rows.tables[&("ai_evidence_passage", 5)].clone();
    passage["status"] = json!("superseded");
    rows.tables.insert(("ai_evidence_passage", 5), passage);
    let mut version = rows.tables[&("ai_evidence_source_version", 6)].clone();
    version["status"] = json!("superseded");
    rows.tables
        .insert(("ai_evidence_source_version", 6), version);
    rows.dependencies = vec![edge("claim", 3, "passage", 5, "required", "valid")];
    let inspection = inspect(&rows, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(inspection.lineage_passes, "{:?}", inspection.findings);
    let history: Vec<_> = inspection
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Review)
        .map(|f| f.code.as_str())
        .collect();
    assert!(history.contains(&"passage_not_current"), "{history:?}");
    assert!(
        history.contains(&"source_version_not_current"),
        "{history:?}"
    );

    // The same evidence, once retracted, blocks whatever the edges say.
    let mut retracted = rows;
    let mut passage = retracted.tables[&("ai_evidence_passage", 5)].clone();
    passage["status"] = json!("withdrawn");
    retracted.tables.insert(("ai_evidence_passage", 5), passage);
    let mut version = retracted.tables[&("ai_evidence_source_version", 6)].clone();
    version["status"] = json!("retracted");
    retracted
        .tables
        .insert(("ai_evidence_source_version", 6), version);
    let inspection = inspect(&retracted, VIEWER, InspectTarget::Component(1))
        .await
        .unwrap();
    assert!(!inspection.lineage_passes);
    let codes: Vec<_> = inspection
        .findings
        .iter()
        .map(|f| f.code.as_str())
        .collect();
    assert!(codes.contains(&"passage_not_current"), "{codes:?}");
    assert!(codes.contains(&"source_version_not_current"), "{codes:?}");
}

#[test]
fn replay_state_never_claims_replay_from_a_hash() {
    assert_eq!(replay_state("current", "retained"), "full_replay");
    assert_eq!(replay_state("current", "hash_only"), "hash_only");
    assert_eq!(replay_state("current", "unavailable"), "unavailable");
    assert_eq!(replay_state("deleted", "hash_only"), "hash_only");
    assert_eq!(replay_state("deleted", "retained"), "unavailable");
    assert_eq!(replay_state("access_revoked", "retained"), "restricted");
}

#[test]
fn unknown_text_state_reads_as_the_most_restrictive() {
    assert_eq!(
        passage_availability(true, "present"),
        Availability::Available
    );
    assert_eq!(passage_availability(true, "???"), Availability::Tombstoned);
    assert_eq!(
        passage_availability(false, "present"),
        Availability::OutOfScope
    );
}

#[test]
fn excerpts_are_bounded() {
    let long = "x".repeat(MAX_EXCERPT_CHARS + 50);
    let (excerpt, truncated) = truncate_excerpt(&long);
    assert!(truncated);
    assert_eq!(excerpt.chars().count(), MAX_EXCERPT_CHARS);
    assert!(!truncate_excerpt("short").1);
}

fn knowledge_fixture(review_state: &str, share_scope: &str) -> FakeRows {
    let mut rows = healthy();
    rows.has_active_membership = true;
    rows.entries = vec![json!({
        "id": 20, "organizationId": 1, "companyId": 10, "entryKey": "sl", "kind": "procedure",
        "domainTags": ["domain:accounting"], "shareScope": share_scope,
        "teamRef": if share_scope == "team" { Some("department:42") } else { None },
        "ownerUid": "a".repeat(64)
    })];
    rows.tables
        .insert(("ai_knowledge_entry", 20), rows.entries[0].clone());
    rows.versions = vec![json!({
        "id": 21, "organizationId": 1, "companyId": 10, "entryId": 20, "version": 1,
        "title": "Straight line", "body": "Spread cost evenly.", "applicability": [],
        "sourcePassageIds": [5], "claimIds": [], "decisionIds": [2],
        "reviewState": review_state, "reviewEpoch": 0, "createUid": "b".repeat(64)
    })];
    rows.reviews = ["source_fidelity", "domain_interpretation", "implementation"]
        .into_iter()
        .enumerate()
        .map(|(index, kind)| {
            json!({
                "id": index + 1, "versionId": 21, "reviewKind": kind,
                "outcome": "accepted", "reviewEpoch": 0, "reviewerUid": "c".repeat(64)
            })
        })
        .collect();
    rows.tables
        .insert(("ai_knowledge_entry_version", 21), rows.versions[0].clone());
    rows.dependencies = vec![
        edge("knowledge_version", 21, "passage", 5, "required", "valid"),
        edge("knowledge_version", 21, "decision", 2, "required", "valid"),
    ];
    rows
}

fn guide_knowledge_fixture() -> FakeRows {
    use sha2::{Digest, Sha256};
    let mut rows = knowledge_fixture("approved", "personal");
    rows.guide_source_allowed = true;
    rows.entries[0]["entryKey"] = json!("guide:71:revision:2");
    rows.tables
        .insert(("ai_knowledge_entry", 20), rows.entries[0].clone());
    rows.versions[0]["createUid"] = json!("a".repeat(64));
    rows.versions[0]["applicability"] = json!(["language:en", "module:accounting"]);
    rows.tables
        .insert(("ai_knowledge_entry_version", 21), rows.versions[0].clone());
    rows.tables.insert(("knowledge_guide",71),json!({"id":71,"organizationId":1,"companyId":10,"revision":2,"title":"Straight line","contentHash":format!("{:x}",Sha256::digest(b"Spread cost evenly.")),"revisionAuthor":"a".repeat(64),"memberIds":[["a".repeat(64)]],"module":"accounting","language":"en"}));
    rows
}

#[tokio::test]
async fn reviewed_guides_require_current_membership_exact_author_revision_and_content() {
    let viewer = Viewer {
        actor_identity: ActorIdentity::parse(&"a".repeat(64)),
        ..VIEWER
    };
    let rows = guide_knowledge_fixture();
    assert!(matches!(
        retrieve_reusable_knowledge(&rows, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Reusable(_)
    ));
    for (field, value) in [
        ("revision", json!(3)),
        ("memberIds", json!([])),
        ("revisionAuthor", json!("d".repeat(64))),
        ("contentHash", json!("changed")),
        ("companyId", json!(11)),
    ] {
        let mut changed = guide_knowledge_fixture();
        changed.tables.get_mut(&("knowledge_guide", 71)).unwrap()[field] = value;
        assert!(
            matches!(
                retrieve_reusable_knowledge(&changed, viewer, "guide:71:revision:2")
                    .await
                    .unwrap(),
                KnowledgeRetrieval::Denied { .. }
            ),
            "{field}"
        );
    }
}

#[tokio::test]
async fn copied_guide_text_does_not_bypass_independent_reviews_or_source_changes() {
    let viewer = Viewer {
        actor_identity: ActorIdentity::parse(&"a".repeat(64)),
        ..VIEWER
    };
    let mut rows = guide_knowledge_fixture();
    rows.reviews[0]["reviewerUid"] = json!("a".repeat(64));
    assert!(matches!(
        retrieve_reusable_knowledge(&rows, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
    let mut rows = guide_knowledge_fixture();
    rows.dependencies[0] = edge("knowledge_version", 21, "passage", 5, "required", "invalid");
    assert!(matches!(
        retrieve_reusable_knowledge(&rows, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
    let mut rows = guide_knowledge_fixture();
    rows.tables.remove(&("knowledge_guide", 71));
    assert!(matches!(
        retrieve_reusable_knowledge(&rows, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
}

#[tokio::test]
async fn reusable_guide_body_is_denied_when_source_policy_is_revoked_before_or_after_inspection() {
    let viewer = Viewer {
        actor_identity: ActorIdentity::parse(&"a".repeat(64)),
        ..VIEWER
    };
    let mut denied = guide_knowledge_fixture();
    denied.guide_source_allowed = false;
    assert!(matches!(
        retrieve_reusable_knowledge(&denied, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
    assert_eq!(
        denied
            .guide_source_checks
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
    let mut revoked = guide_knowledge_fixture();
    // Entry admission and the inspector both see current authority. Revoke
    // it before the final guard, so inspected text still cannot be served.
    revoked.guide_source_max_checks = Some(2);
    assert!(matches!(
        retrieve_reusable_knowledge(&revoked, viewer, "guide:71:revision:2")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
    assert_eq!(
        revoked
            .guide_source_checks
            .load(std::sync::atomic::Ordering::SeqCst),
        3
    );
}

#[tokio::test]
async fn reusable_guide_inspection_fails_closed_when_source_policy_is_revoked_during_read() {
    let viewer = Viewer {
        actor_identity: ActorIdentity::parse(&"a".repeat(64)),
        ..VIEWER
    };
    let mut revoked = guide_knowledge_fixture();
    // Admission succeeds, but the inspector's independent source check
    // fails. Preserve its concealed error rather than returning guide text
    // or converting arbitrary lineage/read failures into ordinary denials.
    revoked.guide_source_max_checks = Some(1);
    let error = retrieve_reusable_knowledge(&revoked, viewer, "guide:71:revision:2")
        .await
        .expect_err("revoked source access must not return a reusable guide");
    assert_eq!(error.to_string(), "knowledge version 21 not found");
    assert_eq!(
        revoked
            .guide_source_checks
            .load(std::sync::atomic::Ordering::SeqCst),
        2
    );
}

#[tokio::test]
async fn approved_knowledge_is_retrieved_with_its_lineage() {
    let rows = knowledge_fixture("approved", "organization");
    let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
        .await
        .unwrap();
    let KnowledgeRetrieval::Reusable(reuse) = result else {
        panic!("expected reusable, got {result:?}");
    };
    assert_eq!(reuse.title, "Straight line");
    assert_eq!(reuse.lineage.decisions[0].id, 2);
    assert_eq!(reuse.lineage.sources[0].authors, vec!["Ada Author"]);
}

#[tokio::test]
async fn only_approved_knowledge_is_reusable() {
    for state in [
        "candidate",
        "reviewed",
        "needs_review",
        "disputed",
        "superseded",
        "withdrawn",
    ] {
        let rows = knowledge_fixture(state, "organization");
        let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
            .await
            .unwrap();
        assert!(
            matches!(result, KnowledgeRetrieval::Denied { .. }),
            "{state}"
        );
    }
}

#[tokio::test]
async fn approved_knowledge_with_an_invalid_dependency_is_denied() {
    let mut rows = knowledge_fixture("approved", "organization");
    rows.dependencies[0] = edge("knowledge_version", 21, "passage", 5, "required", "invalid");
    let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
        .await
        .unwrap();
    let KnowledgeRetrieval::Denied { reasons } = result else {
        panic!("expected denial");
    };
    assert!(reasons.iter().any(|r| r.contains("invalid")), "{reasons:?}");
}

#[tokio::test]
async fn personal_and_team_entries_are_denied_without_an_actor() {
    for scope in ["personal", "team"] {
        let rows = knowledge_fixture("approved", scope);
        let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
            .await
            .unwrap();
        assert!(
            matches!(result, KnowledgeRetrieval::Denied { .. }),
            "{scope}"
        );
    }
}

#[tokio::test]
async fn personal_owner_and_current_team_member_can_reuse() {
    let personal = knowledge_fixture("approved", "personal");
    let owner = Viewer {
        actor_identity: ActorIdentity::parse(&"a".repeat(64)),
        ..VIEWER
    };
    let personal_result = retrieve_reusable_knowledge(&personal, owner, "sl")
        .await
        .unwrap();
    assert!(
        matches!(personal_result, KnowledgeRetrieval::Reusable(_)),
        "{personal_result:?}"
    );

    let mut team = knowledge_fixture("approved", "team");
    team.team_department_id = Some(42);
    assert!(matches!(
        retrieve_reusable_knowledge(&team, owner, "sl")
            .await
            .unwrap(),
        KnowledgeRetrieval::Reusable(_)
    ));
    team.team_department_id = Some(43);
    assert!(matches!(
        retrieve_reusable_knowledge(&team, owner, "sl")
            .await
            .unwrap(),
        KnowledgeRetrieval::Denied { .. }
    ));
}

#[tokio::test]
async fn self_review_cannot_qualify_an_approved_row_for_reuse() {
    let mut rows = knowledge_fixture("approved", "organization");
    rows.reviews[0]["reviewerUid"] = json!("a".repeat(64));
    let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
        .await
        .unwrap();
    let KnowledgeRetrieval::Denied { reasons } = result else {
        panic!("self-reviewed knowledge must be denied");
    };
    assert!(reasons.iter().any(|reason| reason.contains("independent")));
}

#[tokio::test]
async fn knowledge_does_not_widen_access_to_out_of_scope_sources() {
    let mut rows = knowledge_fixture("approved", "organization");
    let mut source = rows.tables[&("ai_evidence_source", 4)].clone();
    source["companyId"] = json!(11);
    rows.tables.insert(("ai_evidence_source", 4), source);
    let result = retrieve_reusable_knowledge(&rows, VIEWER, "sl")
        .await
        .unwrap();
    // The entry is approved and in scope, but its source is not: text
    // derived from it must not be served, and nothing about it leaks.
    let KnowledgeRetrieval::Denied { reasons } = result else {
        panic!("derived knowledge over an out-of-scope source must be denied");
    };
    let serialized = serde_json::to_string(&reasons).unwrap();
    assert!(!serialized.contains("Ada Author") && !serialized.contains("The full text"));
    assert!(
        reasons.iter().any(|r| r.contains("outside your access")),
        "{reasons:?}"
    );
}

/// Runs the inspector over real `query_sql` output rather than
/// hand-written rows. Needs a SpacetimeDB module populated by the
/// `run_ai_evidence_provenance_tests` reducer:
///
/// ```text
/// STDB_URL=http://127.0.0.1:3000 STDB_MODULE=<db> STDB_TOKEN=<owner token> \
///   cargo test --bin gateway live_rows -- --ignored
/// ```
#[tokio::test]
#[ignore = "needs a live SpacetimeDB module populated by run_ai_evidence_provenance_tests"]
async fn live_rows_parse_and_reconstruct_the_chain() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let client = StdbClient::new(env("STDB_URL"), env("STDB_MODULE"), env("STDB_TOKEN"));

    // wf:1/step-a v2 was edited from v1 and its links re-confirmed.
    let components = client
        .query_sql("SELECT * FROM ai_artifact_component WHERE artifact_ref = 'wf:1'")
        .await
        .unwrap();
    let head = components
        .iter()
        .find(|row| {
            number(row, "version") == Some(2) && text(row, "status").as_deref() == Some("current")
        })
        .expect("fixture component wf:1 v2");
    let viewer = Viewer {
        organization_id: number(head, "organizationId").unwrap(),
        company_id: number(head, "companyId").unwrap(),
        actor_identity: None,
    };
    let inspection = inspect(
        &client,
        viewer,
        InspectTarget::Component(number(head, "id").unwrap()),
    )
    .await
    .unwrap();
    assert_eq!(
        inspection.revisions.len(),
        2,
        "edited component keeps its parent lineage"
    );
    assert!(inspection.lineage_passes, "{:?}", inspection.findings);
    assert_eq!(inspection.decisions[0].status, "accepted");
    assert_eq!(inspection.claims[0].verification_method, "human_reviewed");
    let passage = &inspection.passages[0];
    assert_eq!(passage.availability, Availability::Available);
    assert_eq!(passage.coordinates, vec!["page:12"]);
    assert!(passage.excerpt.as_deref().unwrap().contains("lineage-src"));
    assert_eq!(inspection.sources[0].authors, vec!["Ada Author"]);
    assert_eq!(inspection.source_versions[0].replay, "full_replay");
    assert_eq!(
        inspection.contributions[0].turn_ref.as_deref(),
        Some("turn-2")
    );

    // A denied viewer (same org, sibling company) sees nothing.
    let sibling = Viewer {
        company_id: viewer.company_id + 1,
        ..viewer
    };
    assert!(inspect(
        &client,
        sibling,
        InspectTarget::Component(inspection.target_id)
    )
    .await
    .is_err());

    // Retracted evidence: the approved procedure is now flagged and denied.
    for (key, reusable) in [
        ("sl-procedure", true),
        ("proc-correct", true),
        ("proc-retract", false),
    ] {
        let entries = client
            .query_sql(&format!(
                "SELECT * FROM ai_knowledge_entry WHERE entry_key = '{key}'"
            ))
            .await
            .unwrap();
        let entry = entries
            .first()
            .unwrap_or_else(|| panic!("fixture entry {key}"));
        let viewer = Viewer {
            organization_id: number(entry, "organizationId").unwrap(),
            company_id: number(entry, "companyId").unwrap(),
            actor_identity: None,
        };
        let result = retrieve_reusable_knowledge(&client, viewer, key)
            .await
            .unwrap();
        match (&result, reusable) {
            (KnowledgeRetrieval::Reusable(reuse), true) => {
                assert!(
                    !reuse.lineage.sources.is_empty(),
                    "{key} lost its source lineage"
                );
            }
            (KnowledgeRetrieval::Denied { .. }, false) => {}
            other => panic!("{key}: unexpected retrieval {other:?}"),
        }
    }
}

#[test]
fn inspect_targets_parse_a_closed_set() {
    assert_eq!(
        InspectTarget::parse("component", 1),
        Some(InspectTarget::Component(1))
    );
    assert_eq!(
        InspectTarget::parse("claim", 2),
        Some(InspectTarget::Claim(2))
    );
    assert_eq!(
        InspectTarget::parse("source", 4),
        Some(InspectTarget::Source(4))
    );
    assert_eq!(InspectTarget::parse("answer", 3), None);
}

/// A generated workflow step is found by version and stable key, and its
/// chain reconstructs down to the source passage through its revisions,
/// with the human reviewer of the claim on the chain preserved.
#[tokio::test]
async fn a_workflow_step_reconstructs_to_the_source_passage_through_revisions() {
    let mut rows = healthy();
    for id in [1, 9] {
        let row = rows
            .tables
            .get_mut(&("ai_artifact_component", id))
            .expect("component");
        row["artifactRef"] = json!(if id == 1 {
            "workflow-version:42"
        } else {
            "workflow-version:41"
        });
        row["componentKey"] = json!("node:review");
        row["componentKind"] = json!("workflow_step");
    }
    let step = rows.tables[&("ai_artifact_component", 1)].clone();
    rows.steps.push(step);
    let reviewer = "07".repeat(32);
    let claim = rows
        .tables
        .get_mut(&("ai_evidence_claim", 3))
        .expect("claim");
    claim["reviewerUid"] = json!(reviewer);
    claim["reviewedAt"] = json!(1_700_000_000_000_000_i64);

    let inspection = inspect_workflow_step(&rows, VIEWER, 42, "review")
        .await
        .expect("the step inspects");
    assert_eq!(inspection.target_kind, "component");
    assert_eq!(
        inspection
            .revisions
            .iter()
            .map(|r| r.id)
            .collect::<Vec<_>>(),
        vec![1, 9],
        "the revision chain is preserved"
    );
    assert_eq!(inspection.revisions[0].component_kind, "workflow_step");
    assert_eq!(inspection.decisions[0].id, 2);
    assert_eq!(inspection.claims[0].id, 3);
    assert_eq!(
        inspection.claims[0].reviewer_uid.as_deref(),
        Some(reviewer.as_str())
    );
    assert_eq!(
        inspection.claims[0].reviewed_at_micros,
        Some(1_700_000_000_000_000)
    );
    assert_eq!(inspection.passages[0].id, 5);
    assert!(inspection.passages[0].excerpt.is_some());
    assert!(inspection.lineage_passes);
}

#[tokio::test]
async fn an_unknown_foreign_or_unsafe_workflow_step_reads_as_absent() {
    let mut rows = healthy();
    let row = rows
        .tables
        .get_mut(&("ai_artifact_component", 1))
        .expect("component");
    row["artifactRef"] = json!("workflow-version:42");
    row["componentKey"] = json!("node:review");
    let step = rows.tables[&("ai_artifact_component", 1)].clone();
    rows.steps.push(step);

    for (viewer, version, key) in [
        (VIEWER, 43, "review"),
        (VIEWER, 42, "other"),
        (VIEWER, 42, "review' OR 1=1 --"),
        (VIEWER, 42, ""),
        (
            Viewer {
                company_id: 11,
                ..VIEWER
            },
            42,
            "review",
        ),
        (
            Viewer {
                organization_id: 2,
                ..VIEWER
            },
            42,
            "review",
        ),
    ] {
        let error = inspect_workflow_step(&rows, viewer, version, key)
            .await
            .expect_err("must not resolve");
        assert!(error.to_string().contains("not found"), "{error}");
    }
}

/// Against a live module populated by `run_workflow_provenance_tests`.
#[tokio::test]
#[ignore = "needs a live SpacetimeDB module populated by run_workflow_provenance_tests"]
async fn live_workflow_step_reconstructs_through_its_revisions() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let client = StdbClient::new(env("STDB_URL"), env("STDB_MODULE"), env("STDB_TOKEN"));
    let steps = client
        .query_sql(
            "SELECT * FROM ai_artifact_component WHERE component_kind = 'workflow_step' \
             AND status = 'current' AND link_state = 'linked'",
        )
        .await
        .expect("components");
    // The step with the longest ancestry: cloned and edited twice.
    let mut best = None;
    for step in &steps {
        let (Some(version), Some(key)) = (
            text(step, "artifactRef")
                .and_then(|r| r.strip_prefix("workflow-version:")?.parse::<u64>().ok()),
            text(step, "componentKey").and_then(|k| k.strip_prefix("node:").map(str::to_string)),
        ) else {
            continue;
        };
        let viewer = Viewer {
            organization_id: number(step, "organizationId").unwrap(),
            company_id: number(step, "companyId").unwrap(),
            actor_identity: None,
        };
        let inspection = inspect_workflow_step(&client, viewer, version, &key)
            .await
            .unwrap();
        if best
            .as_ref()
            .is_none_or(|(_, kept): &(Viewer, Inspection)| {
                inspection.revisions.len() > kept.revisions.len()
            })
        {
            best = Some((viewer, inspection));
        }
    }
    let (viewer, inspection) = best.expect("a linked workflow step");
    assert!(
        inspection.revisions.len() >= 3,
        "{:?}",
        inspection.revisions
    );
    assert!(inspection.revisions[0].component_kind == "workflow_step");
    assert!(inspection
        .revisions
        .last()
        .unwrap()
        .parent_component_id
        .is_none());
    assert!(inspection.lineage_passes, "{:?}", inspection.findings);
    assert_eq!(inspection.decisions[0].status, "accepted");
    assert_eq!(inspection.claims[0].verification_method, "human_reviewed");
    assert!(
        inspection.claims[0].reviewer_uid.is_some(),
        "the reviewer is persisted"
    );
    assert_eq!(inspection.passages[0].availability, Availability::Available);

    // A sibling company sees nothing.
    let sibling = Viewer {
        company_id: viewer.company_id + 1_000_000,
        ..viewer
    };
    let component = inspection.target_id;
    assert!(
        inspect(&client, sibling, InspectTarget::Component(component))
            .await
            .is_err()
    );
}

#[test]
fn stored_identities_without_leading_zeros_still_parse() {
    let padded = "0x0909090909090909090909090909090909090909090909090909090909090909";
    let stripped = "0x909090909090909090909090909090909090909090909090909090909090909";
    let row =
        json!({ "a": padded, "b": stripped, "c": "0xzz", "d": format!("0x{}", "1".repeat(65)) });
    assert_eq!(
        identity(&row, "a"),
        identity(&row, "b"),
        "the database drops leading zeros"
    );
    assert!(identity(&row, "a").is_some());
    assert!(identity(&row, "c").is_none() && identity(&row, "d").is_none());
    // Trusted request headers stay strict.
    assert!(ActorIdentity::parse(stripped).is_none());
    assert!(ActorIdentity::parse(padded).is_some());
}

#[test]
fn timestamps_parse_from_every_wrapper_the_client_produces() {
    let row = json!({
        "bare": 5, "wrapped": { "microsSinceUnixEpoch": 7 },
        "raw": { "__timestamp_micros_since_unix_epoch__": 9 }, "none": null,
    });
    assert_eq!(micros(&row, "bare"), Some(5));
    assert_eq!(micros(&row, "wrapped"), Some(7));
    assert_eq!(micros(&row, "raw"), Some(9));
    assert_eq!(micros(&row, "none"), None);
    assert_eq!(micros(&row, "missing"), None);
}
