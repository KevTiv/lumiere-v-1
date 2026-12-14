//! Bounded, actor-authorized searches for references to live records.

use super::authoritative::{authoritative_resource_scope, AuthoritativeResourceScope};
use super::authoritative_workspace;
use super::row_values::{row_company_matches, row_not_soft_deleted, row_u64};
use crate::error::ApiError;
use chrono::{Days, NaiveDate};
use lumiere_policy_core::assistant_records::{by_resource, POS_SESSION, WORKFLOW_VERSION};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use stdb_auth::{
    has_resource_field_read_permission, has_resource_read_permission, registry_get,
    FieldAccessContext,
};
use stdb_client::{sql_column_json_key, StdbClient};

const MAX_ROWS: usize = 64;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AuthoritativeSearchQuery {
    pub company_id: u64,
    label: Option<String>,
    date: Option<String>,
    record_id: Option<u64>,
    move_kind: Option<AccountMoveKind>,
    posted: Option<bool>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AccountMoveKind {
    JournalEntry,
    Invoice,
    VendorBill,
}

impl AccountMoveKind {
    fn value(self) -> &'static str {
        match self {
            Self::JournalEntry => "Entry",
            Self::Invoice => "OutInvoice",
            Self::VendorBill => "InInvoice",
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum AuthoritativeSearchResult {
    Match { id: u64 },
    Empty,
    Ambiguous,
}

#[derive(Clone, Copy)]
struct SearchColumns {
    label: Option<&'static str>,
    alternate: Option<&'static str>,
    date: Option<&'static str>,
    soft_delete: bool,
}

fn search_columns(resource: &str) -> Option<SearchColumns> {
    // Both names are free-text descriptions. Only a date or explicit ID
    // may identify an entry, and the date must pass its own field mask.
    if matches!(resource, "timesheets" | "leave-requests") {
        return Some(SearchColumns {
            label: None,
            alternate: None,
            date: Some(if resource == "timesheets" {
                "date"
            } else {
                "date_from"
            }),
            soft_delete: resource == "leave-requests",
        });
    }
    let (label, alternate, date, soft_delete) = match resource {
        "account-moves" => ("name", Some("ref_"), Some("date"), false),
        "account-payments" => ("name", Some("ref_"), Some("date"), false),
        "sale-orders" => ("reference", None, Some("date_order"), false),
        "purchase-orders" => ("name", None, Some("date_order"), false),
        "products" => ("name", Some("default_code"), None, false),
        "contacts" => ("name", Some("display_name"), None, true),
        "leads" => ("name", None, Some("created_at"), true),
        "opportunities" => ("name", None, Some("created_at"), true),
        "expenses" => ("name", None, Some("date"), false),
        "expense-sheets" => ("name", None, Some("created_at"), false),
        "subscriptions" => ("code", None, Some("date_start"), false),
        "stock-pickings" | "stock-cycle-counts" => ("name", None, None, false),
        "stock-moves" => ("reference", None, None, false),
        "stock-locations" => ("name", Some("complete_name"), None, false),
        "fleet-vehicles" => ("name", Some("license_plate"), None, false),
        "tasks" | "projects" => ("name", None, None, false),
        "proposals" => ("title", None, None, false),
        "pos-sessions" => ("name", None, Some("start_at"), false),
        "mrp-productions" => ("origin", None, None, false),
        _ => return None,
    };
    Some(SearchColumns {
        label: Some(label),
        alternate,
        date,
        soft_delete,
    })
}

fn not_found() -> ApiError {
    ApiError::NotFound("Authoritative resource not found".into())
}

fn valid_label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.chars().all(|c| {
            c.is_alphanumeric()
                || matches!(
                    c,
                    ' ' | '-'
                        | '_'
                        | '/'
                        | '.'
                        | ','
                        | ':'
                        | '#'
                        | '('
                        | ')'
                        | '&'
                        | '+'
                        | '\''
                        | '’'
                        | '·'
                )
        })
}

fn label_words(value: &str) -> Vec<String> {
    value
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn matches_label(row: &Value, labels: &[&str], label: &str) -> bool {
    let expected = label_words(label);
    !expected.is_empty()
        && labels.iter().any(|field| {
            row.get(*field)
                .or_else(|| row.get(&sql_column_json_key(field)))
                .and_then(Value::as_str)
                .is_some_and(|value| {
                    let words = label_words(value);
                    words
                        .windows(expected.len())
                        .any(|window| window == expected)
                })
        })
}

// SpacetimeDB does not compare a nullable string column to a scalar
// literal. Filter those labels after retrieving a bounded candidate window.
fn scalar_label(resource: &str, field: &str) -> bool {
    !matches!(
        (resource, field),
        ("account-payments", _)
            | ("sale-orders" | "stock-moves", "reference")
            | ("mrp-productions", "origin")
            | (
                _,
                "ref_" | "default_code" | "license_plate" | "complete_name"
            )
    )
}

fn matches_exact_label(row: &Value, labels: &[&str], label: &str) -> bool {
    labels.iter().any(|field| {
        row.get(*field)
            .or_else(|| row.get(&sql_column_json_key(field)))
            .and_then(Value::as_str)
            .is_some_and(|value| value.eq_ignore_ascii_case(label))
    })
}

fn validate_reference(query: &AuthoritativeSearchQuery) -> Result<Option<&str>, ApiError> {
    let label = query.label.as_deref().map(str::trim);
    if label.is_some_and(|value| !valid_label(value))
        || (label.is_none() && query.date.is_none() && query.record_id.is_none())
        || query.record_id == Some(0)
        || (query.record_id.is_some() && label.is_some())
    {
        return Err(ApiError::BadRequest(
            "A bounded record label or date is required".into(),
        ));
    }
    Ok(label)
}

fn search_sql<'a>(
    resource: &str,
    org_id: u64,
    query: &'a AuthoritativeSearchQuery,
    access: &FieldAccessContext,
) -> Result<
    (
        String,
        AuthoritativeResourceScope,
        SearchColumns,
        Vec<&'static str>,
        Option<&'a str>,
        bool,
    ),
    ApiError,
> {
    if org_id == 0
        || query.company_id == 0
        || access.organization_id != org_id
        || !has_resource_read_permission(Some(access), resource)
    {
        return Err(not_found());
    }
    let scope = authoritative_resource_scope(resource).ok_or_else(not_found)?;
    let registry = registry_get(resource).ok_or_else(not_found)?;
    let columns = search_columns(resource).ok_or_else(not_found)?;
    let label = validate_reference(query)?;
    let live_columns = by_resource(resource)
        .map(|spec| authoritative_workspace::columns(spec, access))
        .transpose()?;
    if query.posted.is_some()
        && (live_columns.is_some() || matches!(resource, "mrp-productions" | "stock-moves"))
    {
        return Err(not_found());
    }
    let allowed = |column: &str| match &live_columns {
        Some(visible) => visible.iter().any(|field| field == column),
        None => has_resource_field_read_permission(Some(access), resource, column),
    };
    let labels: Vec<&str> = columns
        .label
        .into_iter()
        .chain(columns.alternate)
        .filter(|column| allowed(column))
        .collect();
    if label.is_some() && labels.is_empty() {
        return Err(not_found());
    }

    // Scope fields and deletion markers are used for enforcement only.
    let mut projection = vec!["id", "organization_id"];
    let mut conditions = vec![format!("organization_id = {org_id}")];
    match scope {
        AuthoritativeResourceScope::OrganizationAndCompany if resource == POS_SESSION.resource => {
            projection.push("config_id");
        }
        AuthoritativeResourceScope::OrganizationAndCompany => {
            projection.push("company_id");
            conditions.push(format!("company_id = {}", query.company_id));
        }
        AuthoritativeResourceScope::OrganizationOptionalCompany
        | AuthoritativeResourceScope::OrganizationAndExactOptionalCompany => {
            projection.push("company_id");
        }
        AuthoritativeResourceScope::Organization => {}
    }
    if columns.soft_delete {
        projection.push("deleted_at");
    }

    let mut filter_exact_label = false;
    if let Some(id) = query.record_id {
        conditions.push(format!("id = {id}"));
    }
    if let Some(date) = &query.date {
        let date = NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| ApiError::BadRequest("Unsupported search date".into()))?;
        let date_column = columns
            .date
            .filter(|column| allowed(column))
            .ok_or_else(not_found)?;
        let next = date
            .checked_add_days(Days::new(1))
            .ok_or_else(|| ApiError::BadRequest("Unsupported search date".into()))?;
        conditions.push(format!(
            "{date_column} >= '{date}T00:00:00Z' AND {date_column} < '{next}T00:00:00Z'"
        ));
        if label.is_some() {
            projection.extend(labels.iter().copied());
            filter_exact_label = live_columns.is_some();
        }
    } else if let Some(label) = label {
        let scalar_fields: Vec<_> = labels
            .iter()
            .copied()
            .filter(|field| scalar_label(resource, field))
            .collect();
        if scalar_fields.is_empty() {
            projection.extend(labels.iter().copied());
            filter_exact_label = true;
        } else {
            let literal = label.replace('\'', "''");
            let predicate = scalar_fields
                .iter()
                .map(|column| format!("{column} = '{literal}'"))
                .collect::<Vec<_>>()
                .join(" OR ");
            conditions.push(format!("({predicate})"));
        }
    }

    if let Some(kind) = query.move_kind {
        if resource != "account-moves" || !allowed("move_type") {
            return Err(not_found());
        }
        conditions.push(format!("move_type = '{}'", kind.value()));
    }
    if query.posted == Some(true) {
        if resource != "account-moves" || !allowed("state") {
            return Err(not_found());
        }
        conditions.push("state = 'Posted'".into());
    }
    let table = &registry.table;
    let sql = format!(
        "SELECT {} FROM {table} WHERE {} LIMIT {}",
        projection.join(", "),
        conditions.join(" AND "),
        MAX_ROWS + 1,
    );
    Ok((sql, scope, columns, labels, label, filter_exact_label))
}

fn resolve_rows(
    rows: &[Value],
    org_id: u64,
    query: &AuthoritativeSearchQuery,
    scope: AuthoritativeResourceScope,
    columns: SearchColumns,
    labels: &[&str],
    label: Option<&str>,
    filter_exact_label: bool,
) -> AuthoritativeSearchResult {
    let complete = rows.len() <= MAX_ROWS;
    let ids = rows.iter().filter_map(|row| {
        if row_u64(row, "organizationId", "organization_id")
            .ok()
            .flatten()
            != Some(org_id)
            || (scope != AuthoritativeResourceScope::Organization
                && !row_company_matches(
                    row,
                    query.company_id,
                    scope == AuthoritativeResourceScope::OrganizationOptionalCompany,
                ))
            || (columns.soft_delete && !row_not_soft_deleted(row))
            || (!filter_exact_label
                && query.date.is_some()
                && label.is_some_and(|label| !matches_label(row, labels, label)))
            || (filter_exact_label
                && label.is_some_and(|label| !matches_exact_label(row, labels, label)))
        {
            return None;
        }
        row_u64(row, "id", "id")
            .ok()
            .flatten()
            .filter(|id| *id > 0 && query.record_id.is_none_or(|requested| *id == requested))
    });
    unique_match(ids, complete)
}

fn unique_match(mut ids: impl Iterator<Item = u64>, complete: bool) -> AuthoritativeSearchResult {
    match ids.next() {
        Some(id) => {
            if ids.any(|other| other != id) {
                AuthoritativeSearchResult::Ambiguous
            } else if complete {
                AuthoritativeSearchResult::Match { id }
            } else {
                // Optional-company and soft-delete resources can produce
                // masked rows. Do not distinguish their presence.
                AuthoritativeSearchResult::Empty
            }
        }
        None => AuthoritativeSearchResult::Empty,
    }
}

fn workflow_label<'a>(
    query: &'a AuthoritativeSearchQuery,
    access: &FieldAccessContext,
) -> Result<Option<&'a str>, ApiError> {
    let label = validate_reference(query)?;
    if query.date.is_some()
        || query.move_kind.is_some()
        || query.posted.is_some()
        || (label.is_some()
            && !has_resource_field_read_permission(Some(access), WORKFLOW_VERSION.resource, "name"))
    {
        return Err(not_found());
    }
    Ok(label)
}

fn resolve_visible_versions(
    rows: &[Value],
    record_id: Option<u64>,
    label: Option<&str>,
) -> AuthoritativeSearchResult {
    // The private owner rejects a truncated read. All returned rows have
    // already passed current membership, company and field projection.
    let ids = rows
        .iter()
        .filter(|row| label.is_none_or(|value| matches_exact_label(row, &["name"], value)))
        .filter_map(|row| row_u64(row, "id", "id").ok().flatten())
        .filter(|id| *id > 0 && record_id.is_none_or(|expected| *id == expected));
    unique_match(ids, true)
}

/// Finds a unique visible match and returns only its ID. Truncated or
/// ambiguous searches never nominate an arbitrary record.
pub(crate) async fn execute_authorized_resource_search(
    client: &StdbClient,
    resource: &str,
    org_id: u64,
    query: &AuthoritativeSearchQuery,
    access: &FieldAccessContext,
) -> Result<AuthoritativeSearchResult, ApiError> {
    if resource == WORKFLOW_VERSION.resource {
        let label = workflow_label(query, access)?;
        let rows =
            authoritative_workspace::workflow_versions(client, org_id, query.company_id, access)
                .await?;
        return Ok(resolve_visible_versions(&rows, query.record_id, label));
    }
    let (sql, scope, columns, labels, label, filter_exact_label) =
        search_sql(resource, org_id, query, access)?;
    let mut rows = if by_resource(resource).is_some()
        || matches!(resource, "mrp-productions" | "stock-moves")
    {
        client
            .with_query_limits(MAX_ROWS + 1, 256 * 1024)
            .map_err(ApiError::internal)?
            .query_sql(&sql)
            .await
            .map_err(ApiError::internal)?
    } else {
        client.query_sql(&sql).await.map_err(ApiError::internal)?
    };
    if resource == POS_SESSION.resource {
        // Check the window before filtering by register. A partial set of
        // sessions cannot prove uniqueness in the requested company.
        if rows.len() > MAX_ROWS {
            return Ok(AuthoritativeSearchResult::Empty);
        }
        authoritative_workspace::bind_session_companies(
            client,
            &mut rows,
            org_id,
            query.company_id,
        )
        .await?;
    }
    Ok(resolve_rows(
        &rows,
        org_id,
        query,
        scope,
        columns,
        &labels,
        label,
        filter_exact_label,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn query() -> AuthoritativeSearchQuery {
        serde_json::from_value(json!({
            "companyId": 7,
            "label": "electricity",
            "date": "2024-04-09",
            "moveKind": "journal_entry",
            "posted": true,
        }))
        .unwrap()
    }

    fn access() -> FieldAccessContext {
        FieldAccessContext {
            organization_id: 42,
            role_id: 1,
            role_permissions: vec!["account_move:read".into()],
            ..FieldAccessContext::default()
        }
    }

    #[test]
    fn workflow_labels_require_field_access_and_cannot_guess_between_versions() {
        let request: AuthoritativeSearchQuery =
            serde_json::from_value(json!({"companyId":7,"label":"Approve"})).unwrap();
        let mut context = access();
        assert!(workflow_label(&request, &context).is_err());
        context.role_permissions = vec!["workflow_version:read".into()];
        let label = workflow_label(&request, &context).unwrap();
        let rows = [
            json!({"id":8,"name":"Approve invoices"}),
            json!({"id":9,"name":"Approve"}),
            json!({"id":10,"name":"Approve"}),
        ];
        assert_eq!(
            resolve_visible_versions(&rows[..1], None, label),
            AuthoritativeSearchResult::Empty
        );
        assert_eq!(
            resolve_visible_versions(&rows[..2], None, label),
            AuthoritativeSearchResult::Match { id: 9 }
        );
        assert_eq!(
            resolve_visible_versions(&rows, None, label),
            AuthoritativeSearchResult::Ambiguous
        );
        assert_eq!(
            resolve_visible_versions(&rows, Some(10), None),
            AuthoritativeSearchResult::Match { id: 10 }
        );
        context.field_permissions.push(
            serde_json::from_value(json!({
                "organizationId":42,"roleId":1,"resource":"workflow-versions",
                "action":"read","allowedFields":["company_id", "version"]
            }))
            .unwrap(),
        );
        assert!(workflow_label(&request, &context).is_err());
    }

    #[test]
    fn live_workspace_labels_use_exact_native_fields_and_reject_hidden_labels() {
        let query: AuthoritativeSearchQuery = serde_json::from_value(json!({
            "companyId": 7, "label": "Kigali's order 19"
        }))
        .unwrap();
        for (resource, field) in [
            ("projects", "name"),
            ("proposals", "title"),
            ("pos-sessions", "name"),
            ("mrp-productions", "origin"),
            ("stock-moves", "reference"),
        ] {
            let mut context = access();
            context.role_permissions = vec![
                format!("{}:read", registry_get(resource).unwrap().table),
                "pos_config:read".into(),
            ];
            let (sql, _, _, labels, _, exact) = search_sql(resource, 42, &query, &context).unwrap();
            assert!(sql.ends_with(" LIMIT 65"));
            assert_eq!(labels, [field]);
            if matches!(resource, "mrp-productions" | "stock-moves") {
                assert!(exact);
                assert!(sql.contains(&format!(", {field} FROM ")));
                assert!(!sql.contains(&format!("{field} =")));
            } else {
                assert!(sql.contains(&format!("{field} = 'Kigali''s order 19'")));
            }
            if resource == "pos-sessions" {
                assert!(sql.contains("config_id FROM pos_session"));
                assert!(!sql.contains("company_id"));
            } else {
                assert!(sql.contains("company_id = 7"));
            }
            context.field_permissions.push(
                serde_json::from_value(json!({
                    "organizationId":42,"roleId":1,"resource":resource,"action":"read",
                    "allowedFields":["company_id", "config_id", "state"]
                }))
                .unwrap(),
            );
            assert!(search_sql(resource, 42, &query, &context).is_err());
        }
    }

    #[test]
    fn date_search_excludes_private_notes_and_checks_the_date_field() {
        for (resource, field) in [
            ("timesheets", "date"),
            ("leave-requests", "date_from"),
            ("pos-sessions", "start_at"),
        ] {
            let mut context = access();
            context.role_permissions = vec![
                format!("{}:read", registry_get(resource).unwrap().table),
                "pos_config:read".into(),
            ];
            let mut request: AuthoritativeSearchQuery = serde_json::from_value(json!({
                "companyId":7,"date":"2026-03-31"
            }))
            .unwrap();
            let (sql, ..) = search_sql(resource, 42, &request, &context).unwrap();
            assert!(sql.contains(&format!(
                "{field} >= '2026-03-31T00:00:00Z' AND {field} < '2026-04-01T00:00:00Z'"
            )));
            assert!(!sql.contains("employee_id") && !sql.contains("name"));
            assert_eq!(sql.contains("deleted_at"), resource == "leave-requests");
            if resource != "pos-sessions" {
                request.label = Some("private".into());
                assert!(search_sql(resource, 42, &request, &context).is_err());
                request.label = None;
            }
            context.field_permissions.push(
                serde_json::from_value(json!({
                    "organizationId":42,"roleId":1,"resource":resource,"action":"read",
                    "allowedFields":["company_id", "config_id", "state"]
                }))
                .unwrap(),
            );
            assert!(search_sql(resource, 42, &request, &context).is_err());
        }
    }

    #[test]
    fn exact_origin_search_never_uses_a_partial_label_or_arbitrary_first_id() {
        let input: AuthoritativeSearchQuery =
            serde_json::from_value(json!({"companyId":7,"label":"PO-1"})).unwrap();
        let columns = search_columns("mrp-productions").unwrap();
        let resolve = |rows: &[Value]| {
            resolve_rows(
                rows,
                42,
                &input,
                AuthoritativeResourceScope::OrganizationAndCompany,
                columns,
                &["origin"],
                Some("PO-1"),
                true,
            )
        };
        let row = |id, origin| json!({"organizationId":42,"companyId":7,"id":id,"origin":origin});
        assert_eq!(
            resolve(&[row(4, "PO-10")]),
            AuthoritativeSearchResult::Empty
        );
        assert_eq!(
            resolve(&[row(4, "PO-10"), row(5, "PO-1")]),
            AuthoritativeSearchResult::Match { id: 5 }
        );
        assert_eq!(
            resolve(&[row(4, "PO-1"), row(5, "PO-1")]),
            AuthoritativeSearchResult::Ambiguous
        );
        assert_eq!(
            resolve(&vec![row(4, "PO-1"); MAX_ROWS + 1]),
            AuthoritativeSearchResult::Empty
        );
    }

    #[test]
    fn journal_search_is_bounded_and_field_authorized() {
        let input = query();
        let mut access = access();
        let (sql, ..) = search_sql("account-moves", 42, &input, &access).unwrap();
        assert!(sql.contains("organization_id = 42 AND company_id = 7"));
        assert!(sql.contains("date >= '2024-04-09T00:00:00Z' AND date < '2024-04-10T00:00:00Z'"));
        assert!(sql.contains("move_type = 'Entry' AND state = 'Posted' LIMIT 65"));
        assert!(!sql.contains("electricity"));
        assert!(search_sql("account-moves", 41, &input, &access).is_err());
        access.field_permissions.push(
            serde_json::from_value(json!({
                "organizationId": 42, "roleId": 1, "resource": "account-moves",
                "action": "read", "allowedFields": ["name"]
            }))
            .unwrap(),
        );
        assert!(search_sql("account-moves", 42, &input, &access).is_err());
    }

    #[test]
    fn journal_id_search_retains_posting_and_date_constraints() {
        let mut input = query();
        input.label = None;
        input.record_id = Some(9);
        let (sql, ..) = search_sql("account-moves", 42, &input, &access()).unwrap();
        assert!(sql.contains("AND id = 9 AND date >= '2024-04-09T00:00:00Z'"));
        assert!(sql.contains("move_type = 'Entry' AND state = 'Posted'"));
    }

    #[test]
    fn unique_label_match_rejects_foreign_companies_and_ambiguity() {
        let input = query();
        let (_, scope, columns, labels, label, filter_exact_label) =
            search_sql("account-moves", 42, &input, &access()).unwrap();
        let resolve = |rows: &[Value]| {
            resolve_rows(
                rows,
                42,
                &input,
                scope,
                SearchColumns { ..columns },
                &labels,
                label,
                filter_exact_label,
            )
        };
        let local = json!({"id": 9, "organizationId": 42, "companyId": 7, "name": "Kicukiro electricity 2024-04-09 · row 4271"});
        let foreign =
            json!({"id": 10, "organizationId": 42, "companyId": 8, "name": "Electricity"});
        let second = json!({"id": 11, "organizationId": 42, "companyId": 7, "name": "Electricity"});
        assert_eq!(
            resolve(&[local.clone(), foreign]),
            AuthoritativeSearchResult::Match { id: 9 }
        );
        assert_eq!(
            resolve(&[local.clone(), second]),
            AuthoritativeSearchResult::Ambiguous
        );
        assert_eq!(resolve(&vec![local; 65]), AuthoritativeSearchResult::Empty);
    }
}
