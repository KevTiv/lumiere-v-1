//! Only canonical group messages are eligible for consented group capture.
//! An ambiguous group marker is never a fallback to a direct conversation.
use super::*;

fn text<'a>(row: &'a Value, now: u64) -> Option<(&'a str, Item<'a>)> {
    let group = row["group_id"]
        .as_str()
        .filter(|id| meta_groups::valid_group_id(id))?;
    if row
        .get("recipient_type")
        .is_some_and(|kind| kind != "group")
        || row.get("groupId").is_some()
        || row.get("group").is_some()
        || group_scoped(&row["context"])
    {
        return None;
    }
    let item = Item::fields(row, false, now)?;
    Some((group, item))
}

pub(super) async fn handle_group(
    client: &StdbClient,
    binding: &Binding,
    row: &Value,
    is_status: bool,
    now: u64,
) -> Result<bool, ApiError> {
    if !crate::work_store::configured() {
        return Ok(false);
    }
    let org = binding.organization_id;
    let company = binding.company_id;
    let account = binding.account_id;
    if is_status {
        let Some((id, _)) = event_header(row, now) else {
            return Ok(false);
        };
        let Some(status) = delivery_status(row) else {
            return Ok(false);
        };
        if row["recipient_type"] != "group"
            || !row["recipient_id"]
                .as_str()
                .is_some_and(meta_groups::valid_group_id)
        {
            return Ok(false);
        }
        return meta_outbound::receipt(org, company, account, id, status).await;
    }

    let Some((group, item)) = text(row, now) else {
        return Ok(false);
    };
    let Kind::Text(body) = item.kind else {
        return Ok(false);
    };
    let number = meta_groups::Number::new(
        org,
        company,
        account,
        &binding.business_account_id,
        &binding.phone_number_id,
    );
    if !number.accepts(group, item.timestamp as i64).await?
        || !verify_principal(client, binding).await?
    {
        return Ok(false);
    }
    let Some(contact) = item.contact(client, binding).await? else {
        return Ok(false);
    };
    if !active_contact(client, binding, contact.id).await? {
        return Ok(false);
    }
    number
        .receive(
            group,
            meta_groups::Incoming {
                timestamp: item.timestamp as i64,
                wamid: item.id,
                contact: contact.id,
                phone_identity: contact.phone_id,
                body,
            },
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_group_text_with_an_unambiguous_participant_is_eligible() {
        let mut row = json!({"id":"wamid.g","group_id":"abc","from":"14155550101","timestamp":"1000",
            "type":"text","text":{"body":"count"}});
        assert!(Item::parse(&row, false, 1100).is_none());
        let (group, item) = text(&row, 1100).unwrap();
        assert_eq!(group, "abc");
        assert_eq!(item.phone, "14155550101");
        assert_eq!(item.id, "wamid.g");
        for (field, bad) in [
            ("group_id", ""),
            ("from", "username"),
            ("recipient_type", "individual"),
            ("type", "image"),
        ] {
            let mut malformed = row.clone();
            malformed[field] = json!(bad);
            assert!(text(&malformed, 1100).is_none());
        }
        row["context"] = json!({"group_id":"other"});
        assert!(text(&row, 1100).is_none());
    }
}
