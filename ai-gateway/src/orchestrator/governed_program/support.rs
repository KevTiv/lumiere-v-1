use std::collections::{HashMap, HashSet};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::super::{
    answer_gate::collect_json_figures,
    decision_graph::{DecisionGraph, DecisionNode, GraphNode},
    governed_programs::REPORT_ANALYSIS_PROGRAM_REF,
    intelligence::{DecisionKind, DecisionResponse, EvidenceRef, FinalDraft},
};
use super::types::{GovernedProgramContext, NodeValue, POLL_BASE_BACKOFF_MS, POLL_MAX_BACKOFF_MS};

pub(super) fn recovery_evidence_node(graph: &DecisionGraph, target: &str) -> Option<String> {
    graph.nodes.iter().find_map(|node| match &node.kind {
        DecisionNode::AcquireEvidence(acquire)
            if acquire.affects.iter().any(|affected| affected == target) =>
        {
            Some(node.id.clone())
        }
        _ => None,
    })
}

pub(super) fn push_recovery_diagnostic(
    evidence_overlays: &mut HashMap<String, Vec<Value>>,
    node_id: &str,
    kind: &str,
    attempt: u32,
    limit: u32,
    reason: &str,
) {
    evidence_overlays
        .entry(node_id.to_string())
        .or_default()
        .push(json!({
            "recovery_diagnostic": {
                "kind": kind,
                "attempt": attempt,
                "limit": limit,
                "reason": reason,
            }
        }));
}

pub(super) fn reserve_recovery_attempt(
    counters: &mut HashMap<String, u32>,
    key: String,
    limit: u32,
) -> Option<u32> {
    let count = counters.entry(key).or_default();
    if *count >= limit {
        return None;
    }
    *count = count.saturating_add(1);
    Some(*count)
}

pub(super) fn poll_backoff_ms(attempt: u32) -> u64 {
    if attempt <= 1 {
        return 0;
    }
    let exponent = attempt.saturating_sub(2).min(8);
    POLL_BASE_BACKOFF_MS
        .saturating_mul(1_u64 << exponent)
        .min(POLL_MAX_BACKOFF_MS)
}

pub(super) fn ensure_dependencies(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
) -> Result<()> {
    for dependency in &node.depends_on {
        if !values.contains_key(dependency) {
            bail!(
                "node '{}' reached before dependency '{}' produced output",
                node.id,
                dependency
            );
        }
    }
    Ok(())
}

pub(super) fn dependency_json(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
) -> HashMap<String, Value> {
    node.depends_on
        .iter()
        .filter_map(|id| values.get(id).map(|value| (id.clone(), value.as_json())))
        .collect()
}

pub(super) fn state_for_node_with_evidence(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
    fallback: &Value,
    evidence_overlays: &HashMap<String, Vec<Value>>,
) -> Value {
    let base = state_for_node(node, values, fallback);
    let Some(overlays) = evidence_overlays.get(&node.id) else {
        return base;
    };
    match base {
        Value::Object(mut object) => {
            object.insert(
                "acquired_evidence".to_string(),
                Value::Array(overlays.clone()),
            );
            Value::Object(object)
        }
        other => json!({
            "value": other,
            "acquired_evidence": overlays,
        }),
    }
}

pub(super) fn affected_closure(graph: &DecisionGraph, roots: &[String]) -> HashSet<String> {
    let mut affected = roots.iter().cloned().collect::<HashSet<_>>();
    let mut changed = true;
    while changed {
        changed = false;
        for node in &graph.nodes {
            if affected.contains(&node.id) {
                continue;
            }
            let depends_on_affected = node
                .depends_on
                .iter()
                .any(|dependency| affected.contains(dependency));
            let structurally_reads_affected = match &node.kind {
                DecisionNode::Gate(gate) => affected.contains(&gate.source),
                DecisionNode::Verify(verify) => affected.contains(&verify.source),
                DecisionNode::EarlyStop(stop) => affected.contains(&stop.source),
                DecisionNode::RequireApproval(approval) => affected.contains(&approval.source),
                DecisionNode::Batch(batch) => {
                    batch.members.iter().any(|member| affected.contains(member))
                }
                _ => false,
            };
            if depends_on_affected || structurally_reads_affected {
                affected.insert(node.id.clone());
                changed = true;
            }
        }
    }
    affected
}

pub(super) fn state_for_node(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
    fallback: &Value,
) -> Value {
    match node.depends_on.as_slice() {
        [] => fallback.clone(),
        [only] => values
            .get(only)
            .map(NodeValue::as_json)
            .unwrap_or_else(|| fallback.clone()),
        _ => {
            serde_json::to_value(dependency_json(node, values)).unwrap_or_else(|_| fallback.clone())
        }
    }
}

pub(super) fn arguments_for_node(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
    fallback: &Value,
) -> Value {
    let value = state_for_node(node, values, fallback);
    if value.is_object() {
        value
    } else {
        json!({"value": value})
    }
}

pub(super) fn decision_value(response: &DecisionResponse) -> Result<Value> {
    match response.kind {
        DecisionKind::Choice => response
            .choice
            .as_ref()
            .map(|value| Value::String(value.clone()))
            .context("choice response missing choice"),
        DecisionKind::Score => response
            .score
            .map(Value::from)
            .context("score response missing score"),
        DecisionKind::Probability => response
            .probability
            .map(Value::from)
            .context("probability response missing probability"),
    }
}

pub(super) fn json_fingerprint(value: &Value) -> Result<String> {
    let encoded = serde_json::to_vec(value)?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

pub(super) fn report_evidence_node(context: &GovernedProgramContext) -> Option<&'static str> {
    if context.program_ref == REPORT_ANALYSIS_PROGRAM_REF {
        Some("analytics")
    } else if lumiere_finance_review_core::SKILLS
        .iter()
        .any(|s| s.program == context.program_ref)
    {
        Some("finance_read")
    } else {
        None
    }
}

pub(super) fn report_generation_instructions(context: &GovernedProgramContext) -> Option<String> {
    if report_evidence_node(context).is_none() {
        return context.generation_instructions.clone();
    }
    let schema = r#"Submit one FinalDraft through the required typed response contract:
{"content":"...","citations":[],"claims":[{"text":"...","supports":[{"kind":"analytics_snapshot","id":"copy from evidencePassage","source_version":"copy exactly","passage_key":"result"}]}],"calculations":[]}.
Use only the server-recorded observations in the analytics result (artifacts[].artifacts.evidencePassage). Copy their
citation identity exactly. State at most eight claims. Their text, in order,
must cover all content (apart from whitespace). Build content by joining the exact
claim text in order with spaces. Include headings, labels and citation markers
only if they are part of a supported claim; prefer plain factual sentences. Every claim must be supported
by the cited observation. Describe bounded snapshot results, including empty
results, without asserting that they describe all records or current future state.
Do not invent causes, trends, currencies, or comparisons. Each stated calculation
must include its operation, operands, label, and claimed_result."#;
    let schema = if report_evidence_node(context) == Some("finance_read") {
        schema
            .replace("analytics_snapshot", "finance_review_snapshot")
            .replace("analytics result", "finance result")
    } else {
        schema.to_string()
    };
    Some(match &context.generation_instructions {
        Some(existing) => format!("{existing}\n{schema}"),
        None => schema.to_string(),
    })
}

pub(super) fn generated_draft(
    context: &GovernedProgramContext,
    content: &str,
    citations: Vec<EvidenceRef>,
) -> Result<FinalDraft> {
    if report_evidence_node(context).is_none() {
        return Ok(FinalDraft {
            content: content.to_string(),
            citations,
            ..Default::default()
        });
    }
    let Ok(mut draft) = serde_json::from_str::<FinalDraft>(content) else {
        // Older providers may still return prose. It cannot acquire claims or
        // citations by co-occurrence; the unchanged answer gate holds it.
        return Ok(FinalDraft {
            content: content.to_string(),
            citations,
            ..Default::default()
        });
    };
    draft.validate()?;
    for citation in citations {
        if !draft.citations.contains(&citation) {
            draft.citations.push(citation);
        }
    }
    Ok(draft)
}

/// A report can cite only the observations returned by its own analytics node.
/// The catalog still resolves status, text/hash and scope independently.
pub(super) fn validate_report_support(
    context: &GovernedProgramContext,
    draft: &FinalDraft,
    values: &HashMap<String, NodeValue>,
) -> Result<()> {
    if report_evidence_node(context).is_none() || draft.claims.is_empty() {
        return Ok(());
    }
    let normalized_content = draft
        .content
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let normalized_claims = draft
        .claims
        .iter()
        .flat_map(|claim| claim.text.split_whitespace())
        .collect::<Vec<_>>()
        .join(" ");
    if draft.claims.len() > 8 || normalized_content != normalized_claims {
        bail!("report claims must cover the complete answer in order, with at most eight claims");
    }
    let passages = match values.get(report_evidence_node(context).context("report source missing")?)
    {
        Some(NodeValue::Tool(output)) => output.data.get("artifacts").and_then(Value::as_array),
        _ => None,
    };
    for support in draft.claims.iter().flat_map(|claim| &claim.supports) {
        let bound = passages.is_some_and(|passages| {
            passages
                .iter()
                .filter_map(|artifact| artifact.get("artifacts")?.get("evidencePassage"))
                .any(|passage| {
                    passage.get("kind").and_then(Value::as_str) == Some(support.kind.as_str())
                        && passage.get("id").and_then(Value::as_str) == Some(support.id.as_str())
                        && passage.get("source_version").and_then(Value::as_str)
                            == Some(support.source_version.as_str())
                        && passage.get("passage_key").and_then(Value::as_str)
                            == Some(support.passage_key.as_str())
                })
        });
        if !bound {
            bail!("report cites a passage outside this run's analytics observations");
        }
    }
    Ok(())
}

pub(super) fn evidence_for_node(
    node: &GraphNode,
    values: &HashMap<String, NodeValue>,
    base: &[EvidenceRef],
) -> Vec<EvidenceRef> {
    let mut evidence = base.to_vec();
    for dependency in &node.depends_on {
        if matches!(values.get(dependency), Some(NodeValue::Tool(_))) {
            evidence.push(EvidenceRef {
                kind: "capability_output".to_string(),
                id: dependency.clone(),
            });
        }
    }
    evidence
}

/// Every `EvidenceRef` the server has actually established for this run so
/// far: the run's baseline authorized evidence (`context.evidence`) plus a
/// `"capability_output"` ref for every node currently holding a real tool
/// output — a strict superset of what any single node's `evidence_for_node`
/// call would produce, since a model-authored `FinalDraft` (unlike a
/// `Generate` node's server-built citations) may legitimately cite any
/// earlier tool-backed node's output, not only its own declared
/// dependencies. `DeterministicFinalAnswerAdmission` checks every citation
/// against exactly this set — see its docs for why.
pub(super) fn known_evidence_for_run(
    context: &GovernedProgramContext,
    values: &HashMap<String, NodeValue>,
) -> HashSet<EvidenceRef> {
    let mut known: HashSet<EvidenceRef> = context.evidence.iter().cloned().collect();
    for (node_id, value) in values {
        if matches!(value, NodeValue::Tool(_)) {
            known.insert(EvidenceRef {
                kind: "capability_output".to_string(),
                id: node_id.clone(),
            });
        }
    }
    // Source tools record immutable passages before returning them. Bind only
    // the declared program's source node and passage kind. Claim supports still
    // pass exact observation, catalog and semantic checks.
    if let Some(node) = report_evidence_node(context) {
        let kind = if node == "finance_read" {
            "finance_review_snapshot"
        } else {
            "analytics_snapshot"
        };
        if let Some(NodeValue::Tool(output)) = values.get(node) {
            if let Some(artifacts) = output.data.get("artifacts").and_then(Value::as_array) {
                let run_prefix = format!("run:{}:", context.run_id);
                for passage in artifacts
                    .iter()
                    .filter_map(|artifact| artifact.get("artifacts")?.get("evidencePassage"))
                {
                    if let Some(id) = passage.get("id").and_then(Value::as_str) {
                        if passage.get("kind").and_then(Value::as_str) == Some(kind)
                            && id.starts_with(&run_prefix)
                        {
                            known.insert(EvidenceRef {
                                kind: kind.to_string(),
                                id: id.to_string(),
                            });
                        }
                    }
                }
            }
        }
    }
    known
}

/// Every number in this run's capability outputs — what the answer gate
/// checks the prose's figures against, so a figure has to trace to data
/// the server produced rather than to the drafter's say-so.
pub(super) fn data_figures_for_run(values: &HashMap<String, NodeValue>) -> Vec<f64> {
    let mut figures = Vec::new();
    for value in values.values() {
        if let NodeValue::Tool(output) = value {
            collect_json_figures(&output.data, &mut figures);
        }
    }
    figures
}
