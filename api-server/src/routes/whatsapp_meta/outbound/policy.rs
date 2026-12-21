//! Pure send eligibility; facts come from current canonical authority, not JSON input.
use std::collections::BTreeSet;

use anyhow::{bail, Result};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::protocol::{fingerprint, valid_asset_id};

pub(crate) const PERMITTED_RECIPIENTS_ENV: &str = "LUMIERE_WHATSAPP_PERMITTED_RECIPIENTS";
const MAX_TEMPLATE_PARAM_LEN: usize = 512;

/// Server-configured allowlist of permitted test / opted-in pilot recipients.
/// When configured, dispatch fails closed for any recipient not explicitly listed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct PermittedRecipients {
    allowed_digits: Option<BTreeSet<String>>,
}

impl PermittedRecipients {
    /// Unrestricted mode (used only when no pilot allowlist env var is configured).
    pub(crate) fn unrestricted() -> Self {
        Self {
            allowed_digits: None,
        }
    }

    /// Parse a comma-separated or JSON-array allowlist of E.164 / international digits.
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(Self::unrestricted());
        }
        let entries: Vec<String> = if trimmed.starts_with('[') {
            serde_json::from_str(trimmed)
                .map_err(|_| anyhow::anyhow!("invalid permitted WhatsApp recipient list"))?
        } else {
            trimmed
                .split(',')
                .map(|part| part.trim().to_owned())
                .filter(|part| !part.is_empty())
                .collect()
        };
        if entries.is_empty() || entries.len() > 1000 {
            bail!("permitted WhatsApp recipient list is empty or exceeds limit");
        }
        let mut allowed = BTreeSet::new();
        for entry in entries {
            let digits = normalize_recipient_digits(&entry)?;
            allowed.insert(digits);
        }
        Ok(Self {
            allowed_digits: Some(allowed),
        })
    }

    /// Load optional allowlist from `LUMIERE_WHATSAPP_PERMITTED_RECIPIENTS`.
    /// Malformed configuration fails closed.
    pub(crate) fn from_env() -> Result<Self> {
        match std::env::var(PERMITTED_RECIPIENTS_ENV) {
            Ok(raw) => Self::parse(&raw),
            Err(std::env::VarError::NotPresent) => Ok(Self::unrestricted()),
            Err(_) => bail!("invalid permitted WhatsApp recipient configuration"),
        }
    }

    pub(crate) fn allows(&self, recipient: &str) -> bool {
        let Ok(digits) = normalize_recipient_digits(recipient) else {
            return false;
        };
        match &self.allowed_digits {
            None => true,
            Some(allowed) => allowed.contains(&digits),
        }
    }
}

pub(crate) fn normalize_recipient_digits(value: &str) -> Result<String> {
    let trimmed = value.trim();
    let digits = trimmed.strip_prefix('+').unwrap_or(trimmed);
    if !(8..=15).contains(&digits.len())
        || digits.starts_with('0')
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        bail!("invalid WhatsApp recipient number");
    }
    Ok(digits.to_owned())
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TemplateParamKind {
    Text,
    Identifier,
    IsoDate,
    Amount,
    CurrencyCode,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TemplateSlotSpec {
    pub name: String,
    pub kind: TemplateParamKind,
    pub max_len: usize,
}

/// Validate structured template parameters against explicit slot definitions.
/// Prevents empty slots, control characters, nested placeholder injection,
/// invalid dates/amounts/currencies, and length overflow.
pub(crate) fn validate_template_parameters(
    slots: &[TemplateSlotSpec],
    parameters: &[String],
) -> Result<()> {
    if slots.len() > 20 || parameters.len() != slots.len() {
        bail!("template parameter count does not match declared slots");
    }
    for (index, (slot, value)) in slots.iter().zip(parameters.iter()).enumerate() {
        let position = index + 1;
        let max_len = slot.max_len.min(MAX_TEMPLATE_PARAM_LEN);
        if max_len == 0
            || value.trim().is_empty()
            || value.trim() != value
            || value.len() > max_len
            || value.chars().any(char::is_control)
            || value.contains("{{")
            || value.contains("}}")
        {
            bail!(
                "invalid template parameter at slot {position} ({})",
                slot.name
            );
        }
        match slot.kind {
            TemplateParamKind::Text => {}
            TemplateParamKind::Identifier => {
                if !value.chars().all(|ch| {
                    ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '#' | ' ')
                }) {
                    bail!(
                        "invalid identifier template parameter at slot {position} ({})",
                        slot.name
                    );
                }
            }
            TemplateParamKind::IsoDate => {
                if value.len() != 10
                    || value.starts_with("0000")
                    || NaiveDate::parse_from_str(value, "%Y-%m-%d").is_err()
                {
                    bail!(
                        "invalid ISO date template parameter at slot {position} ({})",
                        slot.name
                    );
                }
            }
            TemplateParamKind::Amount => {
                let (whole, frac) = value
                    .split_once('.')
                    .map_or((value.as_str(), None), |(w, f)| (w, Some(f)));
                let whole_clean = whole.strip_prefix('-').unwrap_or(whole);
                let digits_ok = |part: &str, max: usize| {
                    !part.is_empty()
                        && part.len() <= max
                        && part.bytes().all(|byte| byte.is_ascii_digit())
                };
                if !digits_ok(whole_clean, 15) || frac.is_some_and(|part| !digits_ok(part, 6)) {
                    bail!(
                        "invalid amount template parameter at slot {position} ({})",
                        slot.name
                    );
                }
            }
            TemplateParamKind::CurrencyCode => {
                if value.len() != 3 || !value.bytes().all(|byte| byte.is_ascii_uppercase()) {
                    bail!(
                        "invalid currency code template parameter at slot {position} ({})",
                        slot.name
                    );
                }
            }
        }
    }
    Ok(())
}

pub(crate) enum Content {
    Reply(String),
    Template {
        name: String,
        language: String,
        parameters: Vec<String>,
    },
}

pub(crate) struct ReviewedMessage {
    pub organization_id: u64,
    pub company_id: u64,
    pub account_id: u64,
    pub operational_message_id: u64,
    pub phone_number_id: String,
    pub recipient: String,
    pub review_digest: String,
    pub content: Content,
}

/// Not deserializable from browser or model input.
pub(crate) struct Eligibility {
    pub organization_id: u64,
    pub company_id: u64,
    pub account_id: u64,
    pub review_digest: String,
    pub approved_payload_digest: String,
    pub actor_can_send: bool,
    pub sender_active: bool,
    pub permitted_recipient: bool,
    pub explicit_opt_in: bool,
    pub opted_out: bool,
    pub quiet_hours_allow: bool,
    pub last_customer_message_seconds: Option<u64>,
    pub exact_meta_template_approved: bool,
    pub meta_approval_checked_at_seconds: Option<u64>,
}

pub(crate) trait FreshAuthorization {
    async fn refresh(&self, message: &ReviewedMessage) -> Result<Eligibility>;
}

pub(super) fn payload(message: &ReviewedMessage) -> Result<Value> {
    if !valid_asset_id(&message.phone_number_id)
        || !(8..=15).contains(&message.recipient.len())
        || message.recipient.starts_with('0')
        || !message.recipient.bytes().all(|byte| byte.is_ascii_digit())
    {
        bail!("invalid verified whatsapp addressing");
    }
    let mut result = json!({"messaging_product":"whatsapp","recipient_type":"individual",
        "to":message.recipient});
    match &message.content {
        Content::Reply(body) => {
            result["type"] = json!("text");
            result["text"] = json!({"body":body,"preview_url":false});
        }
        Content::Template {
            name,
            language,
            parameters,
        } => {
            let components = if parameters.is_empty() {
                vec![]
            } else {
                let parameters: Vec<_> = parameters
                    .iter()
                    .map(|text| json!({"type":"text","text":text}))
                    .collect();
                vec![json!({"type":"body","parameters":parameters})]
            };
            result["type"] = json!("template");
            result["template"] = json!({"name":name,"language":{"code":language},
                "components":components});
        }
    }
    Ok(result)
}

pub(crate) fn reviewed_payload_digest(message: &ReviewedMessage) -> Result<String> {
    Ok(fingerprint(&json!([
        message.phone_number_id,
        payload(message)?
    ])))
}

pub(crate) fn validate(message: &ReviewedMessage, current: &Eligibility, now: u64) -> Result<()> {
    let requested = (
        message.organization_id,
        message.company_id,
        message.account_id,
    );
    let authorized = (
        current.organization_id,
        current.company_id,
        current.account_id,
    );
    if requested.0 == 0
        || requested.1 == 0
        || requested.2 == 0
        || message.operational_message_id == 0
        || requested != authorized
        || message.review_digest != current.review_digest
        || message.review_digest.len() != 64
        || !message
            .review_digest
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || reviewed_payload_digest(message)? != current.approved_payload_digest
        || !current.actor_can_send
        || !current.sender_active
        || !current.permitted_recipient
        || !current.explicit_opt_in
        || current.opted_out
        || !current.quiet_hours_allow
    {
        bail!("whatsapp authority, consent or reviewed scope is no longer valid");
    }
    match &message.content {
        Content::Reply(body) => {
            let last = current
                .last_customer_message_seconds
                .filter(|last| *last <= now)
                .ok_or_else(|| anyhow::anyhow!("no verified customer service window"))?;
            if now - last >= 86400 || body.trim().is_empty() || body.len() > 4000 {
                bail!("whatsapp reply is outside its service window or body limit");
            }
        }
        Content::Template {
            name,
            language,
            parameters,
        } => {
            let fresh = current
                .meta_approval_checked_at_seconds
                .is_some_and(|checked| checked <= now && now - checked <= 60);
            if !current.exact_meta_template_approved
                || !fresh
                || name.is_empty()
                || language.is_empty()
                || parameters.len() > 20
                || parameters.iter().any(|value| value.len() > 4000)
            {
                bail!("exact current Meta template approval is required");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (ReviewedMessage, Eligibility) {
        let message = ReviewedMessage {
            organization_id: 1,
            company_id: 2,
            account_id: 3,
            operational_message_id: 4,
            phone_number_id: "123".into(),
            recipient: "250788123456".into(),
            review_digest: "a".repeat(64),
            content: Content::Reply("Thank you".into()),
        };
        let policy = Eligibility {
            organization_id: 1,
            company_id: 2,
            account_id: 3,
            review_digest: "a".repeat(64),
            approved_payload_digest: reviewed_payload_digest(&message).unwrap(),
            actor_can_send: true,
            sender_active: true,
            permitted_recipient: true,
            explicit_opt_in: true,
            opted_out: false,
            quiet_hours_allow: true,
            last_customer_message_seconds: Some(100),
            exact_meta_template_approved: false,
            meta_approval_checked_at_seconds: None,
        };
        (message, policy)
    }

    #[test]
    fn revoked_consent_authority_and_stale_review_fail_closed() {
        let (message, mut current) = fixture();
        assert!(validate(&message, &current, 101).is_ok());
        current.explicit_opt_in = false;
        assert!(validate(&message, &current, 101).is_err());
        current.explicit_opt_in = true;
        current.actor_can_send = false;
        assert!(validate(&message, &current, 101).is_err());
        current.actor_can_send = true;
        current.review_digest = "b".repeat(64);
        assert!(validate(&message, &current, 101).is_err());
    }

    #[test]
    fn changing_recipient_or_sender_invalidates_review() {
        let (mut message, current) = fixture();
        message.recipient = "250788123457".into();
        assert!(validate(&message, &current, 101).is_err());
        message.recipient = "250788123456".into();
        message.phone_number_id = "124".into();
        assert!(validate(&message, &current, 101).is_err());
    }

    #[test]
    fn reply_window_uses_customer_timestamp_not_callback_arrival() {
        let (message, current) = fixture();
        assert!(validate(&message, &current, 86499).is_ok());
        assert!(validate(&message, &current, 86500).is_err());
        assert!(validate(&message, &current, 99).is_err());
    }

    #[test]
    fn internal_approval_is_not_meta_template_approval() {
        let (mut message, mut current) = fixture();
        message.content = Content::Template {
            name: "invoice_ready".into(),
            language: "en".into(),
            parameters: vec!["INV-1".into()],
        };
        current.approved_payload_digest = reviewed_payload_digest(&message).unwrap();
        assert!(validate(&message, &current, 200).is_err());
        current.exact_meta_template_approved = true;
        current.meta_approval_checked_at_seconds = Some(200);
        assert!(validate(&message, &current, 200).is_ok());
        assert!(validate(&message, &current, 261).is_err());
    }

    #[test]
    fn inbound_stop_and_quiet_hours_override_valid_reviews() {
        let (message, mut current) = fixture();
        current.opted_out = true;
        assert!(validate(&message, &current, 101).is_err());
        current.opted_out = false;
        current.quiet_hours_allow = false;
        assert!(validate(&message, &current, 101).is_err());
        current.quiet_hours_allow = true;
        current.company_id = 99;
        assert!(validate(&message, &current, 101).is_err());
    }

    #[test]
    fn permitted_recipient_allowlist_blocks_unlisted_numbers_even_when_opted_in() {
        let allowlist = PermittedRecipients::parse("+250788123456, 250788654321").unwrap();
        assert!(allowlist.allows("250788123456"));
        assert!(allowlist.allows("+250788654321"));
        assert!(!allowlist.allows("250788000000"));
        assert!(!allowlist.allows("0250788123456"));
        let json_list = PermittedRecipients::parse(r#"["+250788123456"]"#).unwrap();
        assert!(json_list.allows("250788123456"));
        assert!(!json_list.allows("250788654321"));
        assert!(PermittedRecipients::parse("[]").is_err());

        let (message, mut current) = fixture();
        current.permitted_recipient = false;
        assert!(validate(&message, &current, 101).is_err());
    }

    #[test]
    fn structured_template_parameter_validation_checks_types_and_blocks_injection() {
        let slots = vec![
            TemplateSlotSpec {
                name: "store".into(),
                kind: TemplateParamKind::Identifier,
                max_len: 64,
            },
            TemplateSlotSpec {
                name: "business_date".into(),
                kind: TemplateParamKind::IsoDate,
                max_len: 10,
            },
            TemplateSlotSpec {
                name: "currency".into(),
                kind: TemplateParamKind::CurrencyCode,
                max_len: 3,
            },
            TemplateSlotSpec {
                name: "amount".into(),
                kind: TemplateParamKind::Amount,
                max_len: 20,
            },
        ];
        assert!(validate_template_parameters(
            &slots,
            &[
                "Store-Central".into(),
                "2026-05-14".into(),
                "RWF".into(),
                "485000".into()
            ]
        )
        .is_ok());
        assert!(validate_template_parameters(
            &slots,
            &[
                "Store {{2}}".into(),
                "2026-05-14".into(),
                "RWF".into(),
                "485000".into()
            ]
        )
        .is_err());
        assert!(validate_template_parameters(
            &slots,
            &[
                "Store-Central".into(),
                "2026-02-30".into(),
                "RWF".into(),
                "485000".into()
            ]
        )
        .is_err());
        assert!(validate_template_parameters(
            &slots,
            &[
                "Store-Central".into(),
                "2026-05-14".into(),
                "rwf".into(),
                "485000".into()
            ]
        )
        .is_err());
        assert!(validate_template_parameters(
            &slots,
            &[
                "Store-Central".into(),
                "2026-05-14".into(),
                "RWF".into(),
                "485k".into()
            ]
        )
        .is_err());
    }
}
