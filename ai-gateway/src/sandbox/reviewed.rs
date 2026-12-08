//! Release contracts shared by the trusted gateway and controller.
use std::{collections::BTreeMap, sync::LazyLock};

use anyhow::{ensure, Context, Result};
use lumiere_policy_core::tenant_privacy::ProtectedOperation;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::protocol::{is_hash, DatasetSchema};
use crate::orchestrator::security_envelope::AuthorizationGeneration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Definition {
    pub program_hash: String,
    pub artifact_name: String,
    pub schema: DatasetSchema,
    pub source_capabilities: Vec<String>,
}

pub(super) fn definition(operation: ProtectedOperation) -> Result<&'static Definition> {
    static DEFINITIONS: LazyLock<serde_json::Result<BTreeMap<ProtectedOperation, Definition>>> =
        LazyLock::new(|| {
            serde_json::from_str(include_str!(
                "../../../sandbox-controller/programs/manifest.json"
            ))
        });
    DEFINITIONS
        .as_ref()
        .ok()
        .and_then(|defs| defs.get(&operation))
        .filter(|definition| is_hash(&definition.program_hash))
        .context("reviewed sandbox program is unavailable")
}

/// Bind the native privacy revision and operation to the existing grants and placement.
pub(crate) fn scope_generation(
    grants: &AuthorizationGeneration,
    operation: ProtectedOperation,
    revision: u64,
) -> Result<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ReviewedGeneration<'a> {
        #[serde(flatten)]
        grants: &'a AuthorizationGeneration,
        computation_id: ProtectedOperation,
        privacy_revision: u64,
    }
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&ReviewedGeneration {
            grants,
            computation_id: operation,
            privacy_revision: revision,
        })?)
    ))
}

const MAX_SAFE_AMOUNT: u64 = 9_007_199_254_740_991;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "outcome", rename_all = "snake_case")]
enum Comparison {
    Winner { index: u8 },
    Tie {},
    Unavailable {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ExpenseReport {
    expense_count: u32,
    total_minor_units: i64,
    states: [ExpenseBucket; 6],
    missing_receipt_count: u32,
    hold_count: u32,
    posted_evidence_count: u32,
    missing_posting_count: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ExpenseBucket {
    state: String,
    count: u32,
    amount_minor_units: i64,
}

pub(super) fn validate_result(
    operation: ProtectedOperation,
    content: &str,
    row_count: Option<u32>,
) -> Result<()> {
    match operation {
        ProtectedOperation::ProductDiscountComparisonV1 => {
            let comparison: Comparison = serde_json::from_str(content)
                .map_err(|_| anyhow::anyhow!("invalid sandbox comparison projection"))?;
            if let Comparison::Winner { index } = comparison {
                ensure!(
                    u32::from(index) < row_count.unwrap_or(8).min(8),
                    "invalid sandbox winner index"
                );
            }
        }
        ProtectedOperation::ExpensePostingReviewV1 => {
            let report: ExpenseReport = serde_json::from_str(content)
                .map_err(|_| anyhow::anyhow!("invalid sandbox expense projection"))?;
            ensure!(
                report.expense_count <= 1000
                    && row_count.is_none_or(|count| count == report.expense_count)
                    && [
                        report.missing_receipt_count,
                        report.hold_count,
                        report.posted_evidence_count,
                        report.missing_posting_count
                    ]
                    .into_iter()
                    .all(|count| count <= report.expense_count)
                    && report.total_minor_units.unsigned_abs() <= MAX_SAFE_AMOUNT,
                "invalid sandbox expense totals"
            );
            for (bucket, name) in report.states.iter().zip([
                "draft",
                "submitted",
                "approved",
                "posted",
                "done",
                "refused",
            ]) {
                ensure!(
                    bucket.state == name
                        && bucket.count <= report.expense_count
                        && bucket.amount_minor_units.unsigned_abs() <= MAX_SAFE_AMOUNT
                        && (bucket.count > 0 || bucket.amount_minor_units == 0),
                    "invalid sandbox expense bucket"
                );
            }
            ensure!(
                report.states.iter().map(|bucket| bucket.count).sum::<u32>()
                    == report.expense_count
                    && report
                        .states
                        .iter()
                        .map(|bucket| i128::from(bucket.amount_minor_units))
                        .sum::<i128>()
                        == i128::from(report.total_minor_units)
                    && report.missing_posting_count
                        <= report.states[3].count + report.states[4].count
                    && report.posted_evidence_count + report.missing_posting_count
                        <= report.expense_count,
                "inconsistent sandbox expense totals"
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generation_matches_controller_wire_order_and_binds_the_policy_revision() {
        let generation = AuthorizationGeneration::new(3, "policy-2", "grants-1").unwrap();
        let operation = ProtectedOperation::ProductDiscountComparisonV1;
        let expected = "741b013d24cf76ae780a537f83709089e284724a3a73415e1ad9758468878eb8";
        assert_eq!(
            scope_generation(&generation, operation, 7).unwrap(),
            expected
        );
        assert_ne!(
            scope_generation(&generation, operation, 8).unwrap(),
            expected
        );
    }
}
