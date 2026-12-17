//! Validate both sides of the designer outbox link before the adapter sees
//! any record data. The queue job alone cannot supply fields or a destination.
use serde_json::Value;

pub(super) const RECORD_REFERENCE: &str = "workflow.record_reference";

pub(super) fn projection(private: &str, public: &str, instance_id: u64) -> Option<Value> {
    let mut envelope: Value = serde_json::from_str(private).ok()?;
    let body = envelope.get_mut("payload")?.take();
    if envelope != serde_json::from_str::<Value>(public).ok()?
        || envelope.get("instance_id")?.as_u64()? != instance_id
        || envelope.get("action_key")?.as_str()? != RECORD_REFERENCE
        || envelope.get("queue_name")?.as_str()? != super::QUEUE_NAME
        || envelope.get("job_type")?.as_str()? != super::JOB_TYPE
        || envelope.get("delivery_guarantee")?.as_str()? != "externally_idempotent"
        || envelope.get("effective_max_attempts")?.as_u64()? != 3
        || envelope.get("edge_id")?.as_u64()? == 0
        || envelope.get("token_id")?.as_u64()? == 0
        || envelope.get("expected_token_revision")?.as_u64().is_none()
        || envelope.get("company_id")?.as_u64()? == 0
        || envelope.as_object()?.len() != 11
        || !valid_body(&body)
    {
        return None;
    }
    Some(body)
}

fn valid_body(body: &Value) -> bool {
    let money_key = match body["subjectModel"].as_str() {
        Some("sale_order" | "purchase_order" | "account_move") => "amount_total",
        Some("account_payment") => "amount",
        _ => return false,
    };
    let valid_id = body["subjectId"]
        .as_str()
        .and_then(|id| id.parse::<u64>().ok())
        .is_some_and(|id| id > 0);
    body.as_object().is_some_and(|obj| obj.len() == 3)
        && valid_id
        && body["fields"].as_object().is_some_and(|fields| {
            fields.iter().all(|(key, value)| {
                if key == "state" {
                    return value.as_str().is_some_and(|state| {
                        (1..=64).contains(&state.len())
                            && state
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                    });
                }
                key == money_key
                    && value.as_object().is_some_and(|money| money.len() == 2)
                    && value["currency"].as_str().is_some_and(|code| {
                        code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_uppercase())
                    })
                    && value["minorUnits"]
                        .as_str()
                        .is_some_and(|amount| amount.parse::<i64>().is_ok())
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn envelopes(body: Value) -> (String, String) {
        let mut envelope = json!({
            "action_key": RECORD_REFERENCE, "company_id": 7,
            "delivery_guarantee": "externally_idempotent", "edge_id": 3,
            "effective_max_attempts": 3, "expected_token_revision": 0,
            "instance_id": 5, "job_type": "workflow.external_action",
            "payload": body, "queue_name": "workflow-external", "token_id": 2,
        });
        let private = envelope.to_string();
        envelope["payload"] = Value::Null;
        (private, envelope.to_string())
    }

    #[test]
    fn only_a_matching_private_envelope_can_supply_fields() {
        let body = json!({"subjectModel":"account_move", "subjectId":"12345", "fields":{
            "state":"Posted", "amount_total":{"currency":"USD","minorUnits":"9223372036854775807"}
        }});
        let (private, public) = envelopes(body.clone());
        assert_eq!(projection(&private, &public, 5), Some(body));
        assert!(projection(&private, &public, 6).is_none());
        assert!(projection(&private, &private, 5).is_none());
        assert!(projection(&public, &public, 5).is_none());
        let mut forged = serde_json::from_str::<Value>(&public).unwrap();
        forged["company_id"] = json!(8);
        assert!(projection(&private, &forged.to_string(), 5).is_none());
    }

    #[test]
    fn rejects_unknown_keys_wrong_model_or_imprecise_money() {
        let mut body = json!({"subjectModel":"account_payment","subjectId":"42","fields":{}});
        assert!(valid_body(&body));
        for fields in [
            json!({"amount_total":{"currency":"USD","minorUnits":"1"}}),
            json!({"amount":{"currency":"USD","minorUnits":1.0}}),
            json!({"state":"bad state"}),
            json!({"email":"no"}),
        ] {
            body["fields"] = fields;
            assert!(!valid_body(&body));
        }
        body["fields"] = json!({"amount":{"currency":"USD","minorUnits":"1"}});
        assert!(valid_body(&body));
        body["url"] = json!("forbidden");
        assert!(!valid_body(&body));
    }
}
