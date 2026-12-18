//! Pure rule interchange. No tenant reads, browser, signatures or mutations.
use super::registry::AgentTool;
use super::types::{ToolContext, ToolOutput};
use anyhow::{anyhow, Result};
use async_trait::async_trait;
use lumiere_policy_core::formality_rules::{decode, strict, window, Bindings};
use serde::Deserialize;
use serde_json::{json, Value};

pub(super) struct FormalityPreview;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    // Strings preserve duplicate keys until the shared strict decoder runs.
    configuration: String,
    #[serde(default)]
    simulation: Option<String>,
}

fn preview(input: &Value) -> Result<ToolOutput> {
    let input: Input = serde_json::from_value(input.clone())?;
    let pack = decode(&input.configuration).map_err(|e| anyhow!(e))?;
    let b: Bindings =
        strict(input.simulation.as_deref().unwrap_or("{}")).map_err(|e| anyhow!(e))?;
    if !b.roles.is_empty() || !b.sources.is_empty() || !b.workflows.is_empty() {
        anyhow::bail!("Bind local identities, workflows and document versions in the ERP editor")
    }
    let plans = pack
        .rules
        .iter()
        .map(|rule| {
            window(&pack, &b, rule, 0, None)
                .map(|w| w.plan)
                .map_err(|e| anyhow!(e))
        })
        .collect::<Result<Vec<_>>>()?;
    let count = plans.iter().map(|p| p.dates.len()).sum::<usize>();
    Ok(ToolOutput {
        summary: "Draft preview only. Rebind local references and obtain independent review in Formalities.".into(),
        data: json!({
            "configuration": serde_json::to_string(&pack)?,
            "plans": plans
        }),
        citations: vec![],
        row_count: Some(count as u32),
    })
}

#[async_trait]
impl AgentTool for FormalityPreview {
    fn name(&self) -> &'static str {
        "formality_preview"
    }
    fn required_action(&self) -> &'static str {
        "skill_run"
    }
    async fn execute(&self, ctx: &ToolContext, input: &Value) -> Result<ToolOutput> {
        if ctx.org_id == 0 || ctx.company_id == 0 || ctx.actor.is_none() {
            anyhow::bail!("Company session required")
        }
        preview(input)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn editor_harness_round_trip_strips_authority_and_requests_missing_facts() {
        let template = include_str!("../../../docs/schemas/formality-example.json");
        let mut raw: Value = serde_json::from_str(template).unwrap();
        raw["grants"] = json!(["admin"]);
        raw["approvals"] = json!(["yes"]);
        let result = preview(&json!({"configuration":raw.to_string()})).unwrap();
        let exported = result.data["configuration"].as_str().unwrap();
        assert_eq!(decode(exported).unwrap(), decode(template).unwrap());
        assert!(!exported.contains("grants") && !exported.contains("approvals"));
        assert_eq!(
            result.data["plans"][1]["blockers"][0],
            "Fact required: agreement.termEnd"
        );
        assert!(preview(
            &json!({"configuration":template,"simulation":r#"{"roles":{"owner":"alias"}}"#})
        )
        .is_err());
    }
}
