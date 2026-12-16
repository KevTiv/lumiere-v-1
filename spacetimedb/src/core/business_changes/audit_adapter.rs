//! Incremental trusted capture for existing native audit producers.
//!
//! Audit producers have different payload completeness. Only known scalar values
//! become comparisons; an UPDATE missing its original value remains summary-only.
//! The raw audit reducer and the low-level returning writer never enter this path.

use std::collections::BTreeSet;

use lumiere_policy_core::business_history::{activity_field_allowed, activity_summary_allowed};
use serde_json::{Map, Value};
use spacetimedb::{ReducerContext, Table};

use super::{
    business_change, fingerprint, organization_business_change, BusinessChange,
    OrganizationBusinessChange, BUSINESS_CHANGE_SCHEMA_VERSION,
};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{write_audit_log_v2_returning, AuditLogParams};

const MAX_FIELDS: usize = 64;
const MAX_BYTES: usize = 65_536;

struct AuditEvidence {
    before: Value,
    after: Value,
    deltas: Value,
    coverage: &'static str,
    unchanged: bool,
}

fn scalar(value: &Value) -> Option<Value> {
    match value {
        Value::Null | Value::String(_) => Some(value.clone()),
        Value::Bool(_) | Value::Number(_) => Some(Value::String(value.to_string())),
        // A compound object is not an authorized field-level comparison. In
        // particular, nested metadata must not be disclosed as one text field.
        Value::Array(_) | Value::Object(_) => None,
    }
}

fn material_field(field: &str) -> bool {
    !field.is_empty()
        && field.len() <= 128
        && field
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        && ![
            "metadata",
            "credentials",
            "purge_intent",
            "password",
            "password_hash",
            "secret",
            "token",
            "api_key",
            "access_token",
            "refresh_token",
            "private_key",
            "storage_key",
            "integration_keys",
            "create_uid",
            "create_date",
            "write_uid",
            "write_date",
            "created_at",
            "updated_at",
        ]
        .contains(&field)
        && !field.ends_with("_secret")
        && !field.ends_with("_token")
        && !field.ends_with("_password")
        && !field.ends_with("_api_key")
}

fn object(raw: Option<&str>) -> Option<Map<String, Value>> {
    let raw = raw?;
    if raw.len() > MAX_BYTES {
        return None;
    }
    serde_json::from_str::<Value>(raw)
        .ok()?
        .as_object()
        .cloned()
}

fn evidence(params: &AuditLogParams) -> AuditEvidence {
    evidence_from(
        params,
        params.old_values.as_deref(),
        params.new_values.as_deref(),
    )
}

fn evidence_from(
    params: &AuditLogParams,
    old_raw: Option<&str>,
    new_raw: Option<&str>,
) -> AuditEvidence {
    let old = object(old_raw);
    let new = object(new_raw);
    let fields: BTreeSet<_> = old
        .iter()
        .flat_map(|v| v.keys())
        .chain(new.iter().flat_map(|v| v.keys()))
        .filter(|field| material_field(field) && activity_field_allowed(params.table_name, field))
        .collect();
    let mut before = Map::new();
    let mut after = Map::new();
    let mut deltas = Vec::new();
    let mut omitted = false;
    let mut ordered_fields = fields.iter().collect::<Vec<_>>();
    ordered_fields.sort_by_key(|field| {
        old.as_ref().and_then(|row| row.get(**field))
            == new.as_ref().and_then(|row| row.get(**field))
    });
    let action = params.action.to_ascii_uppercase();
    for field in ordered_fields.into_iter().take(MAX_FIELDS) {
        let old_value = old.as_ref().and_then(|v| v.get(*field));
        let new_value = new.as_ref().and_then(|v| v.get(*field));
        let pair = match action.as_str() {
            "CREATE" if old_raw.is_none() => new_value.and_then(scalar).map(|v| (Value::Null, v)),
            "DELETE" if new_raw.is_none() => old_value.and_then(scalar).map(|v| (v, Value::Null)),
            _ => old_value.and_then(scalar).zip(new_value.and_then(scalar)),
        };
        let Some((old_value, new_value)) = pair else {
            if old_value != new_value {
                omitted = true;
            }
            continue;
        };
        before.insert((*field).clone(), old_value.clone());
        after.insert((*field).clone(), new_value.clone());
        if old_value != new_value {
            deltas.push(serde_json::json!({"field":field,"before":old_value,"after":new_value}));
        }
    }
    let deltas = Value::Array(deltas);
    if deltas.to_string().len() > MAX_BYTES {
        return AuditEvidence {
            before: serde_json::json!({}),
            after: serde_json::json!({}),
            deltas: serde_json::json!([]),
            coverage: "summary-only",
            unchanged: false,
        };
    }
    let complete_fields = !omitted
        && fields.len() <= MAX_FIELDS
        && params
            .changed_fields
            .iter()
            .all(|field| before.contains_key(field));
    let coverage = if before.is_empty() {
        "summary-only"
    } else if complete_fields {
        "captured-audit-fields"
    } else {
        "partial-audit-fields"
    };
    let unchanged = matches!(action.as_str(), "UPDATE" | "WRITE")
        && old.is_some()
        && (old == new || (before == after && complete_fields))
        && !before.is_empty();
    AuditEvidence {
        before: Value::Object(before),
        after: Value::Object(after),
        deltas,
        coverage,
        unchanged,
    }
}

/// The public audit and private comparison can have different projections.
/// Keep the legacy payload intact even for consumers that expect non-JSON text.
pub(crate) struct BusinessAudit {
    legacy: AuditLogParams,
    comparison: Option<AuditEvidence>,
}

impl From<AuditLogParams> for BusinessAudit {
    fn from(legacy: AuditLogParams) -> Self {
        Self {
            legacy,
            comparison: None,
        }
    }
}

impl AuditLogParams {
    pub(crate) fn with_private_changes(self, before: String, after: String) -> BusinessAudit {
        let mut comparison = evidence_from(&self, Some(&before), Some(&after));
        // A projection can omit a real edit (e.g. article body, note or raw
        // template). Equal projected values alone do not prove a no-op in
        // that case. Preserve the previous summary behavior without copying
        // any omitted values or names into private history.
        if comparison.unchanged
            && self
                .changed_fields
                .iter()
                .any(|field| comparison.before.get(field).is_none())
        {
            comparison.unchanged = evidence(&self).unchanged;
        }
        BusinessAudit {
            legacy: self,
            comparison: Some(comparison),
        }
    }
}

/// Project only producer-selected columns. Field names are checked against the
/// actual row type. Do not serialize a whole record, a request patch or a map
/// of values supplied by the caller.
macro_rules! history_fields {
    ($row:expr, $($field:ident),+ $(,)?) => {{
        let source = &$row;
        let mut selected = serde_json::Map::new();
        $(
            $crate::core::business_changes::select_native_field(
                &mut selected, stringify!($field), &source.$field,
            );
        )+
        serde_json::Value::Object(selected).to_string()
    }};
}
pub(crate) use history_fields;

pub(crate) fn select_native_field<T: spacetimedb_sats::Serialize>(
    fields: &mut Map<String, Value>,
    name: &'static str,
    value: &T,
) {
    if !material_field(name) {
        return;
    }
    let Ok(value) = serde_json::to_value(spacetimedb_sats::serde::SerdeWrapper::from_ref(value))
    else {
        return;
    };
    if let Some(value) = native_scalar(name, value) {
        fields.insert(name.into(), value);
    }
}

// Decode only known, exactly shaped SATS values from the typed projection.
// A raw audit object is never interpreted as an option or an enum. An explicit
// None is a known clear; missing, nested and nonfinite values remain unknown.
fn native_scalar(field: &str, value: Value) -> Option<Value> {
    let value = match value {
        Value::Object(mut object) if object.len() == 1 && object.contains_key("some") => {
            object.remove("some")?
        }
        Value::Object(object)
            if object.len() == 1
                && object
                    .get("none")
                    .is_some_and(|v| v.as_array().is_some_and(Vec::is_empty)) =>
        {
            return Some(Value::Null)
        }
        value => value,
    };
    match value {
        Value::Object(object) if object.len() == 1 => {
            let (key, value) = object.into_iter().next()?;
            if key == "__timestamp_micros_since_unix_epoch__" {
                let timestamp =
                    spacetimedb::Timestamp::from_micros_since_unix_epoch(value.as_i64()?);
                return timestamp.to_rfc3339().ok().map(Value::String);
            }
            // SATS unit variants encode e.g. Draft as {"Draft":[]}.
            (matches!(
                field,
                "state"
                    | "line_kind"
                    | "payment_mode"
                    | "internal_type"
                    | "internal_group"
                    | "widget_type"
            ) && key != "none"
                && key != "some"
                && value.as_array().is_some_and(Vec::is_empty))
            .then_some(Value::String(key))
        }
        Value::Bool(_) | Value::Number(_) | Value::String(_) => Some(value),
        _ => None,
    }
}

/// Record native audit and its bounded private evidence in the same transaction.
///
/// `operation` is supplied by the native producer, never by a caller payload.
/// This adapter preserves legacy audit payloads while adding private history.
/// Organization-wide producers use a separate private relation with explicit
/// ownership; a company identifier is never fabricated for shared records.
pub(crate) fn write_business_audit(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    params: impl Into<BusinessAudit>,
) -> Result<(), String> {
    write_business_audit_inner(ctx, organization_id, operation, params, false)
}

/// Serialize an actual native row through its generated SATS type contract.
pub(crate) fn native_row_snapshot<T: spacetimedb_sats::Serialize + ?Sized>(
    row: &T,
) -> Result<String, String> {
    let mut snapshot = serde_json::to_value(spacetimedb_sats::serde::SerdeWrapper::from_ref(row))
        .map_err(|error| format!("serialize native history snapshot: {error}"))?;
    if let Some(fields) = snapshot.as_object_mut() {
        fields.retain(|field, _| material_field(field));
    }
    Ok(snapshot.to_string())
}

/// Capture new material values privately while keeping the public audit a summary.
pub(crate) fn write_private_business_audit(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    params: AuditLogParams,
) -> Result<(), String> {
    write_business_audit_inner(ctx, organization_id, operation, params, true)
}

/// Capture into the caller's existing complete organization outcome.
pub(crate) fn capture_business_audit(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    params: impl Into<BusinessAudit>,
) -> Result<Vec<RowChange>, String> {
    let BusinessAudit { legacy, comparison } = params.into();
    capture_business_audit_inner(ctx, organization_id, operation, legacy, false, comparison)
}

pub(crate) fn capture_private_business_audit(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    params: AuditLogParams,
) -> Result<Vec<RowChange>, String> {
    let comparison = if params.table_name == "document_version"
        && matches!(
            operation,
            "purge_expired_documents" | "purge_reviewed_expired_documents"
        ) {
        if organization_id == 0 || params.company_id == Some(0) || params.record_id == 0 {
            return Err("Missing private document purge identity".into());
        }
        Some(private_purge_evidence(&params)?)
    } else {
        None
    };
    capture_business_audit_inner(ctx, organization_id, operation, params, true, comparison)
}

// Purge receipts are required by the offline cleanup job. They must survive
// the removal of the version row, but never enter ordinary field history.
fn private_purge_evidence(params: &AuditLogParams) -> Result<AuditEvidence, String> {
    let fields = object(params.old_values.as_deref())
        .filter(|fields| {
            fields.len() == 1 && params.action == "DELETE" && params.new_values.is_none()
        })
        .ok_or("Invalid private document purge evidence")?;
    let intent = fields
        .get("purge_intent")
        .and_then(Value::as_str)
        .filter(|raw| !raw.is_empty())
        .ok_or("Missing private document purge intent")?;
    let deltas = serde_json::json!([{"field":"purge_intent","before":intent,"after":null}]);
    if deltas.to_string().len() > MAX_BYTES {
        return Err("Private document purge evidence exceeds the limit".into());
    }
    Ok(AuditEvidence {
        before: Value::Object(fields),
        after: serde_json::json!({"purge_intent":null}),
        deltas,
        coverage: "private-purge",
        unchanged: false,
    })
}

fn standalone_journal_blocked(operation: &str) -> Result<bool, String> {
    static POLICY: std::sync::OnceLock<Result<BTreeSet<String>, String>> =
        std::sync::OnceLock::new();
    let policy = POLICY
        .get_or_init(|| {
            let policy: Value = serde_json::from_str(include_str!(
                "../../../../lumiere-codegen/business-history-owner-policy.json"
            ))
            .map_err(|e| format!("invalid history owner policy: {e}"))?;
            let operations = policy["standalone_blocked_operations"]
                .as_object()
                .ok_or("history owner policy has no operation dispositions")?;
            Ok(operations.keys().cloned().collect())
        })
        .as_ref()
        .map_err(Clone::clone)?;
    Ok(policy.contains(operation))
}

fn write_business_audit_inner(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    params: impl Into<BusinessAudit>,
    private_values: bool,
) -> Result<(), String> {
    let BusinessAudit {
        legacy: mut params,
        comparison,
    } = params.into();
    if standalone_journal_blocked(operation)? {
        // A native owner already commits the complete business outcome. Until
        // its explicit capture vector is integrated, retain legacy audit only
        // instead of inserting an evidence-only prefix before that outcome.
        if private_values {
            params.old_values = None;
            params.new_values = None;
        }
        write_audit_log_v2_returning(ctx, organization_id, params);
        return Ok(());
    }
    let rows = capture_business_audit_inner(
        ctx,
        organization_id,
        operation,
        params,
        private_values,
        comparison,
    )?;
    let Some(evidence) = rows.iter().find(|row| {
        matches!(
            row.table_name.as_str(),
            "business_change" | "organization_business_change"
        )
    }) else {
        return Ok(());
    };
    let id = evidence
        .row_identity
        .get("id")
        .ok_or("private history identity missing")?;
    let prefix = if evidence.table_name == "organization_business_change" {
        "organization-business-change"
    } else {
        "business-change"
    };
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: format!("erp.{operation}"),
            correlation_id: format!("{prefix}:{id}"),
            changes: rows,
        },
    )?;
    Ok(())
}

fn canonical_source_table(table: &str) -> &str {
    match table {
        "hr_expense_sheet" => "expense_sheet",
        "document_folder" => "doc_folder",
        "knowledge_article_category" => "kb_category",
        other => other,
    }
}

fn identity_number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

/// Merge only exact audit/evidence identities; unrelated business rows retain
/// the owner's original ordering and duplicate validation behavior.
pub(crate) fn merge_business_audit_changes(
    mut changes: Vec<RowChange>,
    evidence: Vec<RowChange>,
) -> Result<Vec<RowChange>, String> {
    use crate::core::persistence::RowChangeKind;
    for row in &evidence {
        if !matches!(
            row.table_name.as_str(),
            "audit_log" | "business_change" | "organization_business_change"
        ) {
            return Err("history capture returned a non-evidence row".into());
        }
        if row.table_name != "audit_log" {
            let RowChangeKind::Upsert(value) = &row.kind else {
                return Err("private history must append an immutable row".into());
            };
            let resource = value["resource"]
                .as_str()
                .ok_or("private history source resource missing")?;
            let record = identity_number(&value["record_id"])
                .ok_or("private history source record missing")?;
            if !changes.iter().any(|source| {
                canonical_source_table(&source.table_name) == canonical_source_table(resource)
                    && (identity_number(&source.row_identity["id"]) == Some(record)
                        || (resource == "organization_settings"
                            && identity_number(&source.row_identity["organization_id"])
                                == Some(record)))
            }) {
                return Err(format!(
                    "history source {resource}:{record} is absent from its complete owner outcome"
                ));
            }
            let audit_id = identity_number(&value["audit_log_id"])
                .ok_or("private history audit identity missing")?;
            if !changes.iter().chain(evidence.iter()).any(|audit| {
                audit.table_name == "audit_log"
                    && identity_number(&audit.row_identity["id"]) == Some(audit_id)
            }) {
                return Err("private history audit is absent from its owner outcome".into());
            }
        }
    }
    for row in evidence {
        if let Some(existing) = changes.iter().find(|existing| {
            existing.table_name == row.table_name && existing.row_identity == row.row_identity
        }) {
            let equal = match (&existing.kind, &row.kind) {
                (RowChangeKind::Upsert(a), RowChangeKind::Upsert(b)) => a == b,
                (RowChangeKind::Delete, RowChangeKind::Delete) => true,
                _ => false,
            };
            if !equal {
                return Err("conflicting audit/evidence row identity in owner outcome".into());
            }
        } else {
            changes.push(row);
        }
    }
    Ok(changes)
}

fn capture_business_audit_inner(
    ctx: &ReducerContext,
    organization_id: u64,
    operation: &'static str,
    mut params: AuditLogParams,
    private_values: bool,
    comparison: Option<AuditEvidence>,
) -> Result<Vec<RowChange>, String> {
    let company_id = params.company_id;
    if organization_id == 0 || company_id == Some(0) || params.record_id == 0 {
        // Authentication and aggregate-wide administrative producers can have
        // no record identity. Preserve their established audit behavior; they
        // cannot establish record-scoped trusted history without a real owner.
        if private_values {
            params.old_values = None;
            params.new_values = None;
        }
        write_audit_log_v2_returning(ctx, organization_id, params);
        return Ok(Vec::new());
    }
    let captured = comparison.unwrap_or_else(|| evidence(&params));
    if private_values {
        params.old_values = None;
        params.new_values = None;
    }
    // Keep legacy audit metadata byte-for-byte, including non-JSON reasons.
    // Only the private relation establishes trusted evidence; audit metadata is
    // never an authority marker, even when it contains history-looking keys.
    log::debug!(
        "native history operation={} coverage={}",
        operation,
        captured.coverage
    );
    let audit = write_audit_log_v2_returning(ctx, organization_id, params);
    if captured.unchanged
        || (captured.deltas.as_array().is_some_and(Vec::is_empty)
            && !activity_summary_allowed(&audit.table_name, operation))
    {
        return Ok(Vec::new());
    }
    let audit_change =
        RowChange::upsert_stdb_row("audit_log", serde_json::json!({"id":audit.id}), &audit)?;
    let Some(company_id) = company_id else {
        let change = ctx
            .db
            .organization_business_change()
            .insert(OrganizationBusinessChange {
                id: 0,
                organization_id,
                resource: audit.table_name.clone(),
                record_id: audit.record_id,
                subject_resource: audit.table_name.clone(),
                subject_record_id: audit.record_id,
                operation: operation.into(),
                actor_identity: ctx.sender(),
                occurred_at: ctx.timestamp,
                schema_version: BUSINESS_CHANGE_SCHEMA_VERSION,
                before_fingerprint: fingerprint(&captured.before.to_string()),
                after_fingerprint: fingerprint(&captured.after.to_string()),
                changes_json: captured.deltas.to_string(),
                audit_log_id: audit.id,
            });
        return Ok(vec![
            audit_change,
            RowChange::upsert_stdb_row(
                "organization_business_change",
                serde_json::json!({"id":change.id}),
                &change,
            )?,
        ]);
    };
    let change = ctx.db.business_change().insert(BusinessChange {
        id: 0,
        organization_id,
        company_id,
        resource: audit.table_name.clone(),
        record_id: audit.record_id,
        subject_resource: audit.table_name.clone(),
        subject_record_id: audit.record_id,
        operation: operation.into(),
        actor_identity: ctx.sender(),
        occurred_at: ctx.timestamp,
        schema_version: BUSINESS_CHANGE_SCHEMA_VERSION,
        before_fingerprint: fingerprint(&captured.before.to_string()),
        after_fingerprint: fingerprint(&captured.after.to_string()),
        changes_json: captured.deltas.to_string(),
        audit_log_id: audit.id,
    });
    Ok(vec![
        audit_change,
        RowChange::upsert_stdb_row(
            "business_change",
            serde_json::json!({"id":change.id}),
            &change,
        )?,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(action: &'static str, before: Option<Value>, after: Option<Value>) -> AuditLogParams {
        AuditLogParams {
            company_id: Some(7),
            table_name: "sale_order",
            record_id: 9,
            action,
            old_values: before.map(|v| v.to_string()),
            new_values: after.map(|v| v.to_string()),
            changed_fields: vec![],
            metadata: None,
        }
    }

    #[test]
    fn purge_receipts_are_required_privately_and_never_ordinary_changes() {
        let intent = serde_json::json!({"documentId":9, "versionId":12}).to_string();
        let mut audit = params(
            "DELETE",
            Some(serde_json::json!({"purge_intent":intent})),
            None,
        );
        audit.table_name = "document_version";
        assert_eq!(evidence(&audit).deltas, serde_json::json!([]));
        assert_eq!(
            private_purge_evidence(&audit).unwrap().deltas[0]["before"],
            intent
        );
        audit.old_values = None;
        assert!(private_purge_evidence(&audit).is_err());
        audit.old_values =
            Some(serde_json::json!({"purge_intent":"x".repeat(MAX_BYTES)}).to_string());
        assert!(private_purge_evidence(&audit).is_err());
    }

    #[test]
    fn typed_projection_handles_explicit_clears_and_normalized_dates_without_changing_the_audit() {
        struct Row {
            partner_id: Option<u64>,
            date_planned: Option<spacetimedb::Timestamp>,
            state: crate::types::PoState,
            api_token: String,
            metadata: String,
            hidden_note: String,
        }

        let mut row = Row {
            partner_id: Some(u64::MAX),
            date_planned: None,
            state: crate::types::PoState::Draft,
            api_token: "do not persist".into(),
            metadata: "do not persist".into(),
            hidden_note: "do not persist".into(),
        };
        let history = |source: &Row| {
            history_fields!(source, partner_id, date_planned, state, api_token, metadata)
        };
        let before = history(&row);
        assert!(!before.contains(&row.hidden_note));
        row.partner_id = None;
        row.state = crate::types::PoState::Cancelled;
        row.date_planned = Some(spacetimedb::Timestamp::from_micros_since_unix_epoch(123456));
        let mut audit = params("UPDATE", None, None);
        audit.table_name = "purchase_order";
        audit.new_values = Some("updated".into());
        let projected = audit.with_private_changes(before, history(&row));
        assert_eq!(projected.legacy.new_values.as_deref(), Some("updated"));
        assert_eq!(projected.legacy.old_values, None);
        let evidence = projected.comparison.expect("projected evidence");
        assert_eq!(
            evidence.deltas,
            serde_json::json!([
                {"field":"date_planned","before":null,"after":"1970-01-01T00:00:00.123456+00:00"},
                {"field":"partner_id","before":"18446744073709551615","after":null},
                {"field":"state","before":"Draft","after":"Cancelled"}
            ])
        );
    }

    #[test]
    fn projected_no_op_does_not_hide_unprojected_edits_or_duplicate_retries() {
        let known = serde_json::json!({"state": "Draft"});
        let mut audit = params("UPDATE", None, None);
        audit.changed_fields = vec!["body".into()];
        let compare = |audit: AuditLogParams| {
            audit
                .with_private_changes(known.to_string(), known.to_string())
                .comparison
                .expect("comparison")
        };
        let summary = compare(audit.clone());
        assert!(!summary.unchanged);
        assert_eq!(summary.deltas, serde_json::json!([]));
        audit.changed_fields = vec!["state".into()];
        assert!(compare(audit).unchanged);
        let mut retry = params("UPDATE", Some(known.clone()), Some(known.clone()));
        retry.changed_fields = vec!["note".into()];
        assert!(compare(retry).unchanged);
    }

    #[test]
    fn untyped_lookalikes_and_unknown_values_do_not_mint_field_changes() {
        let captured = evidence(&params(
            "UPDATE",
            Some(serde_json::json!({"state":{"Draft":[]},"partner_id":{"some":20}})),
            Some(serde_json::json!({"state":{"Cancelled":[]},"partner_id":{"none":[]}})),
        ));
        assert_eq!(captured.coverage, "summary-only");
        assert_eq!(
            native_scalar("state", serde_json::json!({"some":{"none":[]}})),
            None
        );
        assert_eq!(
            native_scalar("name", serde_json::json!({"some":{"secret":[]}})),
            None
        );
        assert_eq!(native_scalar("name", serde_json::json!({"none":64})), None);
        assert_eq!(native_scalar("amount", Value::Null), None);
        let mut input = params(
            "DELETE",
            Some(serde_json::json!({"name":"will remain"})),
            None,
        );
        input.new_values = Some("invalid".into());
        assert_eq!(evidence(&input).coverage, "summary-only");
    }

    #[test]
    fn decision_evidence_cannot_retain_cash_or_leave_details() {
        for (table, private) in [
            ("hr_leave", "number_of_days"),
            ("pos_session", "cash_register_balance_start"),
        ] {
            let mut input = params(
                "CREATE",
                None,
                Some(serde_json::json!({"state":"Opened", (private):"secret"})),
            );
            input.table_name = table;
            let captured = evidence(&input);
            assert_eq!(captured.after, serde_json::json!({"state":"Opened"}));
            assert_eq!(captured.before, serde_json::json!({"state":null}));
            assert_eq!(
                captured.deltas,
                serde_json::json!([{"field":"state","before":null,"after":"Opened"}])
            );
        }
    }

    #[test]
    fn unknown_update_before_is_not_fabricated() {
        let result = evidence(&params(
            "UPDATE",
            None,
            Some(serde_json::json!({"name":"new"})),
        ));
        assert_eq!(result.deltas, serde_json::json!([]));
        assert_eq!(result.coverage, "summary-only");
    }

    #[test]
    fn native_scalar_values_and_full_width_ids_remain_exact() {
        let result = evidence(&params(
            "UPDATE",
            Some(
                serde_json::json!({"name":"old","amount":"100.1200","partner_id":18446744073709551615u64}),
            ),
            Some(
                serde_json::json!({"name":"new","amount":"100.1300","partner_id":18446744073709551614u64}),
            ),
        ));
        assert_eq!(
            result.deltas,
            serde_json::json!([
                {"field":"amount","before":"100.1200","after":"100.1300"},
                {"field":"name","before":"old","after":"new"},
                {"field":"partner_id","before":"18446744073709551615","after":"18446744073709551614"}
            ])
        );
    }

    #[test]
    fn creation_and_deletion_use_actual_absence() {
        let create = evidence(&params(
            "CREATE",
            None,
            Some(serde_json::json!({"name":"item"})),
        ));
        assert_eq!(
            create.deltas,
            serde_json::json!([{"field":"name","before":null,"after":"item"}])
        );
        let delete = evidence(&params(
            "DELETE",
            Some(serde_json::json!({"name":"item"})),
            None,
        ));
        assert_eq!(
            delete.deltas,
            serde_json::json!([{"field":"name","before":"item","after":null}])
        );
        let soft_delete = evidence(&params(
            "DELETE",
            Some(serde_json::json!({"is_active":true})),
            Some(serde_json::json!({"is_active":false})),
        ));
        assert_eq!(
            soft_delete.deltas,
            serde_json::json!([
                {"field":"is_active","before":"true","after":"false"}
            ])
        );
    }

    #[test]
    fn nested_metadata_and_credentials_never_enter_comparisons() {
        let result = evidence(&params(
            "CREATE",
            None,
            Some(
                serde_json::json!({"metadata":"private","password":"private","nested":{"data":"private"},"name":"item"}),
            ),
        ));
        assert_eq!(
            result.deltas,
            serde_json::json!([{"field":"name","before":null,"after":"item"}])
        );
    }

    #[test]
    fn oversized_source_remains_summary_and_unchanged_fields_have_no_delta() {
        let large = evidence(&params(
            "CREATE",
            None,
            Some(serde_json::json!({"name":"x".repeat(MAX_BYTES)})),
        ));
        assert_eq!(large.coverage, "summary-only");
        let same = serde_json::json!({"name":"same"});
        assert_eq!(
            evidence(&params("UPDATE", Some(same.clone()), Some(same))).deltas,
            serde_json::json!([])
        );
        let same = serde_json::json!({"name":"same"});
        assert!(evidence(&params("UPDATE", Some(same.clone()), Some(same))).unchanged);
    }

    #[test]
    fn changed_fields_take_priority_over_unchanged_columns_in_wide_rows() {
        let before = (0..100)
            .map(|n| (format!("field_{n:03}"), Value::String("same".into())))
            .collect::<Map<_, _>>();
        let mut after = before.clone();
        after.insert("field_099".into(), Value::String("changed".into()));
        let result = evidence(&params(
            "UPDATE",
            Some(Value::Object(before.clone())),
            Some(Value::Object(after)),
        ));
        assert_eq!(
            result.deltas,
            serde_json::json!([{"field":"field_099","before":"same","after":"changed"}])
        );
        assert!(
            evidence(&params(
                "UPDATE",
                Some(Value::Object(before.clone())),
                Some(Value::Object(before))
            ))
            .unchanged
        );
    }

    fn row(table: &str, id: u64, value: Value) -> RowChange {
        RowChange {
            table_name: table.into(),
            row_identity: serde_json::json!({"id":id}),
            kind: crate::core::persistence::RowChangeKind::Upsert(value),
        }
    }

    fn private_row(source: &str, id: u64) -> RowChange {
        row(
            "business_change",
            3,
            serde_json::json!({"resource":source,"record_id":id,"audit_log_id":2}),
        )
    }

    #[test]
    fn owned_merge_deduplicates_only_equal_evidence_and_retains_real_source() {
        let original = vec![
            row("product", 1, serde_json::json!({"name":"saved"})),
            row("audit_log", 2, serde_json::json!({"action":"UPDATE"})),
        ];
        let evidence = vec![
            row("audit_log", 2, serde_json::json!({"action":"UPDATE"})),
            private_row("product", 1),
        ];
        let result =
            merge_business_audit_changes(original, evidence).expect("same exact audit row");
        assert_eq!(result.len(), 3);
        assert!(merge_business_audit_changes(
            vec![
                row("product", 1, serde_json::json!({})),
                row("audit_log", 2, serde_json::json!({"action":"UPDATE"}))
            ],
            vec![row("audit_log", 2, serde_json::json!({"action":"DELETE"}))]
        )
        .is_err());
        assert!(merge_business_audit_changes(
            vec![],
            vec![
                row("audit_log", 2, serde_json::json!({})),
                private_row("product", 1)
            ]
        )
        .is_err());
    }

    #[test]
    fn owned_merge_accepts_exact_deleted_sources_and_reviewed_aliases() {
        for (legacy, actual) in [
            ("hr_expense_sheet", "expense_sheet"),
            ("document_folder", "doc_folder"),
            ("knowledge_article_category", "kb_category"),
        ] {
            let result = merge_business_audit_changes(
                vec![RowChange::delete(actual, serde_json::json!({"id":7}))],
                vec![
                    row("audit_log", 2, serde_json::json!({})),
                    private_row(legacy, 7),
                ],
            )
            .expect("exact deleted source identity");
            assert_eq!(result.len(), 3);
        }
        assert!(standalone_journal_blocked("post_account_move").expect("valid owner policy"));
        assert!(!standalone_journal_blocked("update_product").expect("valid owner policy"));
    }
}
