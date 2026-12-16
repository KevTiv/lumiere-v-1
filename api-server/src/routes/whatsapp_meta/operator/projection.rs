//! Fixed detail reads for dispatch. Generic list projections omit provider bindings
//! and consent facts, even for an administrator. Keep these fields local to this
//! route and enforce the actor's current resource and field rules.

use crate::error::ApiError;
use stdb_auth::{has_resource_field_read_permission, registry_get, FieldAccessContext};

#[derive(Clone, Copy)]
pub(super) enum Detail {
    Status,
    Message,
    Conversation,
    Contact,
    Identity,
    Operational,
    Consent,
    WarehouseReview,
    Reminder,
}

impl Detail {
    fn fields(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Status => (
                "crm-conversation-messages",
                &["status", "operational_message_id"],
            ),
            Self::Message => (
                "crm-conversation-messages",
                &[
                    "direction",
                    "body",
                    "status",
                    "conversation_id",
                    "operational_message_id",
                ],
            ),
            Self::Conversation => (
                "crm-conversations",
                &[
                    "contact_id",
                    "channel",
                    "status",
                    "phone_identity_id",
                    "provider_account_id",
                ],
            ),
            Self::Contact => ("contacts", &["deleted_at", "merge_target_id"]),
            Self::Identity => (
                "contact-phone-identities",
                &[
                    "contact_id",
                    "normalized_e164",
                    "archived_at",
                    "kind",
                    "verification_state",
                ],
            ),
            Self::Operational => (
                "operational-messages",
                &[
                    "contact_id",
                    "phone_identity_id",
                    "channel",
                    "status",
                    "message_batch_id",
                    "subject_model",
                    "subject_id",
                    "rendered_body",
                ],
            ),
            Self::Reminder => ("crm-conversation-messages", &["metadata", "created_by"]),
            Self::WarehouseReview => (
                "warehouse-sync-intents",
                &["op_type", "status", "create_uid", "metadata"],
            ),
            Self::Consent => (
                "contact-communication-preferences",
                &[
                    "contact_id",
                    "channel",
                    "opted_in",
                    "quiet_hours_start",
                    "quiet_hours_end",
                ],
            ),
        }
    }

    pub(super) fn query(
        self,
        access: &FieldAccessContext,
        company: u64,
        id: u64,
    ) -> Result<String, ApiError> {
        let (resource, fields) = self.fields();
        let org = access.organization_id;
        if org == 0
            || company == 0
            || id == 0
            || !fields
                .iter()
                .all(|field| has_resource_field_read_permission(Some(access), resource, field))
        {
            return Err(ApiError::Forbidden("message source is restricted".into()));
        }
        let entry = registry_get(resource)
            .ok_or_else(|| ApiError::Unavailable("message read contract is unavailable".into()))?;
        let (key, limit) = match self {
            Self::Consent => ("contact_id", 8),
            _ => ("id", 2),
        };
        Ok(format!(
            "SELECT id, organization_id, company_id, {} FROM {} WHERE organization_id = {org} AND company_id = {company} AND {key} = {id} LIMIT {limit}",
            fields.join(", "),
            entry.table,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stdb_auth::FieldPermissionLike;

    #[test]
    fn reviewed_dispatch_can_resolve_sender_and_consent_but_field_masks_win() {
        for (detail, field, predicate) in [
            (
                Detail::Conversation,
                "provider_account_id",
                "id = 41 LIMIT 2",
            ),
            (Detail::Consent, "opted_in", "contact_id = 41 LIMIT 8"),
            (Detail::Message, "body", "id = 41 LIMIT 2"),
        ] {
            let (resource, fields) = detail.fields();
            let mut access = FieldAccessContext {
                organization_id: 7,
                role_id: 9,
                ..Default::default()
            };
            assert!(detail.query(&access, 3, 41).is_err());
            access.role_permissions.push(format!("{resource}:read"));
            let sql = detail.query(&access, 3, 41).unwrap();
            assert!(sql.contains(field));
            assert!(sql.contains("organization_id = 7 AND company_id = 3"));
            assert!(sql.ends_with(predicate));
            access.field_permissions.push(FieldPermissionLike {
                id: None,
                organization_id: Some(7),
                role_id: Some(9),
                resource: resource.into(),
                action: "read".into(),
                allowed_fields: fields
                    .iter()
                    .copied()
                    .filter(|name| *name != field)
                    .map(str::to_owned)
                    .collect(),
                subject_user_hex: None,
                subject_role_id: None,
            });
            assert!(detail.query(&access, 3, 41).is_err());
            if matches!(detail, Detail::Message) {
                let status = Detail::Status.query(&access, 3, 41).unwrap();
                assert!(!status.contains("body"));
            }
        }
    }

    #[test]
    fn approved_details_are_scoped_even_for_superusers() {
        let access = FieldAccessContext {
            organization_id: 7,
            is_superuser: true,
            ..Default::default()
        };
        for detail in [
            Detail::Status,
            Detail::Message,
            Detail::Conversation,
            Detail::Identity,
            Detail::Contact,
            Detail::Operational,
            Detail::Consent,
            Detail::WarehouseReview,
            Detail::Reminder,
        ] {
            assert!(detail.query(&access, 0, 41).is_err());
            assert!(detail.query(&access, 3, 0).is_err());
            let sql = detail.query(&access, 3, 41).unwrap();
            assert!(sql.contains("organization_id = 7 AND company_id = 3"));
            assert!(!sql.contains('*'));
        }
    }
}
