//! Built-in red action-draft skill manifests for the harness bridge.
//!
//! These are **adapters** around reducers already exposed through the legacy
//! action-draft allowlist. They do not introduce new execution authority; they
//! force the red skill through the human-approval action-draft flow.

use serde_json::Value;

use super::entity_registry::{is_sale_order_state, SALE_ORDER_STATE_READ_ONLY};
use super::manifest::{
    Capability, ExecutionLimits, PrivacyPolicy, ReviewMetadata, ReviewStatus, RiskClass,
    SkillManifest, SkillVersionRef,
};

pub const CREATE_SALE_ORDER_DRAFT_SKILL_KEY: &str = "create_sale_order_draft";
pub const CREATE_SALE_ORDER_DRAFT_VERSION: u32 = 1;
pub const CREATE_SALE_ORDER_DRAFT_OUTPUT_TYPE: &str = "action_draft.create_sale_order.v1";
pub(crate) const CREATE_SALE_ORDER: &str = "create_sale_order";

/// Check the raw input before any sanitizer can silently drop a requested state.
/// The reducer still owns record visibility, company membership and execution.
pub(crate) fn validate_draft_selection(reducer: &str, input: &Value) -> Result<(), String> {
    if reducer != CREATE_SALE_ORDER {
        return Ok(());
    }
    let params = input.as_object().ok_or("expected sales order fields")?;
    if params.keys().any(|key| is_sale_order_state(key)) {
        return Err(SALE_ORDER_STATE_READ_ONLY.into());
    }
    let selected = |id: &Value| id.as_u64().is_some_and(|id| id > 0);
    if !params.get("partner_id").is_some_and(selected)
        || ["partner_invoice_id", "partner_shipping_id"]
            .iter()
            .any(|key| params.get(*key).is_some_and(|id| !selected(id)))
    {
        return Err("Select a customer by record ID before proposing a sales order.".into());
    }
    if let Some(lines) = params.get("order_lines") {
        let lines = lines
            .as_array()
            .ok_or("expected a list of sales order lines")?;
        for line in lines {
            let line = line.as_object().ok_or("expected sales order line fields")?;
            if line.keys().any(|key| is_sale_order_state(key)) {
                return Err(SALE_ORDER_STATE_READ_ONLY.into());
            }
            if !line.get("product_id").is_some_and(selected)
                || line
                    .get("product_variant_id")
                    .is_some_and(|id| !selected(id))
            {
                return Err("Select a product by record ID for each sales order line.".into());
            }
        }
    }
    Ok(())
}

pub fn create_sale_order_draft_manifest() -> SkillManifest {
    SkillManifest {
        skill: SkillVersionRef::new(
            CREATE_SALE_ORDER_DRAFT_SKILL_KEY,
            CREATE_SALE_ORDER_DRAFT_VERSION,
        ),
        review: ReviewMetadata {
            status: ReviewStatus::Promoted,
            reviewed_by: "phase1-action-draft-bridge".to_string(),
            reviewed_at: "2026-07-10T00:00:00Z".to_string(),
        },
        risk: RiskClass::Red,
        named_resources: vec![],
        allowed_tools: vec![CREATE_SALE_ORDER.to_string()],
        allowed_capabilities: vec![Capability::ActionDraft],
        output_type: CREATE_SALE_ORDER_DRAFT_OUTPUT_TYPE.to_string(),
        limits: ExecutionLimits {
            max_rows: 0,
            max_steps: 1,
            max_tool_calls: 1,
        },
        privacy: PrivacyPolicy::new([] as [&str; 0]),
    }
}
