use crate::accounting::journal_entries::{account_move_line, AccountMove, AccountMoveLine};
use crate::data_ops::import_tracker::{
    account_move_bundle_job_metadata, import_job, import_job_record, ImportJob,
};
use crate::types::AccountMoveState;
use spacetimedb::{ReducerContext, Table};
use std::collections::{BTreeMap, BTreeSet};

use super::historical::{
    historical_document_marker, HistoricalDocumentMarker, HistoricalDocumentMode,
    ACCOUNT_MOVE_BUNDLE_METADATA_KEY, HISTORICAL_REPLAY_EPSILON, MOVE_BALANCE_TOLERANCE,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct AccountMoveBundleMarker {
    pub(super) token: String,
    pub(super) fingerprint: Option<String>,
    pub(super) original_extra_present: bool,
    pub(super) original_extra: serde_json::Value,
}

pub(super) fn account_move_bundle_marker_present(metadata: Option<&str>) -> bool {
    serde_json::from_str::<serde_json::Value>(metadata.unwrap_or(""))
        .ok()
        .and_then(|value| {
            value
                .get("extra")?
                .get(ACCOUNT_MOVE_BUNDLE_METADATA_KEY)
                .cloned()
        })
        .is_some()
}

pub(super) fn parse_account_move_bundle_marker(
    metadata: Option<&str>,
) -> Result<AccountMoveBundleMarker, String> {
    let raw = metadata.ok_or("account move bundle metadata is missing")?;
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "account move bundle metadata must be valid JSON")?;
    let current_extra = value
        .get("extra")
        .and_then(serde_json::Value::as_object)
        .ok_or("account move bundle metadata.extra must be an object")?;
    let marker = current_extra
        .get(ACCOUNT_MOVE_BUNDLE_METADATA_KEY)
        .ok_or("account move bundle marker is missing")?;
    if marker.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("account move bundle marker version must be 1".to_string());
    }
    let token = marker
        .get("token")
        .and_then(serde_json::Value::as_str)
        .ok_or("account move bundle marker token is missing")?
        .trim();
    if token.is_empty() {
        return Err("account move bundle marker token cannot be empty".to_string());
    }
    let fingerprint = marker
        .get("fingerprint")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let original_extra_present = marker
        .get("original_extra_present")
        .and_then(serde_json::Value::as_bool)
        .ok_or("account move bundle marker original_extra_present is missing")?;
    let original_extra = marker
        .get("original_extra")
        .cloned()
        .ok_or("account move bundle marker original_extra is missing")?;
    if !original_extra_present && !original_extra.is_null() {
        return Err(
            "account move bundle marker has original_extra while original_extra_present is false"
                .to_string(),
        );
    }
    if original_extra_present
        && original_extra
            .as_object()
            .is_some_and(|extra| extra.contains_key(ACCOUNT_MOVE_BUNDLE_METADATA_KEY))
    {
        return Err("original metadata.extra contains the reserved bundle marker key".to_string());
    }
    let mut current_remainder = current_extra.clone();
    current_remainder.remove(ACCOUNT_MOVE_BUNDLE_METADATA_KEY);
    if !original_extra_present {
        if !current_remainder.is_empty() {
            return Err(
                "account move bundle metadata.extra has unexpected sibling fields".to_string(),
            );
        }
    } else if let Some(original_object) = original_extra.as_object() {
        if &current_remainder != original_object {
            return Err(
                "account move bundle metadata.extra no longer matches its restore snapshot"
                    .to_string(),
            );
        }
    } else if !current_remainder.is_empty() {
        return Err(
            "account move bundle metadata.extra has siblings for a non-object restore snapshot"
                .to_string(),
        );
    }
    Ok(AccountMoveBundleMarker {
        token: token.to_string(),
        fingerprint,
        original_extra_present,
        original_extra,
    })
}

fn account_move_bundle_marker(metadata: Option<&str>) -> Option<AccountMoveBundleMarker> {
    parse_account_move_bundle_marker(metadata).ok()
}

pub(super) fn account_move_parent_bundle_marker(
    metadata: Option<&str>,
) -> Option<AccountMoveBundleMarker> {
    let marker = account_move_bundle_marker(metadata)?;
    marker.fingerprint.as_ref()?;
    Some(marker)
}

pub(crate) fn account_move_bundle_token(metadata: Option<&str>) -> Option<String> {
    account_move_bundle_marker(metadata).map(|marker| marker.token)
}

pub(crate) fn account_move_bundle_fingerprint(metadata: Option<&str>) -> Option<String> {
    account_move_parent_bundle_marker(metadata).and_then(|marker| marker.fingerprint)
}

pub(super) fn rollback_parent_job_for_bundle(
    ctx: &ReducerContext,
    organization_id: u64,
    importer: spacetimedb::Identity,
    token: &str,
    parent_ids: &BTreeSet<u64>,
) -> Option<ImportJob> {
    let mut matches = ctx
        .db
        .import_job()
        .import_job_by_org()
        .filter(&organization_id)
        .filter(|job| {
            job.table_name == "account_move"
                && job.status == "success"
                && job.create_uid == importer
                && account_move_bundle_job_metadata(job.metadata.as_deref())
                    .is_some_and(|marker| marker.role == "parent" && marker.token == token)
        })
        .filter(|job| {
            let recorded: BTreeSet<u64> = ctx
                .db
                .import_job_record()
                .import_record_by_job()
                .filter(&job.id)
                .filter(|record| {
                    record.organization_id == organization_id && record.table_name == "account_move"
                })
                .map(|record| record.record_id)
                .collect();
            recorded == *parent_ids
        });
    let job = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    Some(job)
}

pub(super) fn account_move_parent_marker_matches(
    metadata: Option<&str>,
    token: &str,
    fingerprint: &str,
) -> bool {
    account_move_parent_bundle_marker(metadata).is_some_and(|marker| {
        marker.token == token && marker.fingerprint.as_deref() == Some(fingerprint)
    })
}

pub(super) fn consume_account_move_bundle_marker(
    metadata: Option<&str>,
) -> Result<Option<String>, String> {
    let marker = parse_account_move_bundle_marker(metadata)?;
    let mut value: serde_json::Value =
        serde_json::from_str(metadata.ok_or("account move bundle metadata is missing")?)
            .map_err(|_| "account move bundle metadata must be valid JSON")?;
    let root = value
        .as_object_mut()
        .ok_or("account move bundle metadata must be a JSON object")?;
    if marker.original_extra_present {
        root.insert("extra".to_string(), marker.original_extra);
    } else {
        root.remove("extra");
    }
    if root.is_empty() {
        Ok(None)
    } else {
        Ok(Some(value.to_string()))
    }
}

pub(super) fn marker_owned_empty_draft(
    ctx: &ReducerContext,
    move_row: &AccountMove,
    organization_id: u64,
    company_id: u64,
    token: &str,
    fingerprint: &str,
) -> bool {
    marker_owned_bundle_draft(
        ctx,
        move_row,
        organization_id,
        company_id,
        token,
        fingerprint,
    ) && ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_row.id)
        .next()
        .is_none()
}

pub(super) fn marker_owned_bundle_draft(
    ctx: &ReducerContext,
    move_row: &AccountMove,
    organization_id: u64,
    company_id: u64,
    token: &str,
    fingerprint: &str,
) -> bool {
    move_row.organization_id == organization_id
        && move_row.company_id == company_id
        && move_row.state == AccountMoveState::Draft
        && move_row.create_uid == Some(ctx.sender())
        && account_move_parent_marker_matches(move_row.metadata.as_deref(), token, fingerprint)
}

pub(super) struct StagedMoveLine<T> {
    pub(super) row_number: u32,
    pub(super) debit: f64,
    pub(super) credit: f64,
    pub(super) value: T,
}

pub(super) struct MoveLineImportPlan<T> {
    pub(super) groups: BTreeMap<u64, Vec<StagedMoveLine<T>>>,
    pub(super) invalid_move_ids: BTreeSet<u64>,
}

impl<T> Default for MoveLineImportPlan<T> {
    fn default() -> Self {
        Self {
            groups: BTreeMap::new(),
            invalid_move_ids: BTreeSet::new(),
        }
    }
}

impl<T> MoveLineImportPlan<T> {
    pub(super) fn stage(
        &mut self,
        move_id: u64,
        row_number: u32,
        debit: f64,
        credit: f64,
        value: T,
    ) {
        self.groups
            .entry(move_id)
            .or_default()
            .push(StagedMoveLine {
                row_number,
                debit,
                credit,
                value,
            });
    }

    pub(super) fn invalidate_move(&mut self, move_id: u64) {
        self.invalid_move_ids.insert(move_id);
    }
}

pub(super) fn resulting_move_totals<T>(
    existing_debit: f64,
    existing_credit: f64,
    imported_lines: &[StagedMoveLine<T>],
) -> (f64, f64) {
    imported_lines.iter().fold(
        (existing_debit, existing_credit),
        |(total_debit, total_credit), line| (total_debit + line.debit, total_credit + line.credit),
    )
}

pub(super) fn move_totals_are_balanced(total_debit: f64, total_credit: f64) -> bool {
    (total_debit - total_credit).abs() <= MOVE_BALANCE_TOLERANCE
}

pub(super) fn is_historical_residual_line(amount_residual: f64) -> bool {
    amount_residual.is_finite() && amount_residual != 0.0
}

pub(super) fn validate_historical_document_group(
    parent_move: &AccountMove,
    existing_lines: &[AccountMoveLine],
    staged_lines: &[StagedMoveLine<AccountMoveLine>],
) -> Result<(), String> {
    if !existing_lines.is_empty() {
        return Err("historical document retry requires an empty draft move".to_string());
    }
    let counterpart_lines: Vec<_> = staged_lines
        .iter()
        .filter(|line| {
            matches!(
                line.value.account_internal_type.as_deref(),
                Some("Receivable" | "receivable" | "Payable" | "payable")
            )
        })
        .collect();
    if counterpart_lines.len() != 1 {
        return Err(
            "historical document requires exactly one receivable or payable counterpart line"
                .to_string(),
        );
    }
    let residual_lines: Vec<_> = staged_lines
        .iter()
        .filter(|line| is_historical_residual_line(line.value.amount_residual))
        .collect();
    if residual_lines.len() != 1 || residual_lines[0].row_number != counterpart_lines[0].row_number
    {
        return Err(
            "historical document requires opening_residual on exactly its AR/AP counterpart line"
                .to_string(),
        );
    }
    let debit: f64 = staged_lines.iter().map(|line| line.debit).sum();
    let credit: f64 = staged_lines.iter().map(|line| line.credit).sum();
    let historical_tolerance = match historical_document_marker(parent_move.metadata.as_deref()) {
        Ok(Some(HistoricalDocumentMarker {
            mode: HistoricalDocumentMode::OriginalTotal,
            ..
        })) => HISTORICAL_REPLAY_EPSILON,
        _ => MOVE_BALANCE_TOLERANCE,
    };
    if (debit - parent_move.amount_total).abs() > historical_tolerance
        || (credit - parent_move.amount_total).abs() > historical_tolerance
    {
        return Err(
            "historical document amount_total must equal both balanced line totals".to_string(),
        );
    }
    Ok(())
}
