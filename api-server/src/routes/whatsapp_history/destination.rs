//! Match an approved history item to its persisted ERP destination.
//! SQL projections include ownership and reference proofs only and never leave this route.

use super::{denied, model::Module, ApiError, TrustedOperationContext};
use crate::query_exec::row_u64;
use serde_json::Value;
use stdb_auth::{
    has_resource_read_permission, identity_sql_literal, permission_allowed, FieldAccessContext,
};
use stdb_client::StdbClient;

struct Destination {
    table: &'static str,
    resource: &'static str,
    fields: &'static str,
}

fn destination(module: Module) -> Option<Destination> {
    let (table, resource, fields) = match module {
        Module::Inventory => (
            "inventory_adjustment",
            "inventory-adjustments",
            "requested_by, name",
        ),
        Module::Purchasing => (
            "purchase_requisition",
            "purchase-requisitions",
            "user_id, origin",
        ),
        Module::Attendance => ("hr_attendance", "attendance", "source"),
        Module::Expense => ("hr_expense", "expenses", "client_request_id"),
        Module::Payment => ("account_payment", "account-payments", "create_uid"),
        Module::Calendar => ("calendar_event", "calendar-events", "created_by, metadata"),
        Module::Task => ("activity", "activities", "created_by, metadata, deleted_at"),
        Module::Pos | Module::Other => return None,
    };
    Some(Destination {
        table,
        resource,
        fields,
    })
}

fn permitted(access: &FieldAccessContext, module: Module) -> bool {
    destination(module).is_some_and(|dest| {
        // The native create_payment reducer names its action resource "payment".
        let create_resource = if module == Module::Payment {
            "payment"
        } else {
            dest.table
        };
        permission_allowed(access, create_resource, "create")
            && has_resource_read_permission(Some(access), dest.resource)
    })
}

pub(super) fn allowed(ctx: &TrustedOperationContext, module: Module) -> bool {
    permitted(ctx.field_access(), module)
}

fn field<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    row.get(camel).or_else(|| row.get(snake))
}

fn text<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    let cell = field(row, camel, snake)?;
    if let Some(value) = cell.as_str() {
        return Some(value);
    }
    let object = cell.as_object().filter(|o| o.len() == 1)?;
    let value = object.get("some").or_else(|| object.get("Some"))?;
    match value {
        Value::Array(values) if values.len() == 1 => values.first()?.as_str(),
        _ => value.as_str(),
    }
}

fn number(row: &Value, camel: &str, snake: &str, expected: u64) -> bool {
    matches!(row_u64(row, camel, snake), Ok(Some(id)) if id == expected)
}

fn actor_matches(row: &Value, camel: &str, snake: &str, actor: &str) -> bool {
    text(row, camel, snake)
        .and_then(|value| identity_sql_literal(value).ok())
        .is_some_and(|literal| &literal[2..] == actor)
}

fn valid_nonce(reference: &str, item: i64) -> bool {
    reference
        .strip_prefix(&format!("WA-{item}-"))
        .is_some_and(|nonce| {
            nonce.len() == 32 && nonce.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}

struct Proof<'a> {
    actor: &'a str,
    organization: u64,
    company: u64,
    module: Module,
    item: i64,
    record: u64,
}

impl Proof<'_> {
    fn organization_matches(&self, row: &Value) -> bool {
        number(row, "organizationId", "organization_id", self.organization)
    }

    fn company_matches(&self, row: &Value) -> bool {
        number(row, "companyId", "company_id", self.company)
    }

    fn company_specific(&self) -> bool {
        !matches!(self.module, Module::Calendar | Module::Task)
    }

    fn row_matches(&self, row: &Value) -> bool {
        if !self.organization_matches(row)
            || !number(row, "id", "id", self.record)
            || (self.company_specific() && !self.company_matches(row))
        {
            return false;
        }
        let item = self.item;
        match self.module {
            Module::Inventory => {
                actor_matches(row, "requestedBy", "requested_by", self.actor)
                    && row["name"]
                        .as_str()
                        .and_then(|name| name.rsplit_once(' '))
                        .is_some_and(|(_, reference)| valid_nonce(reference, item))
            }
            Module::Purchasing => {
                actor_matches(row, "userId", "user_id", self.actor)
                    && text(row, "origin", "origin").is_some_and(|origin| valid_nonce(origin, item))
            }
            Module::Expense => text(row, "clientRequestId", "client_request_id")
                .is_some_and(|id| id == format!("whatsapp-history:{item}")),
            Module::Attendance => row["source"] == format!("whatsapp-history:{item}"),
            Module::Payment => actor_matches(row, "createUid", "create_uid", self.actor),
            Module::Task | Module::Calendar => {
                let active = self.module != Module::Task
                    || field(row, "deletedAt", "deleted_at")
                        .is_some_and(|v| v.is_null() || v.get("none").is_some());
                active
                    && actor_matches(row, "createdBy", "created_by", self.actor)
                    && text(row, "metadata", "metadata")
                        .is_some_and(|id| id == format!("whatsapp-history:{item}"))
            }
            Module::Pos | Module::Other => false,
        }
    }

    fn audit_matches(&self, row: &Value, table: &str) -> bool {
        self.organization_matches(row)
            && self.company_matches(row)
            && number(row, "recordId", "record_id", self.record)
            && text(row, "tableName", "table_name") == Some(table)
            && row["action"] == "CREATE"
            && actor_matches(row, "userIdentity", "user_identity", self.actor)
    }

    fn payment_matches(&self, row: &Value, key: &str) -> bool {
        self.organization_matches(row)
            && self.company_matches(row)
            && number(row, "resultId", "result_id", self.record)
            && text(row, "resultTable", "result_table") == Some("account_payment")
            && text(row, "actionKind", "action_kind") == Some("create_payment")
            && text(row, "idempotencyKey", "idempotency_key") == Some(key)
            && actor_matches(row, "createdBy", "created_by", self.actor)
    }
}

/// # Errors
/// Denies a missing, ambiguous or mismatched destination without disclosing record data.
pub(super) async fn verify(
    ctx: &TrustedOperationContext,
    company: u64,
    module: Module,
    item: i64,
    record: u64,
    owner: &StdbClient,
) -> Result<(), ApiError> {
    if company == 0 || item <= 0 || record == 0 || !allowed(ctx, module) {
        return Err(denied());
    }
    let Destination { table, fields, .. } = destination(module).ok_or_else(denied)?;
    let organization = ctx.organization_id();
    let proof = Proof {
        actor: ctx.actor_identity(),
        organization,
        company,
        module,
        item,
        record,
    };
    // These tables are organization-scoped. The history reservation supplies
    // the company boundary for records with no company_id column.
    let (columns, filter) = if proof.company_specific() {
        ("company_id, ", format!(" AND company_id = {company}"))
    } else {
        ("", String::new())
    };
    let rows = ctx.client().query_sql(&format!(
        "SELECT id, organization_id, {columns}{fields} FROM {table} WHERE organization_id = {organization} AND id = {record}{filter}"
    )).await.map_err(|_| denied())?;
    if !matches!(rows.as_slice(), [row] if proof.row_matches(row)) {
        return Err(denied());
    }

    match module {
        Module::Expense | Module::Attendance => {
            // Neither table stores a creator. Their native CREATE audit supplies it.
            // company_id is optional on audit_log and must be checked after decoding.
            let audits = ctx.client().query_sql(&format!(
                "SELECT organization_id, company_id, table_name, record_id, action, user_identity FROM audit_log \
                 WHERE organization_id = {organization} AND table_name = '{table}' AND record_id = {record} AND action = 'CREATE'"
            )).await.map_err(|_| denied())?;
            if !matches!(audits.as_slice(), [row] if proof.audit_matches(row, table)) {
                return Err(denied());
            }
        }
        Module::Payment => {
            // Only the private idempotency receipt requires owner access. Never
            // store a history reference in a customer-facing payment memo.
            let key = format!("create-payment:whatsapp-history:{item}");
            let receipts = owner.query_sql(&format!(
                "SELECT organization_id, company_id, action_kind, idempotency_key, result_table, result_id, created_by \
                 FROM accounting_operation_receipt WHERE organization_id = {organization} AND company_id = {company} \
                 AND action_kind = 'create_payment' AND idempotency_key = '{key}'"
            )).await.map_err(|_| denied())?;
            if !matches!(receipts.as_slice(), [row] if proof.payment_matches(row, &key)) {
                return Err(denied());
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ACTOR: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const TAG: &str = "WA-31-0123456789abcdef0123456789abcdef";

    fn proof(module: Module) -> Proof<'static> {
        Proof {
            actor: ACTOR,
            organization: 2,
            company: 9,
            module,
            item: 31,
            record: 44,
        }
    }

    #[test]
    fn read_and_create_are_required_even_for_approved_items() {
        let mut access = FieldAccessContext::default();
        access.role_permissions.push("calendar_event:read".into());
        assert!(!permitted(&access, Module::Calendar));
        access.role_permissions.push("calendar_event:create".into());
        assert!(permitted(&access, Module::Calendar));
        assert!(!permitted(&access, Module::Task));
        access.is_superuser = true;
        assert!(!permitted(&access, Module::Pos));
        assert!(!permitted(&access, Module::Other));
    }

    #[test]
    fn nonce_and_destination_must_match_actor_company_org_and_item() {
        let inventory = proof(Module::Inventory);
        let mut row = json!({
            "organizationId":2,"companyId":9,"id":"44","name":format!("Stock count {TAG}"),
            "requestedBy":{"some":[format!("0x{}", ACTOR.to_uppercase())]}
        });
        assert!(inventory.row_matches(&row));
        for (field, wrong) in [
            ("id", json!(45)),
            ("organizationId", json!(3)),
            ("companyId", json!(10)),
            ("requestedBy", Value::Null),
            ("requestedBy", json!("b".repeat(64))),
            ("name", json!(format!("Count{TAG}"))),
            ("name", json!(format!("Count {TAG}x"))),
        ] {
            let mut changed = row.clone();
            changed[field] = wrong;
            assert!(!inventory.row_matches(&changed));
        }
        let requisition = proof(Module::Purchasing);
        row["userId"] = json!(ACTOR);
        row["origin"] = json!(TAG);
        assert!(requisition.row_matches(&row));
        for invalid in [
            TAG.replace("31-", "310-"),
            TAG.replace('f', "z"),
            TAG[1..].into(),
        ] {
            row["origin"] = json!(invalid);
            assert!(!requisition.row_matches(&row));
        }
    }

    #[test]
    fn employee_records_need_matching_source_and_native_creation_audit() {
        for (module, table) in [
            (Module::Expense, "hr_expense"),
            (Module::Attendance, "hr_attendance"),
        ] {
            let source = proof(module);
            let mut row = json!({"organization_id":2,"company_id":9,"id":44});
            assert!(!source.row_matches(&row));
            row[if module == Module::Expense {
                "client_request_id"
            } else {
                "source"
            }] = json!("whatsapp-history:31");
            assert!(source.row_matches(&row));
            let mut audit = json!({
                "organization_id":2,"company_id":{"some":[9]},"record_id":44,"table_name":table,
                "action":"CREATE","user_identity":ACTOR
            });
            assert!(source.audit_matches(&audit, table));
            audit["user_identity"] = json!("b".repeat(64));
            assert!(!source.audit_matches(&audit, table));
        }
    }

    #[test]
    fn payment_requires_a_scoped_creator_and_an_exact_private_receipt() {
        let payment = proof(Module::Payment);
        let key = "create-payment:whatsapp-history:31";
        let row = json!({"organizationId":2,"companyId":9,"id":44,"createUid":ACTOR});
        assert!(payment.row_matches(&row));
        let mut receipt = json!({
            "organizationId":2,"companyId":9,"resultId":"44","actionKind":"create_payment",
            "resultTable":"account_payment","createdBy":ACTOR,"idempotencyKey":key
        });
        assert!(payment.payment_matches(&receipt, key));
        assert!(!payment.payment_matches(&receipt, "create-payment:whatsapp-history:32"));
        receipt["resultId"] = json!(45);
        assert!(!payment.payment_matches(&receipt, key));
    }

    #[test]
    fn calendar_and_tasks_need_hidden_reference_and_creator() {
        let mut row = json!({"organizationId":2,"id":44,"createdBy":ACTOR,"metadata":"whatsapp-history:31","deletedAt":null});
        assert!(proof(Module::Calendar).row_matches(&row));
        assert!(proof(Module::Task).row_matches(&row));
        row["deletedAt"] = json!({"microsSinceUnixEpoch": 1});
        assert!(!proof(Module::Task).row_matches(&row));
        row["metadata"] = json!("whatsapp-history:310");
        assert!(!proof(Module::Calendar).row_matches(&row));
    }
}
