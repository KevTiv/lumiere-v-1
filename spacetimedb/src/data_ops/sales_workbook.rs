//! A connected workbook is replayed through its sealed tracked-import receipts.
//! The durable job retains digests and native order identities; original workbook
//! bytes, raw keys and reviewed values stay with the managed source.

mod fields;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use spacetimedb::{ReducerContext, Table};

use super::import_tracker::{
    begin_import_job, finish_import_job, import_job, record_import_created_id,
};
use crate::core::business_changes::{capture_private_business_audit, native_row_snapshot};
use crate::core::permissions::{build_policy_snapshot_row, ensure_resource_fields_writable};
use crate::core::persistence::{organization_commit, RowChange};
use crate::forms::{
    record_creation::import_fields::{persist_sales_import_fields, sales_import_fields},
    RecordCustomFieldEntry, RecordCustomFieldValue,
};
use crate::helpers::{check_permission, AuditLogParams};
use crate::sales::sales_core::{sale_order, SaleOrder};
use crate::types::SaleState;

pub(crate) const PAYLOAD_PREFIX: &str = "LUMIERE_SALES_WORKBOOK_V1\n";
pub(crate) const RECEIPT_KEY: &str = "connected_workbook";
const MAX_ROWS: usize = 500;
const MAX_CHANGES: usize = 10_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Revision {
    workbook_id: String,
    request_id: String,
    source_version: String,
    expected_revision: u64,
    rows: Vec<SourceRow>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SourceRow {
    key: String,
    source_row: u32,
    worksheet: Option<String>,
    values: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    order_id: String,
    field_digests: BTreeMap<String, String>,
    source_version: String,
    source_row: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RowReceipt {
    key_digest: String,
    order_id: String,
    status: String,
    source_row: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    workbook_id: String,
    source_version: String,
    revision: u64,
    field_keys: Vec<String>,
    bindings: BTreeMap<String, Binding>,
    rows: Vec<RowReceipt>,
    missing_key_digests: Vec<String>,
}

struct Plan {
    key_digest: String,
    source_row: u32,
    order: SaleOrder,
    desired: BTreeMap<String, Value>,
    field_digests: BTreeMap<String, String>,
    existing: Option<Existing>,
}

struct Existing {
    order: SaleOrder,
    custom: BTreeMap<String, RecordCustomFieldValue>,
    changes: Vec<String>,
}

fn hash(text: &str) -> String {
    hex::encode(Sha256::digest(text))
}

fn key_digest(workbook_id: &str, key: &str) -> String {
    hash(&format!("sales-workbook-key-v1\n{workbook_id}\n{key}"))
}

fn field_digest(row_digest: &str, key: &str, value: &Value) -> String {
    hash(&format!(
        "sales-workbook-field-v1\n{row_digest}\n{key}\n{value}"
    ))
}

pub(super) fn commit_correlation(job_id: u64, receipt: &Value) -> String {
    format!("tracked-workbook:{job_id}:{}", hash(&receipt.to_string()))
}

fn source_version(text: &str) -> Result<(u64, u64), String> {
    let mut parts = text.split(':');
    let (Some(document), Some(version), Some(digest), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("invalid workbook source version".into());
    };
    let parse_id = |id: &str| {
        id.parse::<u64>()
            .ok()
            .filter(|value| value.to_string() == id)
            .ok_or("invalid workbook source ID")
    };
    let (document, version) = (parse_id(document)?, parse_id(version)?);
    if (document == 0) != (version == 0)
        || digest.len() != 64
        || !digest
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err("invalid workbook source version".into());
    }
    Ok((document, version))
}

pub(super) fn require_admin(ctx: &ReducerContext, organization_id: u64) -> Result<(), String> {
    let policy = build_policy_snapshot_row(ctx, organization_id, ctx.sender())?;
    if !policy
        .role_permissions
        .iter()
        .any(|permission| permission == "*:*")
        || !policy.field_permissions.is_empty()
        || policy
            .org_permission_grants
            .iter()
            .any(|grant| grant.effect == "deny")
    {
        return Err(
            "connected workbook apply requires an unrestricted organization administrator".into(),
        );
    }
    Ok(())
}

fn latest_receipt(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    workbook_id: &str,
) -> Result<Option<Receipt>, String> {
    // Older binaries admitted arbitrary assistant annotations on a job. Its
    // metadata alone cannot prove that the workbook owner sealed this binding.
    let commitments: BTreeMap<_, _> = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&organization_id)
        .filter(|commit| commit.operation_id == "erp.import_csv_tracked")
        .filter_map(|commit| {
            let rest = commit.correlation_id.strip_prefix("tracked-workbook:")?;
            let (job, _) = rest.split_once(':')?;
            Some((
                job.parse::<u64>().ok()?,
                (commit.correlation_id, commit.actor_identity),
            ))
        })
        .collect();
    let mut latest: Option<Receipt> = None;
    for job in ctx
        .db
        .import_job()
        .import_job_by_org()
        .filter(&organization_id)
    {
        if job.table_name != "sale_order" || job.status != "success" || job.completed_at.is_none() {
            continue;
        }
        let Some((correlation, actor)) = commitments.get(&job.id) else {
            continue;
        };
        let Some(metadata) = job
            .metadata
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        else {
            continue;
        };
        let receipt = &metadata[RECEIPT_KEY];
        if metadata["correlation_version"].as_u64() != Some(1)
            || metadata["company_id"].as_u64() != Some(company_id)
            || receipt["workbookId"].as_str() != Some(workbook_id)
        {
            continue;
        }
        if *correlation != commit_correlation(job.id, receipt) || *actor != job.create_uid {
            return Err("native workbook receipt failed its commitment check".into());
        }
        let candidate: Receipt = serde_json::from_value(receipt.clone())
            .map_err(|_| "invalid native workbook receipt")?;
        if let Some(previous) = &latest {
            if candidate.revision < previous.revision {
                continue;
            }
            if candidate.revision == previous.revision {
                return Err("ambiguous native workbook revision".into());
            }
        }
        latest = Some(candidate);
    }
    Ok(latest)
}

fn plan_changes(
    field_digests: &BTreeMap<String, String>,
    baseline: &BTreeMap<String, String>,
    current: &BTreeMap<String, String>,
) -> Result<Vec<String>, String> {
    let mut changes = Vec::new();
    for (field, incoming) in field_digests {
        let accepted = baseline
            .get(field)
            .ok_or("workbook field mapping changed")?;
        if incoming == accepted {
            continue;
        }
        let erp = current
            .get(field)
            .ok_or("workbook field has no current ERP value")?;
        // A change already present in the ERP can become the agreed baseline
        // even when that field is owned by a different native Sales operation.
        if erp == incoming {
            continue;
        }
        if !fields::update_allowed(field) || erp != accepted {
            return Err(format!(
                "workbook revision conflicts with ERP field {field}"
            ));
        }
        changes.push(field.clone());
    }
    Ok(changes)
}

fn plan_existing(
    ctx: &ReducerContext,
    scope: (u64, u64),
    digest: &str,
    binding: &Binding,
    field_keys: &BTreeSet<String>,
    desired: &BTreeMap<String, String>,
) -> Result<Existing, String> {
    let id = binding
        .order_id
        .parse()
        .map_err(|_| "invalid bound Sales order identity")?;
    let order = ctx
        .db
        .sale_order()
        .id()
        .find(&id)
        .ok_or("bound Sales order is unavailable")?;
    if (order.organization_id, order.company_id) != scope {
        return Err("bound Sales order scope mismatch".into());
    }
    let custom = fields::current_custom_fields(ctx, &order, field_keys)?;
    let current = field_keys
        .iter()
        .map(|key| {
            let value = match custom.get(key) {
                Some(row) => serde_json::from_str(&row.value_json)
                    .map_err(|_| "invalid stored Sales custom field")?,
                None => fields::canonical_field(&order, key),
            };
            Ok((key.clone(), field_digest(digest, key, &value)))
        })
        .collect::<Result<_, String>>()?;
    let changes = plan_changes(desired, &binding.field_digests, &current)?;
    if !changes.is_empty()
        && (order.state != SaleState::Draft
            || order.is_locked
            || !order.invoice_ids.is_empty()
            || !order.picking_ids.is_empty()
            || (!order.order_line.is_empty() && changes.iter().any(|key| key == "date_order")))
    {
        return Err("bound Sales order is not an eligible draft for this change".into());
    }
    Ok(Existing {
        order,
        custom,
        changes,
    })
}

pub(super) fn apply(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    request_id: &str,
    payload: &str,
) -> Result<Vec<RowChange>, String> {
    if payload.len() > 2_000_000 {
        return Err("workbook revision exceeds the native payload limit".into());
    }
    let revision: Revision =
        serde_json::from_str(payload).map_err(|_| "invalid workbook revision payload")?;
    if revision.request_id != request_id
        || revision.workbook_id.is_empty()
        || revision.workbook_id.len() > 128
        || !revision
            .workbook_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        || revision.rows.is_empty()
        || revision.rows.len() > MAX_ROWS
    {
        return Err("invalid workbook identity, request, or row count".into());
    }
    let (source_document, source_revision) = source_version(&revision.source_version)?;
    let previous = latest_receipt(ctx, organization_id, company_id, &revision.workbook_id)?;
    if previous.as_ref().map_or(0, |row| row.revision) != revision.expected_revision {
        return Err("workbook baseline changed; review its latest revision".into());
    }
    let headers: Vec<_> = revision.rows[0].values.keys().cloned().collect();
    if !headers.iter().any(|field| field == "partner_id")
        || headers.iter().any(|key| !fields::allowed(key))
    {
        return Err("workbook fields must include partner_id and supported Sales fields".into());
    }
    let policy = build_policy_snapshot_row(ctx, organization_id, ctx.sender())?;
    ensure_resource_fields_writable(
        ctx,
        organization_id,
        ctx.sender(),
        policy.role_id,
        &policy.role_name,
        false,
        "sale_order",
        &headers,
    )?;
    if let Some(previous) = &previous {
        let (previous_doc, previous_version) = source_version(&previous.source_version)?;
        if previous.field_keys != headers
            || previous_doc != source_document
            || (source_document != 0 && source_revision < previous_version)
            || (source_document != 0
                && source_revision == previous_version
                && previous.source_version != revision.source_version)
        {
            return Err("workbook source identity or field mapping changed".into());
        }
    }
    let matrices: Vec<Vec<String>> = revision
        .rows
        .iter()
        .map(|row| {
            if row.values.keys().ne(headers.iter()) {
                return Err("workbook rows do not share the approved field mapping");
            }
            Ok(row.values.values().cloned().collect())
        })
        .collect::<Result<_, _>>()?;
    lumiere_file_inspection::inspect_matrix(&headers, &matrices)
        .map_err(|error| error.to_string())?;
    let custom_fields = sales_import_fields(ctx, organization_id, &headers)?;
    if revision.rows.len() > (MAX_CHANGES - 2) / (4 + custom_fields.len()) {
        return Err("workbook revision has too many rows and custom fields for one commit".into());
    }
    let field_keys: BTreeSet<_> = headers.iter().cloned().collect();
    let scope = (organization_id, company_id);
    let mut seen = BTreeSet::new();
    let mut plans = Vec::with_capacity(revision.rows.len());
    for (row, input) in revision.rows.iter().zip(&matrices) {
        let raw_key = row.key.trim();
        if raw_key.is_empty()
            || raw_key.len() > 128
            || raw_key.chars().any(char::is_control)
            || !(2..=1_048_576).contains(&row.source_row)
            || row.worksheet.as_ref().is_some_and(|sheet| {
                sheet.is_empty()
                    || sheet.chars().count() > 31
                    || sheet.chars().any(char::is_control)
            })
        {
            return Err(format!(
                "invalid stable key or source coordinates at row {}",
                row.source_row
            ));
        }
        let digest = key_digest(&revision.workbook_id, raw_key);
        if !seen.insert(digest.clone()) {
            return Err(format!(
                "duplicate stable workbook key at row {}",
                row.source_row
            ));
        }
        let order = fields::candidate_order(ctx, organization_id, company_id, &headers, input)
            .map_err(|error| format!("workbook row {}: {error}", row.source_row))?;
        let mut desired: BTreeMap<_, _> = headers
            .iter()
            .map(|key| (key.clone(), fields::canonical_field(&order, key)))
            .collect();
        for field in &custom_fields {
            if let Some(entry) = field
                .parse_row(input)
                .map_err(|error| format!("workbook row {}: {error}", row.source_row))?
            {
                let value = serde_json::from_str(&entry.value_json)
                    .map_err(|_| "invalid validated workbook field value")?;
                desired.insert(entry.field_key, value);
            }
        }
        let field_digests = desired
            .iter()
            .map(|(key, value)| (key.clone(), field_digest(&digest, key, value)))
            .collect();
        let existing = match previous
            .as_ref()
            .and_then(|receipt| receipt.bindings.get(&digest))
        {
            Some(binding) => Some(
                plan_existing(ctx, scope, &digest, binding, &field_keys, &field_digests)
                    .map_err(|error| format!("workbook row {}: {error}", row.source_row))?,
            ),
            None => {
                fields::validate_new_order(ctx, &order)
                    .map_err(|error| format!("workbook row {}: {error}", row.source_row))?;
                None
            }
        };
        plans.push(Plan {
            key_digest: digest,
            source_row: row.source_row,
            order,
            desired,
            field_digests,
            existing,
        });
    }

    if plans.iter().any(|plan| {
        plan.existing
            .as_ref()
            .is_some_and(|row| !row.changes.is_empty())
    }) {
        check_permission(ctx, organization_id, "sale_order", "write")?;
    }
    if let Some(previous) = &previous {
        if previous.source_version == revision.source_version
            && (previous.rows.len() != plans.len()
                || plans.iter().any(|plan| {
                    !previous.rows.iter().any(|row| {
                        row.key_digest == plan.key_digest && row.source_row == plan.source_row
                    }) || previous
                        .bindings
                        .get(&plan.key_digest)
                        .is_none_or(|binding| binding.field_digests != plan.field_digests)
                }))
        {
            return Err(
                "an existing workbook source version cannot change its approved rows".into(),
            );
        }
    }
    let mut bindings = previous.map(|receipt| receipt.bindings).unwrap_or_default();
    let missing_key_digests: Vec<_> = bindings
        .keys()
        .filter(|key| !seen.contains(*key))
        .cloned()
        .collect();
    if missing_key_digests.len() + plans.len() > MAX_ROWS {
        return Err("connected workbook exceeded its bound order limit".into());
    }
    let field_size = headers
        .iter()
        .map(|field| field.len() * 2 + 72)
        .sum::<usize>();
    let estimated_size = (missing_key_digests.len() + plans.len()) * (field_size + 512);
    if estimated_size > 1_000_000 {
        return Err("connected workbook exceeds its durable receipt size limit".into());
    }
    let receipt_revision = revision
        .expected_revision
        .checked_add(1)
        .ok_or("workbook revision overflow")?;
    let mut job = begin_import_job(ctx, organization_id, "sale_order", None, plans.len() as u32);
    let mut receipts = Vec::with_capacity(plans.len());
    let mut changes = Vec::new();
    for plan in plans {
        let (order, status) = match plan.existing {
            None => {
                let order = ctx.db.sale_order().insert(plan.order);
                let custom_entries: Vec<_> = plan
                    .desired
                    .iter()
                    .filter(|(key, value)| key.starts_with("custom:") && !value.is_null())
                    .map(|(field_key, value)| RecordCustomFieldEntry {
                        field_key: field_key.clone(),
                        value_json: value.to_string(),
                    })
                    .collect();
                persist_sales_import_fields(
                    ctx,
                    organization_id,
                    company_id,
                    order.id,
                    &custom_entries,
                );
                record_import_created_id(ctx, job.id, "sale_order", order.id, plan.source_row)?;
                (order, "created")
            }
            Some(existing) if existing.changes.is_empty() => (existing.order, "unchanged"),
            Some(existing) => {
                let standard_changed = existing
                    .changes
                    .iter()
                    .any(|key| !key.starts_with("custom:"));
                let before = standard_changed
                    .then(|| native_row_snapshot(&existing.order))
                    .transpose()?;
                let mut order = existing.order;
                fields::update_standard_fields(&mut order, &plan.order, &existing.changes);
                order.write_uid = ctx.sender();
                order.write_date = ctx.timestamp;
                let order = ctx.db.sale_order().id().update(order);
                changes.push(RowChange::upsert_stdb_row(
                    "sale_order",
                    json!({"id": order.id}),
                    &order,
                )?);
                fields::write_custom_fields(
                    ctx,
                    &order,
                    &plan.desired,
                    existing.custom,
                    &existing.changes,
                    &mut changes,
                )?;
                changes.extend(capture_private_business_audit(
                    ctx,
                    organization_id,
                    "import_csv_tracked",
                    AuditLogParams {
                        company_id: Some(company_id),
                        table_name: "sale_order",
                        record_id: order.id,
                        action: "UPDATE",
                        old_values: before,
                        new_values: standard_changed
                            .then(|| native_row_snapshot(&order))
                            .transpose()?,
                        changed_fields: existing.changes,
                        metadata: Some(
                            json!({
                                "import_job_id": job.id.to_string(),
                                "workbook_revision": receipt_revision,
                                "import_row": plan.source_row
                            })
                            .to_string(),
                        ),
                    },
                )?);
                (order, "updated")
            }
        };
        let order_id = order.id.to_string();
        bindings.insert(
            plan.key_digest.clone(),
            Binding {
                order_id: order_id.clone(),
                field_digests: plan.field_digests,
                source_version: revision.source_version.clone(),
                source_row: plan.source_row,
            },
        );
        receipts.push(RowReceipt {
            key_digest: plan.key_digest,
            order_id,
            status: status.into(),
            source_row: plan.source_row,
        });
    }
    job.metadata = Some(
        json!({(RECEIPT_KEY): Receipt {
            workbook_id: revision.workbook_id,
            source_version: revision.source_version,
            revision: receipt_revision,
            field_keys: headers,
            bindings,
            rows: receipts,
            missing_key_digests,
        }})
        .to_string(),
    );
    let processed = job.total_rows;
    finish_import_job(ctx, job, processed, 0);
    Ok(changes)
}
