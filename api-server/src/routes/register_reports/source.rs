//! A pasted string is never a verified source. Re-read the exact inbox row and
//! match it to the provider callback receipt before every display or attachment.
use super::{forbidden, one, ApiError, Scope, TrustedOperationContext};
use serde::{Deserialize, Serialize};
use stdb_auth::{
    has_resource_field_projection_permission as projected, permission_allowed, FieldAccessContext,
};

/// CRM and Meta group rows use different key spaces. Only canonical strings
/// are accepted so every source has exactly one durable deduplication key.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(try_from = "String")]
pub(super) enum MessageId {
    Direct(u64),
    Group(i64),
    History(i64),
}

impl TryFrom<String> for MessageId {
    type Error = &'static str;

    fn try_from(raw: String) -> Result<Self, Self::Error> {
        let invalid = "invalid register message reference";
        let digits = raw
            .strip_prefix("group-")
            .or_else(|| raw.strip_prefix("history-"))
            .unwrap_or(&raw);
        let id = digits.parse::<u64>().map_err(|_| invalid)?;
        if id == 0 || digits != id.to_string() {
            return Err(invalid);
        }
        if raw.starts_with("history-") {
            Ok(Self::History(i64::try_from(id).map_err(|_| invalid)?))
        } else if raw.starts_with("group-") {
            Ok(Self::Group(i64::try_from(id).map_err(|_| invalid)?))
        } else {
            Ok(Self::Direct(id))
        }
    }
}

impl std::fmt::Display for MessageId {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Direct(id) => write!(out, "{id}"),
            Self::Group(id) => write!(out, "group-{id}"),
            Self::History(id) => write!(out, "history-{id}"),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    pub id: String,
    #[serde(skip)]
    pub provider_id: Option<String>,
    pub body: String,
    pub contact: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported: Option<super::imported::Approved>,
}

fn allowed(access: &FieldAccessContext, message: MessageId) -> bool {
    permission_allowed(access, "operational_message", "read")
        && permission_allowed(access, "contact", "read")
        && ["name", "deleted_at", "merge_target_id"]
            .iter()
            .all(|field| projected(Some(access), "contacts", field))
        && (matches!(message, MessageId::Group(_))
            || [
                (
                    "crm-conversation-messages",
                    &[
                        "conversation_id",
                        "direction",
                        "body",
                        "status",
                        "provider_message_id",
                    ][..],
                ),
                ("crm-conversations", &["contact_id", "channel"]),
            ]
            .iter()
            .all(|(resource, fields)| {
                fields
                    .iter()
                    .all(|field| projected(Some(access), resource, field))
            }))
}

pub(super) async fn lookup(
    ctx: &TrustedOperationContext,
    scope: &Scope,
    till: &super::Register,
) -> Result<Option<Source>, ApiError> {
    let Some(id) = scope.message_id else {
        return Ok(None);
    };
    if !matches!(id, MessageId::History(_)) && !allowed(ctx.field_access(), id) {
        return Err(forbidden());
    }
    let (provider_id, body, contact_id) = match id {
        MessageId::History(message) => {
            let item =
                crate::routes::whatsapp_history::approved_pos(ctx, scope.company_id, message)
                    .await?;
            return super::imported::preview(message, item, till).map(Some);
        }
        MessageId::Direct(message) => direct(ctx, scope, message).await?,
        MessageId::Group(message) => {
            crate::routes::meta_groups::report_source(ctx, scope.company_id, message).await?
        }
    };
    if contact_id == 0 || provider_id.trim().is_empty() || body.trim().is_empty() {
        return Err(forbidden());
    }
    let org = ctx.organization_id();
    // Contact.company_id is optional in STDB. SQL cannot compare the Option to a u64.
    let contact = one(ctx, &format!(
        "SELECT company_id, name, deleted_at, merge_target_id FROM contact WHERE organization_id = {org} AND id = {contact_id}"
    )).await?;
    let name = scoped_contact(&contact, scope.company_id).ok_or_else(forbidden)?;
    Ok(Some(Source {
        id: id.to_string(),
        provider_id: Some(provider_id),
        imported: None,
        body,
        contact: name.into(),
    }))
}

async fn direct(
    ctx: &TrustedOperationContext,
    scope: &Scope,
    id: u64,
) -> Result<(String, String, u64), ApiError> {
    let org = ctx.organization_id();
    let filter = format!(
        "organization_id = {org} AND company_id = {}",
        scope.company_id
    );
    let message = one(ctx, &format!(
        "SELECT conversation_id, direction, status, body, provider_message_id FROM crm_conversation_message WHERE {filter} AND id = {id}"
    )).await?;
    if message["direction"] != "inbound" || message["status"] != "received" {
        return Err(forbidden());
    }
    let provider_id = message["providerMessageId"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(forbidden)?;
    let body = message["body"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(forbidden)?;
    let thread_id = message["conversationId"].as_u64().ok_or_else(forbidden)?;
    let thread = one(ctx, &format!(
        "SELECT contact_id, channel, provider_account_id FROM crm_conversation WHERE {filter} AND id = {thread_id}"
    )).await?;
    if thread["channel"] != "WhatsApp" {
        return Err(forbidden());
    }
    let account_id = thread["providerAccountId"].as_u64().ok_or_else(forbidden)?;
    let contact_id = thread["contactId"].as_u64().ok_or_else(forbidden)?;
    let receipt = one(ctx, &format!(
        "SELECT event_kind FROM crm_provider_event_receipt WHERE organization_id = {org} AND provider_account_id = {account_id} AND conversation_id = {thread_id} AND conversation_message_id = {id}"
    )).await?;
    if receipt["eventKind"] != "inbound_message" {
        return Err(forbidden());
    }
    Ok((provider_id.into(), body.into(), contact_id))
}

fn scoped_contact(contact: &serde_json::Value, company: u64) -> Option<&str> {
    if contact["companyId"].as_u64() != Some(company)
        || !contact.get("deletedAt")?.is_null()
        || !contact.get("mergeTargetId")?.is_null()
    {
        return None;
    }
    contact["name"].as_str().filter(|s| !s.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn must_be_an_active_named_contact_in_the_operating_company() {
        let contact =
            json!({"companyId":4,"name":"Store lead","deletedAt":null,"mergeTargetId":null});
        assert_eq!(scoped_contact(&contact, 4), Some("Store lead"));
        assert_eq!(scoped_contact(&contact, 9), None);
        for (field, value) in [
            ("companyId", Value::Null),
            ("name", json!("")),
            ("deletedAt", json!(6)),
            ("mergeTargetId", json!(7)),
        ] {
            let mut changed = contact.clone();
            changed[field] = value;
            assert_eq!(scoped_contact(&changed, 4), None);
        }
    }

    #[test]
    fn linking_requires_both_inbox_and_contact_access() {
        let mut access = FieldAccessContext {
            organization_id: 7,
            role_permissions: vec!["operational_message:read".into()],
            ..Default::default()
        };
        for message in [MessageId::Direct(3), MessageId::Group(3)] {
            access.role_permissions = vec!["operational_message:read".into()];
            assert!(!allowed(&access, message));
            access.role_permissions.push("contact:read".into());
            assert!(allowed(&access, message));
            access.role_permissions.remove(0);
            assert!(!allowed(&access, message));
        }
    }

    #[test]
    fn report_query_accepts_only_canonical_direct_and_group_references() {
        let parse = |value: &str| {
            let uri = format!(
                "/register-reports/1?organizationId=42&companyId=5&configId=6&messageId={value}"
            )
            .parse()
            .unwrap();
            axum::extract::Query::<Scope>::try_from_uri(&uri)
                .ok()
                .and_then(|query| query.message_id)
        };
        assert_eq!(
            parse("18446744073709551615"),
            Some(MessageId::Direct(u64::MAX))
        );
        assert_eq!(
            parse("group-9223372036854775807"),
            Some(MessageId::Group(i64::MAX))
        );
        assert_eq!(
            parse("history-9223372036854775807"),
            Some(MessageId::History(i64::MAX))
        );
        for reference in [
            "history-0",
            "history-03",
            "history-9223372036854775808",
            "history-group-1",
            "",
            "0",
            "03",
            "group-0",
            "group-03",
            "group--3",
            "group-%2B3",
            "group-3.0",
            "group-9223372036854775808",
            "group-1&messageId=2",
        ] {
            assert_eq!(parse(reference), None, "{reference}");
        }
    }

    #[tokio::test]
    async fn one_callback_cannot_be_attached_to_two_sessions() {
        use super::super::{history, Register};
        let Some(mut client) = crate::work_store::test_connection().await else {
            return;
        };
        let tx = client.transaction().await.unwrap();
        let org = rand::random::<u64>();
        let grant:i64 = tx.query_one(
            "INSERT INTO work.meta_group_access
             (organization_id,company_id,account_id,business_account_id,phone_number_id,group_id,subject,enabled_by,updated_by)
             VALUES ($1,'6','3','2','1','group','Till','manager','manager') RETURNING id",
            &[&org.to_string()],
        ).await.unwrap().get(0);
        let message:i64 = tx.query_one(
            "INSERT INTO work.meta_group_message (grant_id,provider_message_id,contact_id,phone_identity_id,body,sent_at)
             VALUES ($1,'wamid.group','4','7','private till data',clock_timestamp()) RETURNING id",
            &[&grant],
        ).await.unwrap().get(0);
        let mut scope = Scope {
            organization_id: org,
            company_id: 6,
            config_id: 8,
            message_id: Some(MessageId::Direct(message as u64)),
        };
        let source = Source {
            id: message.to_string(),
            provider_id: Some("wamid.example".into()),
            imported: None,
            body: "private till data".into(),
            contact: "store manager".into(),
        };
        let mut till = Register {
            session_id: 1,
            currency_id: 2,
            code: "RWF".into(),
            decimals: 0,
            opening_minor: 50000,
            order_count: 1,
            order_ids: vec![8],
            method_ids: vec![3],
            open: true,
            closed: false,
            opener: true,
            net_cash: Some(460000),
        };
        let submit = || {
            serde_json::from_value::<history::Command>(json!({
            "action":"submit","expectedActor":"manager","expectedRevision":0,"currencyId":"2","code":"RWF","decimals":0,"openingMinor":50000,"orderCount":1,
            "entries":{"countedMinor":485000,"receiptsMinor":460000,"addedMinor":10000,"removedMinor":30000,"fromPayments":true}
        })).unwrap()
        };
        history::append(&tx, &scope, &till, "manager", Some(&source), submit())
            .await
            .unwrap();
        let saved = history::read(tx.client(), &scope, till.session_id)
            .await
            .unwrap();
        assert_eq!(saved[0]["linkedWhatsApp"], true);
        let visible = saved[0].to_string();
        assert!(!visible.contains(source.provider_id.as_deref().unwrap()));
        assert!(!visible.contains(&source.body));
        assert!(!visible.contains(&source.contact));
        till.session_id = 2;
        assert!(matches!(
            history::append(&tx, &scope, &till, "manager", Some(&source), submit()).await,
            Err(ApiError::Conflict(_))
        ));
        // The group table and the direct inbox can allocate the same numeric row ID.
        scope.message_id = Some(MessageId::Group(message));
        let group = Source {
            id: format!("group-{message}"),
            provider_id: Some("wamid.group".into()),
            ..source
        };
        history::append(&tx, &scope, &till, "manager", Some(&group), submit())
            .await
            .unwrap();
        let row=tx.query_one(
            "SELECT source_message_id,snapshot FROM work.register_reports WHERE organization_id=$1 AND company_id='6' AND session_id='2'",
            &[&org.to_string()],
        ).await.unwrap();
        assert_eq!(row.get::<_, String>(0), group.id);
        let snapshot = row.get::<_, Value>(1).to_string();
        assert!(!snapshot.contains(&group.body));
        assert!(!snapshot.contains(&group.contact));
        tx.execute(
            "UPDATE work.meta_group_access SET disabled_at=clock_timestamp() WHERE id=$1",
            &[&grant],
        )
        .await
        .unwrap();
        till.session_id = 3;
        assert!(matches!(
            history::append(&tx, &scope, &till, "manager", Some(&group), submit()).await,
            Err(ApiError::Forbidden(_))
        ));
        tx.rollback().await.unwrap();
    }
}
