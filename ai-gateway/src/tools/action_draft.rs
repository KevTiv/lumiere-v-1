use serde_json::{json, Value};

use crate::{
    ai_spend::{self, input_request_key, RequestKind, SpendReader},
    orchestrator::{
        output_gate::{
            admit_structured_output, persist_or_withhold_generated_output, GeneratedOutputDraft,
            PublicationIdentity,
        },
        text_answer_gate::TextEvidence,
    },
    tools::types::{hash_tool_input, ToolContext, ToolOutput, ToolResult},
};

pub async fn execute(ctx: &ToolContext, input: &Value) -> ToolResult {
    let reducer_name = input
        .get("reducer_name")
        .or_else(|| input.get("reducer"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("reducer_name is required"))?
        .to_string();

    if !ctx
        .allowed_action_drafts
        .iter()
        .any(|name| name == &reducer_name)
    {
        anyhow::bail!("reducer '{reducer_name}' is not allowed for this skill");
    }

    let params_json = input
        .get("params_json")
        .or_else(|| input.get("params"))
        .map(|v| {
            if v.is_string() {
                v.as_str().unwrap_or("{}").to_string()
            } else {
                serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string())
            }
        })
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow::anyhow!("params_json is required"))?;

    let summary = input
        .get("summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Proposed ERP action draft")
        .to_string();

    let confidence = input
        .get("confidence")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.75) as f64;

    // Never trust model-supplied `input["elevated"]`; derive elevation from the
    // server-side reducer classification (fail closed for unrecognized reducers).
    let elevated = is_elevated_reducer(&reducer_name);

    let mut warnings: Vec<String> = input
        .get("warnings")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    // The reducer draft is pending human approval, but its explanation is
    // still model-authored prose. Preserve the structured pending draft while
    // replacing unsupported prose with a deterministic notice. This tool
    // currently has no server-produced evidence channel, so every raw model
    // explanation is withheld and recorded as a warning.
    let structured = GeneratedOutputDraft::single_claim(summary, Vec::new());
    let mut gated = admit_structured_output(
        ctx.org_id,
        ctx.company_id,
        &structured,
        &TextEvidence::default(),
    )
    .await?;
    persist_or_withhold_generated_output(
        &mut gated,
        ctx.state.stdb.as_ref(),
        ctx.state.spend_read_stdb.as_deref(),
        PublicationIdentity {
            organization_id: ctx.org_id,
            company_id: ctx.company_id,
            session_ref: format!("run:{}:action-draft:{}", ctx.run_id, hash_tool_input(input)),
            event_ref: "action_draft_explanation".to_string(),
            note: "tool action-draft explanation admitted by the publication gate".to_string(),
        },
    )
    .await;
    let explanation_verification = gated.verification.clone();
    let explanation_provenance = gated.provenance;
    let summary = if let Some(released) = gated.released {
        released
    } else {
        let reason = explanation_verification
            .reason
            .clone()
            .unwrap_or_else(|| "output requires review".to_string());
        warnings.push(format!(
            "action-draft explanation withheld pending review: {reason}"
        ));
        "Action draft explanation withheld pending evidence review.".to_string()
    };

    let source_query = ctx
        .inputs
        .get("query")
        .or_else(|| ctx.inputs.get("question"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let params = json!({
        "reducer_name": reducer_name,
        "params_json": params_json,
        "summary": summary,
        "confidence": confidence,
        "elevated": elevated,
        "warnings_json": if warnings.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&warnings).unwrap_or_else(|_| "[]".to_string()))
        },
        "source_query": source_query,
        "ui_context_json": serde_json::to_string(&json!({
            "module": "ai_skills",
            "skill_key": ctx.skill_key,
            "run_id": ctx.run_id,
        })).ok(),
        "expires_at": Value::Null,
        "metadata": Some(
            serde_json::to_string(&json!({
                "run_id": ctx.run_id,
                "skill_key": ctx.skill_key,
                "explanation_verification": explanation_verification,
                "explanation_provenance": explanation_provenance,
            }))
            .unwrap_or_else(|_| "{}".to_string()),
        ),
    });

    require_durable_run_id(ctx.run_id)?;
    let draft_id = create_run_correlated_draft(ctx, input, params).await?;

    Ok(ToolOutput {
        summary: format!("Created action draft for {reducer_name}"),
        data: json!({
            "draft_id": draft_id,
            "reducer_name": reducer_name,
            "summary": summary,
            "confidence": confidence,
            "elevated": elevated,
            "warnings": warnings,
            "explanation_verification": explanation_verification,
            "explanation_provenance": explanation_provenance,
        }),
        citations: vec![],
        row_count: Some(1),
    })
}

const NON_ELEVATED_REDUCERS: &[&str] = &["create_task"];

/// Derive draft elevation strictly on the server from the reducer name;
/// never trust model-supplied `input["elevated"]`.
///
/// Mirrors `routes::actions::ACTION_CATALOG` and
/// `spacetimedb/src/ai/action_drafts.rs`: only `create_task` is non-elevated.
/// Orders (`create_sale_order`, `create_purchase_order`), payment reversals
/// (`reverse_payment_transaction`), and any unrecognized reducer fail closed as
/// elevated so they cannot bypass dual-control or governance metadata checks.
fn is_elevated_reducer(reducer_name: &str) -> bool {
    !NON_ELEVATED_REDUCERS.contains(&reducer_name)
}

fn require_durable_run_id(run_id: u64) -> anyhow::Result<()> {
    if run_id == 0 {
        anyhow::bail!("action drafts require a durable run for exact effect identity");
    }
    Ok(())
}

/// Create the draft bound to the durable run and an input-derived request key,
/// then resolve its exact id through the private request mapping. A replay of
/// the same invocation returns the same draft instead of creating another.
async fn create_run_correlated_draft(
    ctx: &ToolContext,
    input: &Value,
    params: Value,
) -> anyhow::Result<u64> {
    // Check the read path first so a draft is never created without a way to
    // resolve its exact id.
    let reader_client = ctx.state.spend_read_stdb.as_ref().ok_or_else(|| {
        anyhow::anyhow!("AI_SPEND_READ_STDB_TOKEN is required for run-correlated action drafts")
    })?;
    let request_key = input_request_key(RequestKind::Draft, ctx.run_id, input)?;
    ai_spend::create_run_action_draft(
        &ctx.stdb,
        ctx.org_id,
        ctx.company_id,
        ctx.run_id,
        &request_key,
        params,
    )
    .await?;
    let request = SpendReader::new(reader_client)
        .draft_request(ctx.org_id, ctx.company_id, ctx.run_id, &request_key)
        .await?
        .ok_or_else(|| anyhow::anyhow!("created draft is not visible for {request_key}"))?;
    Ok(request.draft_id)
}

#[cfg(test)]
mod tests {
    use super::{is_elevated_reducer, require_durable_run_id};

    #[test]
    fn action_draft_requires_durable_run_identity() {
        let error = require_durable_run_id(0).expect_err("zero run id must fail closed");
        assert!(error
            .to_string()
            .contains("require a durable run for exact effect identity"));
        require_durable_run_id(42).expect("durable run id");
    }

    #[test]
    fn elevation_is_derived_server_side_and_fails_closed() {
        assert!(!is_elevated_reducer("create_task"));
        assert!(is_elevated_reducer("create_sale_order"));
        assert!(is_elevated_reducer("create_purchase_order"));
        assert!(is_elevated_reducer("reverse_payment_transaction"));
        assert!(is_elevated_reducer("unknown_future_reducer"));
    }
}
