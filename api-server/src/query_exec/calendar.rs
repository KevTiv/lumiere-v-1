//! Calendar HTTP and history reads use the same actor-scoped projection.
//! The realtime bridge emits invalidations only, so clients re-enter here.

use crate::error::ApiError;
use serde_json::Value;
use stdb_auth::{identity_sql_literal, resolve_http_sql_columns, FieldAccessContext};
use stdb_client::StdbClient;

use super::row_values::{row_identity_option_is, row_u64};

pub(super) async fn read_events(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    access: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    // The caller has already checked resource permission and CRM membership.
    let identity = identity_sql_literal(identity_hex).map_err(ApiError::Internal)?;
    let fields = resolve_http_sql_columns("calendar-events", access).map_err(ApiError::Internal)?;
    let sql = event_sql(organization_id, &fields);
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    project_events(&mut rows, organization_id, &identity[2..], &fields);
    Ok(rows)
}

fn event_sql(organization_id: u64, fields: &[String]) -> String {
    // SpacetimeDB cannot compare Option<Identity> to a scalar in SQL.
    // Always retrieve ownership and privacy together with the event. Hidden
    // policy columns are stripped before returning even a public record.
    let mut columns = fields.to_vec();
    for column in ["privacy", "user_id", "created_by"] {
        if !columns.iter().any(|field| field == column) {
            columns.push(column.to_owned());
        }
    }
    for field in &mut columns {
        if matches!(field.as_str(), "start" | "stop") {
            *field = format!("\"{field}\"");
        }
    }
    format!(
        "SELECT {} FROM calendar_event WHERE organization_id = {organization_id}",
        columns.join(", ")
    )
}

fn project_events(rows: &mut Vec<Value>, organization_id: u64, actor: &str, fields: &[String]) {
    let visible = |key| fields.iter().any(|field| field == key);
    let show_owner = visible("user_id");
    let show_creator = visible("created_by");
    let show_privacy = visible("privacy");
    rows.retain_mut(|row| {
        if !matches!(
            row_u64(row, "organizationId", "organization_id"), Ok(Some(id)) if id == organization_id
        ) {
            return false;
        }
        // Match CalendarEvent.user_id.unwrap_or(created_by) on the write path.
        let unassigned = row.get("userId").or_else(|| row.get("user_id")) == Some(&Value::Null);
        let owns = if unassigned {
            row_identity_option_is(row, "createdBy", "created_by", actor)
        } else {
            row_identity_option_is(row, "userId", "user_id", actor)
        };
        if !owns && row.get("privacy").and_then(Value::as_str) != Some("public") {
            return false;
        }
        let Some(data) = row.as_object_mut() else {
            return false;
        };
        if !show_owner {
            data.remove("userId");
            data.remove("user_id");
        } else if owns && unassigned {
            // Expose the caller's effective ownership for conflict checks,
            // without exposing another user's hidden creator identity.
            let key = if data.contains_key("userId") {
                "userId"
            } else {
                "user_id"
            };
            data.insert(key.into(), Value::String(actor.into()));
        }
        if !show_creator {
            data.remove("createdBy");
            data.remove("created_by");
        }
        if !show_privacy {
            data.remove("privacy");
        }
        true
    });
}

/// Legacy audit snapshots did not record event privacy. The organization log
/// keeps mutation evidence, while scoped history checks the source event.
pub(super) fn redact_audit_details(rows: &mut [Value]) {
    for row in rows {
        if row
            .get("tableName")
            .or_else(|| row.get("table_name"))
            .and_then(Value::as_str)
            == Some("calendar_event")
        {
            for key in ["oldValues", "newValues", "old_values", "new_values"] {
                if let Some(value) = row.get_mut(key) {
                    *value = Value::Null;
                }
            }
            for key in ["changedFields", "changed_fields"] {
                if let Some(value) = row.get_mut(key) {
                    *value = Value::Array(Vec::new());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn public_is_shared_and_restricted_events_require_the_effective_owner() {
        let fields = resolve_http_sql_columns("calendar-events", None).unwrap();
        let sql = event_sql(7, &fields);
        assert!(sql.contains("\"start\", \"stop\""));
        assert!(sql.contains("FROM calendar_event WHERE organization_id = 7"));
        assert_eq!(sql.matches("user_id").count(), 1);
        let actor = "ab".repeat(32);
        let other = "cd".repeat(32);
        let mut rows = vec![
            json!({"organizationId":7,"id":1,"privacy":"public","createdBy":other,"userId":null}),
            json!({"organizationId":7,"id":2,"privacy":"private","createdBy":actor,"userId":null}),
            json!({"organizationId":7,"id":3,"privacy":"confidential","createdBy":other,"userId":{"some":[format!("0x{}",actor.to_uppercase())]}}),
            json!({"organizationId":7,"id":4,"privacy":"private","createdBy":actor,"userId":other}),
            json!({"organizationId":7,"id":5,"privacy":"confidential","createdBy":other,"userId":null}),
            json!({"organizationId":7,"id":6,"privacy":"unexpected","userId":other}),
            json!({"organizationId":8,"id":7,"privacy":"public","userId":actor}),
            json!({"organizationId":7,"id":8,"privacy":"private","createdBy":actor}),
        ];
        project_events(&mut rows, 7, &actor, &fields);
        assert_eq!(
            rows.iter()
                .map(|r| r["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [1, 2, 3]
        );
        assert!(rows[0]["userId"].is_null());
        assert_eq!(rows[1]["userId"], actor);
        assert!(rows.iter().all(|r| r.get("createdBy").is_none()));
    }

    #[test]
    fn organization_audit_preserves_evidence_without_calendar_details() {
        let mut rows = vec![
            json!({"tableName":"calendar_event","action":"UPDATE","oldValues":"private","newValues":"other"}),
            json!({"table_name":"calendar_event","old_values":"private"}),
            json!({"tableName":"activity","oldValues":"unchanged"}),
        ];
        redact_audit_details(&mut rows);
        assert_eq!(
            rows[0],
            json!({"tableName":"calendar_event","action":"UPDATE","oldValues":null,"newValues":null})
        );
        assert!(rows[1]["old_values"].is_null());
        assert_eq!(rows[2]["oldValues"], "unchanged");

        let mut named = vec![
            json!({"table_name":"calendar_event","changed_fields":["privacy"],"user_identity":"0xab"}),
            json!({"table_name":"sale_order","changed_fields":["state"]}),
        ];
        redact_audit_details(&mut named);
        assert_eq!(
            named[0],
            json!({"table_name":"calendar_event","changed_fields":[],"user_identity":"0xab"})
        );
        assert_eq!(named[1]["changed_fields"], json!(["state"]));
    }

    #[test]
    fn restricted_fields_do_not_bypass_or_expose_privacy_controls() {
        let fields = vec!["id".into(), "organization_id".into(), "name".into()];
        let sql = event_sql(42, &fields);
        assert!(sql.contains("privacy, user_id, created_by"));
        let actor = "aa".repeat(32);
        let mut rows = vec![
            json!({"organization_id":42,"id":1,"name":"mine","user_id":null,"created_by":actor,"privacy":"private"}),
            json!({"organization_id":42,"id":2,"name":"hidden","user_id":null,"created_by":"someone","privacy":"private"}),
        ];
        project_events(&mut rows, 42, &actor, &fields);
        assert_eq!(
            rows,
            vec![json!({"organization_id":42,"id":1,"name":"mine"})]
        );
    }
}
