//! Scoped submission review. The private journal is never a generic resource.
//! Read the live record with the actor's credentials and only return changed,
//! independently authorized fields from an exact pair of stored submissions.

use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{header::CACHE_CONTROL, StatusCode},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use stdb_auth::{
    company_ids_equality_or_clause, has_resource_field_read_permission,
    has_resource_read_permission, permission_allowed, FieldAccessContext,
};

use crate::{
    commands::{authorize_reducer_company_scope, dispatch_submission_command},
    error::ApiError,
    query_exec::row_identity_option_is,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/submissions", get(review).post(submit))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Command {
    organization_id: String,
    company_id: String,
    command: String,
    payload: Value,
}

fn id(value: &str) -> Result<u64, ApiError> {
    value
        .parse()
        .ok()
        .filter(|n: &u64| *n > 0 && n.to_string() == value)
        .ok_or_else(|| ApiError::BadRequest("Expected a positive record ID".into()))
}

async fn submit(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(req): Json<Command>,
) -> Result<StatusCode, ApiError> {
    dispatch_submission_command(
        &state,
        &session,
        &req.command,
        id(&req.organization_id)?,
        id(&req.company_id)?,
        req.payload,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Timesheet,
    Leave,
    Expense,
}

struct Source {
    kind: &'static str,
    table: &'static str,
    resource: &'static str,
    permission: &'static str,
    action: &'static str,
}

impl Kind {
    fn source(self) -> Source {
        match self {
            Self::Timesheet => Source {
                kind: "timesheet",
                table: "project_timesheet",
                resource: "timesheets",
                permission: "project_timesheet",
                action: "validate",
            },
            Self::Leave => Source {
                kind: "leave",
                table: "hr_leave",
                resource: "leave-requests",
                permission: "hr_leave",
                action: "approve",
            },
            Self::Expense => Source {
                kind: "expense",
                table: "expense_sheet",
                resource: "expense-sheets",
                permission: "hr_expense_sheet",
                action: "approve",
            },
        }
    }

    fn columns(self) -> &'static [&'static str] {
        match self {
            Self::Timesheet => &[
                "task_id",
                "date",
                "unit_amount",
                "currency_id",
                "employee_cost",
                "sell_rate",
                "rate_basis",
            ],
            Self::Leave => &["leave_type_id", "date_from", "date_to", "number_of_days"],
            Self::Expense => &[
                "date",
                "unit_amount",
                "quantity",
                "total_amount",
                "currency_id",
                "currency_rate",
                "company_currency_id",
                "attachment_ids",
                "tax_ids",
                "account_id",
                "product_id",
                "project_id",
                "mileage_rate_id",
                "per_diem_rate_id",
                "payment_mode",
            ],
        }
    }

    fn visible(self, access: &FieldAccessContext, field: &str) -> bool {
        let resource = match (self, field) {
            (Self::Expense, "currency_rate" | "company_currency_id") => "expense-sheets",
            (Self::Expense, _) => "expenses",
            _ => self.source().resource,
        };
        let read = |column| has_resource_field_read_permission(Some(access), resource, column);
        if self == Kind::Timesheet && field == "rate_basis" {
            return read("employee_cost") && read("sell_rate") && read("currency_id");
        }
        read(field)
            && match (self, field) {
                (Self::Timesheet, "employee_cost" | "sell_rate")
                | (Self::Expense, "unit_amount" | "total_amount" | "currency_rate") => {
                    read("currency_id") && (field != "currency_rate" || read("company_currency_id"))
                }
                (Self::Expense, "attachment_ids") => {
                    has_resource_field_read_permission(Some(access), "expense-receipts", "id")
                }
                _ => true,
            }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    kind: Kind,
    organization_id: String,
    company_id: String,
    subject_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    micros_since_unix_epoch: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    id: u64,
    organization_id: u64,
    company_id: u64,
    employee_id: u64,
    kind: String,
    subject_id: u64,
    container_id: u64,
    previous_id: Option<u64>,
    revision: u64,
    fields_json: String,
    submitted_at: Stamp,
}

fn unavailable() -> ApiError {
    ApiError::Conflict("This submission is unavailable or changed. Reopen the review.".into())
}

fn snapshot(raw: Value) -> Result<Snapshot, ApiError> {
    serde_json::from_value(raw).map_err(|_| unavailable())
}

fn compare(
    current: &Snapshot,
    prior: &Snapshot,
    kind: Kind,
    access: &FieldAccessContext,
    reasons: &BTreeMap<u64, String>,
) -> Result<Value, ApiError> {
    if current.previous_id != Some(prior.id)
        || current.id <= prior.id
        || prior.revision == 0
        || prior.revision.checked_add(1) != Some(current.revision)
        || current.employee_id != prior.employee_id
        || current.kind != prior.kind
        || current.kind != kind.source().kind
        || current.organization_id != prior.organization_id
        || current.company_id != prior.company_id
        || current.subject_id != prior.subject_id
        || (kind == Kind::Expense) == (prior.container_id == current.container_id)
    {
        return Err(unavailable());
    }
    let before: Value = serde_json::from_str(&prior.fields_json).map_err(|_| unavailable())?;
    let after: Value = serde_json::from_str(&current.fields_json).map_err(|_| unavailable())?;
    let mut fields = Vec::new();
    for &field in kind.columns() {
        if !kind.visible(access, field) {
            continue;
        }
        let old = before.get(field).ok_or_else(unavailable)?;
        let new = after.get(field).ok_or_else(unavailable)?;
        if old != new {
            fields.push(json!({"field":field,"before":old,"after":new}));
        }
    }
    let reason = after["rejection_id"]
        .as_str()
        .and_then(|v| v.parse::<u64>().ok())
        .and_then(|key| reasons.get(&key));
    Ok(json!({
        "recordId":current.subject_id.to_string(), "previousContainerId":prior.container_id.to_string(),
        "submittedAt":current.submitted_at.micros_since_unix_epoch.to_string(),
        "previousSubmittedAt":prior.submitted_at.micros_since_unix_epoch.to_string(),
        "reopened":after["reopened"]==true, "reason":reason, "fields":fields,
    }))
}

/// Created only after authorizing the live row with the session client.
struct JournalScope {
    kind: Kind,
    organization: u64,
    company: u64,
    employee: u64,
    subject: u64,
}
impl JournalScope {
    fn selector(&self) -> String {
        format!(
            "organization_id = {} AND company_id = {} AND kind = '{}'",
            self.organization,
            self.company,
            self.kind.source().kind
        )
    }

    async fn current(&self, state: &AppState) -> Result<Vec<Snapshot>, ApiError> {
        let Self {
            kind: domain,
            organization,
            company,
            employee,
            subject,
        } = *self;
        let kind = domain.source().kind;
        let where_clause = self.selector();
        let sql = format!(
            "SELECT * FROM review_submission WHERE {where_clause} AND container_id = {subject}"
        );
        let mut current = state
            .stdb
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?
            .into_iter()
            .map(snapshot)
            .collect::<Result<Vec<_>, _>>()?;
        if current.iter().any(|row| {
            row.id == 0
                || row.revision == 0
                || row.organization_id != organization
                || row.company_id != company
                || row.employee_id != employee
                || row.container_id != subject
                || row.kind != kind
                || row.subject_id == 0
                || (domain != Kind::Expense && row.subject_id != subject)
                || (row.revision == 1) != row.previous_id.is_none()
        }) {
            return Err(unavailable());
        }
        if domain != Kind::Expense {
            current.sort_by_key(|row| std::cmp::Reverse(row.revision));
            current.truncate(1);
        } else {
            current.sort_by_key(|row| row.subject_id);
            if current
                .windows(2)
                .any(|w| w[0].subject_id == w[1].subject_id)
            {
                return Err(unavailable());
            }
        }

        Ok(current)
    }

    async fn predecessors(
        &self,
        state: &AppState,
        context: &TrustedOperationContext,
        ids: &[u64],
    ) -> Result<BTreeMap<u64, Snapshot>, ApiError> {
        let where_clause = self.selector();
        let employee = self.employee;
        let scope = format!(
            "organization_id = {} AND company_id = {}",
            self.organization, self.company
        );
        let mut previous = BTreeMap::new();
        for chunk in ids.chunks(64) {
            let selector =
                company_ids_equality_or_clause("id", chunk).map_err(ApiError::Internal)?;
            let sql =
                format!("SELECT * FROM review_submission WHERE {where_clause} AND ({selector})");
            for raw in state
                .stdb
                .query_sql(&sql)
                .await
                .map_err(ApiError::internal)?
            {
                let row = snapshot(raw)?;
                previous.insert(row.id, row);
            }
        }
        // Expenses may be split across reports after refusal. Verify the exact
        // earlier reports, never another report belonging to the employee.
        if self.kind == Kind::Expense {
            let reports = previous
                .values()
                .map(|row| row.container_id)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>();
            for chunk in reports.chunks(64) {
                let selector =
                    company_ids_equality_or_clause("id", chunk).map_err(ApiError::Internal)?;
                let sql = format!(
                    "SELECT id, state FROM expense_sheet \
                     WHERE {scope} AND employee_id = {employee} AND ({selector})"
                );
                let rows = context
                    .client()
                    .query_sql(&sql)
                    .await
                    .map_err(ApiError::internal)?;
                if rows.len() != chunk.len() || rows.iter().any(|r| r["state"] != "Refused") {
                    return Err(unavailable());
                }
            }
        }

        Ok(previous)
    }
}

async fn review(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(req): Query<Request>,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let organization = id(&req.organization_id)?;
    let company = id(&req.company_id)?;
    let subject = id(&req.subject_id)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let Source {
        kind,
        table,
        resource,
        permission,
        action,
    } = req.kind.source();
    let access = context.field_access();
    let reviewer = permission_allowed(access, permission, action);
    let editor = match req.kind {
        Kind::Timesheet => permission_allowed(access, permission, "write"),
        Kind::Leave => permission_allowed(access, permission, "update"),
        Kind::Expense => false,
    };
    let status = if req.kind == Kind::Timesheet {
        "validation_status"
    } else {
        "state"
    };
    if organization != context.organization_id()
        || !(reviewer || editor)
        || !has_resource_field_read_permission(Some(access), resource, status)
        || (req.kind == Kind::Expense && !has_resource_read_permission(Some(access), "expenses"))
    {
        return Err(ApiError::Forbidden(
            "Submission review not permitted".into(),
        ));
    }
    let companies = authorize_reducer_company_scope(&context, vec![company]).await?;
    let context = context.with_company_scope(companies)?;
    context.require_current_placement(&state.organization_placements)?;
    let access = context.field_access();
    let scope = format!("organization_id = {organization} AND company_id = {company}");
    let columns = match req.kind {
        Kind::Timesheet => "employee_id, validation_status, user_id",
        Kind::Leave => "employee_id, state, deleted_at",
        Kind::Expense => "employee_id, state",
    };
    let rows = context
        .client()
        .query_sql(&format!(
            "SELECT {columns} FROM {table} WHERE {scope} AND id = {subject}"
        ))
        .await
        .map_err(ApiError::internal)?;
    let [live] = rows.as_slice() else {
        return Err(unavailable());
    };
    if !live["deletedAt"].is_null() {
        return Err(unavailable());
    }
    let employee = live["employeeId"].as_u64().ok_or_else(unavailable)?;
    let stage = live[if req.kind == Kind::Timesheet {
        "validationStatus"
    } else {
        "state"
    }]
    .as_str()
    .ok_or_else(unavailable)?;
    let owns = |row| row_identity_option_is(row, "userId", "user_id", context.actor_identity());
    let owner = match req.kind {
        Kind::Timesheet => owns(live),
        Kind::Leave if editor && stage == "Draft" => {
            let sql = format!(
                "SELECT user_id, is_active, deleted_at FROM hr_employee WHERE {scope} AND id = {employee}"
            );
            let employees = context
                .client()
                .query_sql(&sql)
                .await
                .map_err(ApiError::internal)?;
            matches!(employees.as_slice(),[row] if owns(row) && row["isActive"]==true && row["deletedAt"].is_null())
        }
        _ => false,
    };
    if req.kind == Kind::Timesheet && !reviewer && !owner {
        return Err(ApiError::Forbidden("Not the timesheet owner".into()));
    }

    let journal = JournalScope {
        kind: req.kind,
        organization,
        company,
        employee,
        subject,
    };
    let current = journal.current(&state).await?;
    let revision = current.first().map(|row| row.id.to_string());
    let mut rejection = None;
    let mut reasons = BTreeMap::new();
    if req.kind == Kind::Timesheet
        && (stage == "rejected" || current.iter().any(|s| s.previous_id.is_some()))
    {
        let include_reason = reviewer
            && has_resource_field_read_permission(
                Some(access),
                "project-timesheet-approvals",
                "reason",
            );
        let extra = if include_reason { ", reason" } else { "" };
        let sql = format!(
            "SELECT id, decision{extra} FROM project_timesheet_approval \
             WHERE {scope} AND timesheet_id = {subject}"
        );
        let decisions = context
            .client()
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?;
        if let Some(last) = decisions.iter().max_by_key(|row| row["id"].as_u64()) {
            if stage == "rejected" && last["decision"] == "rejected" {
                rejection = last["id"].as_u64().map(|v| v.to_string());
            }
        }
        for row in decisions {
            if include_reason && row["decision"] == "rejected" {
                if let (Some(key), Some(reason)) = (row["id"].as_u64(), row["reason"].as_str()) {
                    reasons.insert(key, reason.to_owned());
                }
            }
        }
    }
    let can_correct = editor
        && owner
        && revision.is_some()
        && (rejection.is_some() || req.kind == Kind::Leave && stage == "Draft");
    let ids = current
        .iter()
        .filter_map(|row| row.previous_id)
        .collect::<Vec<_>>();
    let mut lines = Vec::new();
    if reviewer && !ids.is_empty() {
        let previous = journal.predecessors(&state, &context, &ids).await?;
        for row in &current {
            if let Some(key) = row.previous_id {
                let old = previous.get(&key).ok_or_else(unavailable)?;
                lines.push(compare(row, old, req.kind, access, &reasons)?);
            }
        }
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok((
        [(CACHE_CONTROL, "private, no-store")],
        Json(json!({
            "kind":kind,"organizationId":req.organization_id,"companyId":req.company_id,"subjectId":req.subject_id,
            "state":stage,"revision":revision,"rejectionId":rejection,"canCorrect":can_correct,
            "resubmitted":!ids.is_empty(),"lines":lines
        })),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use stdb_auth::FieldPermissionLike;

    fn grants(resources: &[&str]) -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 7,
            role_id: 1,
            role_name: "reviewer".into(),
            is_superuser: false,
            role_permissions: resources.iter().map(|r| format!("{r}:read")).collect(),
            identity_hex: "abcd".into(),
            field_permissions: vec![],
            role_ids: vec![1],
            org_permissions: vec![],
        }
    }

    fn row(key: u64, fields: Value) -> Snapshot {
        snapshot(json!({
            "id":key,"organizationId":7,"companyId":23,"employeeId":15,"kind":"timesheet",
            "subjectId":u64::MAX,"containerId":u64::MAX,"previousId": if key==2 {Some(1)}else{None},
            "revision":key,"submittedAt":{"microsSinceUnixEpoch":1700000000000000_i64},
            "fieldsJson":fields.to_string(),
        }))
        .unwrap()
    }

    #[test]
    fn exact_decimal_scope_and_no_additional_keys() {
        assert_eq!(id("18446744073709551615").unwrap(), u64::MAX);
        for bad in [
            "0",
            "-1",
            "01",
            "+1",
            "1.0",
            "18446744073709551616",
            "1 OR true",
        ] {
            assert!(id(bad).is_err());
        }
        assert!(serde_json::from_value::<Request>(json!({"subjectId":"1","companyId":"2","organizationId":"3","kind":"leave","previousId":"9"})).is_err());
    }

    #[test]
    fn only_authorized_changes_leave_the_journal() {
        let mut access = grants(&["project_timesheet"]);
        let rule: FieldPermissionLike = serde_json::from_value(json!({
            "resource": "timesheets",
            "action": "read",
            "roleId": 1,
            "allowedFields": ["unit_amount", "validation_status"]
        }))
        .unwrap();
        access.field_permissions.push(rule);
        let old = row(
            1,
            json!({"task_id":null,"date":"1","unit_amount":2.5,"employee_cost":123,"sell_rate":255,"currency_id":"4","notes":"private"}),
        );
        let current = row(
            2,
            json!({"task_id":"3","date":"2","unit_amount":3.0,"employee_cost":321,"sell_rate":300,"currency_id":"4","notes":"sensitive","rejection_id":"65"}),
        );
        let result = compare(&current, &old, Kind::Timesheet, &access, &BTreeMap::new()).unwrap();
        assert_eq!(
            result["fields"],
            json!([{"field":"unit_amount","before":2.5,"after":3.0}])
        );
        assert_eq!(result["recordId"], u64::MAX.to_string());
        assert_eq!(result["reason"], Value::Null);
        let mut foreign = old;
        foreign.company_id = 42;
        assert!(compare(
            &current,
            &foreign,
            Kind::Timesheet,
            &access,
            &BTreeMap::new()
        )
        .is_err());
    }

    #[test]
    fn leave_requires_an_exact_predecessor_for_the_same_employee() {
        let access = grants(&["hr_leave"]);
        let values = json!({"leave_type_id":"7","date_from":"1780000000000000","date_to":"1780000000000000","number_of_days":1.0,"notes":"never exposed"});
        let mut old = row(1, values.clone());
        let mut current = row(2, values);
        old.kind = "leave".into();
        current.kind = "leave".into();
        let diff = |old: &Snapshot| compare(&current, old, Kind::Leave, &access, &BTreeMap::new());
        assert_eq!(diff(&old).unwrap()["fields"], json!([]));
        old.employee_id += 1;
        assert!(diff(&old).is_err());
        old.employee_id -= 1;
        old.revision += 1;
        assert!(diff(&old).is_err());
        old.revision -= 1;
        old.subject_id -= 1;
        assert!(diff(&old).is_err());
    }

    #[test]
    fn expense_receipts_require_separate_read_authority_and_a_different_report() {
        let mut old = row(1, json!({}));
        let mut current = row(2, json!({}));
        for record in [&mut old, &mut current] {
            record.kind = "expense".into();
            let mut fields = json!({});
            for &key in Kind::Expense.columns() {
                fields[key] = Value::Null;
            }
            fields["attachment_ids"] = json!([record.id.to_string()]);
            record.fields_json = fields.to_string();
        }
        let diff = |old: &Snapshot, access: &FieldAccessContext| {
            compare(&current, old, Kind::Expense, access, &BTreeMap::new())
        };
        let mut access = grants(&["hr_expense", "hr_expense_sheet"]);
        assert!(diff(&old, &access).is_err());
        old.container_id = 34;
        assert_eq!(diff(&old, &access).unwrap()["fields"], json!([]));
        access
            .role_permissions
            .push("hr_expense_receipt:read".into());
        let result = diff(&old, &access).unwrap();
        assert_eq!(result["previousContainerId"], "34");
        assert_eq!(
            result["fields"],
            json!([{"field":"attachment_ids","before":["1"],"after":["2"]}])
        );
        old.organization_id = 26;
        assert!(diff(&old, &access).is_err());
    }
}
