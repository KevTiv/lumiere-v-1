//! Deterministic MSG-01 intake deduplication, preview -> confirm single-send,
//! revoked-consent pre-dispatch blocking, and timeout/uncertain receipt quarantine.
use std::collections::{BTreeMap, BTreeSet};

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::policy::{
    normalize_recipient_digits, validate_template_parameters, PermittedRecipients, TemplateSlotSpec,
};
use crate::routes::whatsapp_meta::protocol::{event_key, fingerprint};

const REPLY_WINDOW_SECONDS: u64 = 86_400;
const PREVIEW_TTL_SECONDS: u64 = 600;
const STOP_KEYWORDS: &[&str] = &["stop", "unsubscribe", "stop all", "arrêt", "arret"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum InboundIngestOutcome {
    Accepted {
        event_key: String,
        fingerprint: String,
        opted_out_triggered: bool,
    },
    DuplicateIgnored {
        event_key: String,
    },
    QuarantinedConflict {
        event_key: String,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OutboundReceiptState {
    Accepted,
    Rejected,
    QuarantinedUncertain,
    ReconciledDelivered,
    ReconciledNotSent,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReconciliationAuditEntry {
    pub occurred_at_epoch: u64,
    pub actor_id: String,
    pub action: String,
    pub reason: String,
    pub provider_message_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OutboundReceipt {
    pub effect_key: String,
    pub review_digest: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub account_id: u64,
    pub recipient_digits: String,
    pub source_event_id: String,
    pub body: String,
    pub state: OutboundReceiptState,
    pub provider_message_id: Option<String>,
    pub quarantine_reason: Option<String>,
    pub attempted_at_epoch: u64,
    pub audit: Vec<ReconciliationAuditEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplyPreview {
    pub review_digest: String,
    pub effect_key: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub account_id: u64,
    pub actor_id: String,
    pub recipient_digits: String,
    pub source_event_id: String,
    pub body: String,
    pub created_at_epoch: u64,
    pub expires_at_epoch: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum TransportAttempt {
    Accepted(String),
    Rejected(String),
    TimedOut(String),
    Uncertain(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ConfirmSendResult {
    Sent {
        effect_key: String,
        provider_message_id: String,
    },
    DuplicateBlocked {
        effect_key: String,
        existing_state: OutboundReceiptState,
    },
    QuarantinedUncertain {
        effect_key: String,
        reason: String,
    },
    Rejected {
        effect_key: String,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ReconcileDecision {
    ConfirmedDelivered {
        provider_message_id: String,
        reason: String,
    },
    ConfirmedNotSent {
        reason: String,
    },
}

#[derive(Clone, Debug)]
struct InboundRecord {
    fingerprint: String,
}

#[derive(Clone, Debug, Default)]
struct RecipientConsent {
    explicit_opt_in: bool,
    revoked: bool,
    quiet_hours_allow: bool,
    last_customer_epoch: Option<u64>,
}

/// Deterministic coordinator enforcing MSG-01 intake dedup, consent gating,
/// explicit preview -> confirm -> single send, and uncertain-receipt quarantine.
#[derive(Clone, Debug)]
pub(crate) struct DeliveryCoordinator {
    permitted_recipients: PermittedRecipients,
    inbound_events: BTreeMap<(u64, u64, String), InboundRecord>,
    quarantined_conflicts: BTreeSet<(u64, u64, String, String)>,
    consent: BTreeMap<(u64, u64, String), RecipientConsent>,
    previews: BTreeMap<String, ReplyPreview>,
    receipts: BTreeMap<(u64, u64, String), OutboundReceipt>,
}

impl DeliveryCoordinator {
    pub(crate) fn new(permitted_recipients: PermittedRecipients) -> Self {
        Self {
            permitted_recipients,
            inbound_events: BTreeMap::new(),
            quarantined_conflicts: BTreeSet::new(),
            consent: BTreeMap::new(),
            previews: BTreeMap::new(),
            receipts: BTreeMap::new(),
        }
    }

    pub(crate) fn set_consent(
        &mut self,
        organization_id: u64,
        company_id: u64,
        recipient: &str,
        explicit_opt_in: bool,
        quiet_hours_allow: bool,
    ) -> Result<()> {
        let digits = normalize_recipient_digits(recipient)?;
        let entry = self
            .consent
            .entry((organization_id, company_id, digits))
            .or_default();
        entry.explicit_opt_in = explicit_opt_in;
        entry.revoked = !explicit_opt_in;
        entry.quiet_hours_allow = quiet_hours_allow;
        Ok(())
    }

    /// Immediately revoke consent; invalidates all previously previewed/drafted replies.
    pub(crate) fn revoke_consent(
        &mut self,
        organization_id: u64,
        company_id: u64,
        recipient: &str,
    ) -> Result<()> {
        let digits = normalize_recipient_digits(recipient)?;
        let entry = self
            .consent
            .entry((organization_id, company_id, digits))
            .or_default();
        entry.explicit_opt_in = false;
        entry.revoked = true;
        Ok(())
    }

    /// Ingest a verified inbound webhook message with deterministic deduplication.
    pub(crate) fn ingest_inbound_message(
        &mut self,
        organization_id: u64,
        company_id: u64,
        account_id: u64,
        payload: &Value,
        now_epoch: u64,
    ) -> Result<InboundIngestOutcome> {
        let sender = payload
            .get("from")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("missing inbound sender"))?;
        let sender_digits = normalize_recipient_digits(sender)?;
        let timestamp_epoch = payload
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|ts| *ts > 0 && *ts <= now_epoch.saturating_add(60))
            .ok_or_else(|| anyhow::anyhow!("invalid inbound message timestamp"))?;
        let key = event_key("message", payload);
        let fp = fingerprint(payload);
        let scope_key = (organization_id, account_id, key.clone());

        if let Some(existing) = self.inbound_events.get(&scope_key) {
            if existing.fingerprint == fp {
                return Ok(InboundIngestOutcome::DuplicateIgnored { event_key: key });
            }
            self.quarantined_conflicts
                .insert((organization_id, account_id, key.clone(), fp));
            return Ok(InboundIngestOutcome::QuarantinedConflict {
                event_key: key,
                reason: "conflicting_provider_event".into(),
            });
        }

        self.inbound_events.insert(
            scope_key,
            InboundRecord {
                fingerprint: fp.clone(),
            },
        );

        let body = payload
            .pointer("/text/body")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let stopped = STOP_KEYWORDS
            .iter()
            .any(|keyword| body.trim().eq_ignore_ascii_case(keyword));
        let consent = self
            .consent
            .entry((organization_id, company_id, sender_digits))
            .or_default();
        consent.last_customer_epoch = Some(
            consent
                .last_customer_epoch
                .map_or(timestamp_epoch, |prev| prev.max(timestamp_epoch)),
        );
        if stopped {
            consent.revoked = true;
            consent.explicit_opt_in = false;
        }

        Ok(InboundIngestOutcome::Accepted {
            event_key: key,
            fingerprint: fp,
            opted_out_triggered: stopped,
        })
    }

    pub(crate) fn inbound_count(&self, organization_id: u64, account_id: u64) -> usize {
        self.inbound_events
            .keys()
            .filter(|(org, acc, _)| *org == organization_id && *acc == account_id)
            .count()
    }

    pub(crate) fn conflict_count(&self, organization_id: u64, account_id: u64) -> usize {
        self.quarantined_conflicts
            .iter()
            .filter(|(org, acc, _, _)| *org == organization_id && *acc == account_id)
            .count()
    }

    fn verify_live_eligibility(
        &self,
        organization_id: u64,
        company_id: u64,
        recipient_digits: &str,
        now_epoch: u64,
        requires_session_window: bool,
    ) -> Result<()> {
        if !self.permitted_recipients.allows(recipient_digits) {
            bail!("recipient is not in permitted WhatsApp allowlist");
        }
        let Some(consent) =
            self.consent
                .get(&(organization_id, company_id, recipient_digits.to_owned()))
        else {
            bail!("recipient lacks explicit WhatsApp opt-in consent");
        };
        if !consent.explicit_opt_in || consent.revoked {
            bail!("recipient WhatsApp consent is revoked or missing");
        }
        if !consent.quiet_hours_allow {
            bail!("recipient quiet hours block WhatsApp delivery");
        }
        if requires_session_window {
            let Some(last) = consent.last_customer_epoch else {
                bail!("no signed inbound customer message opens a 24h reply window");
            };
            if last > now_epoch || now_epoch - last >= REPLY_WINDOW_SECONDS {
                bail!("24h WhatsApp customer reply window has expired");
            }
        }
        Ok(())
    }

    /// Build a reviewed reply preview without sending.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn preview_reply(
        &mut self,
        organization_id: u64,
        company_id: u64,
        account_id: u64,
        actor_id: &str,
        recipient: &str,
        source_event_id: &str,
        body: &str,
        now_epoch: u64,
    ) -> Result<ReplyPreview> {
        let recipient_digits = normalize_recipient_digits(recipient)?;
        let trimmed = body.trim();
        if actor_id.trim().is_empty()
            || source_event_id.trim().is_empty()
            || trimmed.is_empty()
            || trimmed.len() > 4000
            || trimmed.contains('\0')
        {
            bail!("invalid reply preview parameters");
        }
        self.verify_live_eligibility(
            organization_id,
            company_id,
            &recipient_digits,
            now_epoch,
            true,
        )?;
        let effect = fingerprint(&json!([
            organization_id,
            company_id,
            account_id,
            recipient_digits,
            source_event_id,
            trimmed
        ]));
        if let Some(existing) = self
            .receipts
            .get(&(organization_id, company_id, effect.clone()))
        {
            if existing.state == OutboundReceiptState::QuarantinedUncertain {
                bail!("prior attempt is quarantined as uncertain; reconcile before taking action");
            }
        }
        let review_digest = fingerprint(&json!(["review", effect, actor_id, now_epoch]));
        let preview = ReplyPreview {
            review_digest: review_digest.clone(),
            effect_key: effect,
            organization_id,
            company_id,
            account_id,
            actor_id: actor_id.to_owned(),
            recipient_digits,
            source_event_id: source_event_id.to_owned(),
            body: trimmed.to_owned(),
            created_at_epoch: now_epoch,
            expires_at_epoch: now_epoch.saturating_add(PREVIEW_TTL_SECONDS),
        };
        self.previews.insert(review_digest, preview.clone());
        Ok(preview)
    }

    /// Preview a structured template message after validating all typed slots.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn preview_template(
        &mut self,
        organization_id: u64,
        company_id: u64,
        account_id: u64,
        actor_id: &str,
        recipient: &str,
        source_event_id: &str,
        template_body: &str,
        slots: &[TemplateSlotSpec],
        parameters: &[String],
        meta_approved: bool,
        now_epoch: u64,
    ) -> Result<ReplyPreview> {
        if !meta_approved {
            bail!("exact current Meta template approval is required");
        }
        validate_template_parameters(slots, parameters)?;
        let rendered = super::meta::render(template_body, parameters)?;
        let recipient_digits = normalize_recipient_digits(recipient)?;
        self.verify_live_eligibility(
            organization_id,
            company_id,
            &recipient_digits,
            now_epoch,
            false,
        )?;
        let effect = fingerprint(&json!([
            organization_id,
            company_id,
            account_id,
            recipient_digits,
            source_event_id,
            rendered
        ]));
        let review_digest = fingerprint(&json!(["template-review", effect, actor_id, now_epoch]));
        let preview = ReplyPreview {
            review_digest: review_digest.clone(),
            effect_key: effect,
            organization_id,
            company_id,
            account_id,
            actor_id: actor_id.to_owned(),
            recipient_digits,
            source_event_id: source_event_id.to_owned(),
            body: rendered,
            created_at_epoch: now_epoch,
            expires_at_epoch: now_epoch.saturating_add(PREVIEW_TTL_SECONDS),
        };
        self.previews.insert(review_digest, preview.clone());
        Ok(preview)
    }

    /// Confirm and dispatch a previously previewed reply exactly once.
    /// Re-verifies consent/allowlist/window immediately before transport call.
    pub(crate) fn confirm_and_send<F>(
        &mut self,
        review_digest: &str,
        actor_id: &str,
        now_epoch: u64,
        requires_session_window: bool,
        transport: F,
    ) -> Result<ConfirmSendResult>
    where
        F: FnOnce(&ReplyPreview) -> TransportAttempt,
    {
        let preview = self
            .previews
            .get(review_digest)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("review preview not found"))?;
        if preview.actor_id != actor_id {
            bail!("review belongs to another actor");
        }
        if now_epoch > preview.expires_at_epoch {
            bail!("reply preview expired; preview again before sending");
        }
        let receipt_key = (
            preview.organization_id,
            preview.company_id,
            preview.effect_key.clone(),
        );
        // Check existing receipt first: duplicate submissions or quarantined uncertain
        // receipts must never emit a second provider send.
        if let Some(existing) = self.receipts.get(&receipt_key) {
            if existing.state == OutboundReceiptState::QuarantinedUncertain {
                return Ok(ConfirmSendResult::QuarantinedUncertain {
                    effect_key: preview.effect_key,
                    reason: existing
                        .quarantine_reason
                        .clone()
                        .unwrap_or_else(|| "uncertain_delivery_quarantined".into()),
                });
            }
            if matches!(
                existing.state,
                OutboundReceiptState::Accepted | OutboundReceiptState::ReconciledDelivered
            ) {
                return Ok(ConfirmSendResult::DuplicateBlocked {
                    effect_key: preview.effect_key,
                    existing_state: existing.state.clone(),
                });
            }
        }
        // Any other active uncertain receipt for the same recipient+source blocks blind resend.
        let has_unresolved_quarantine = self.receipts.values().any(|receipt| {
            receipt.organization_id == preview.organization_id
                && receipt.company_id == preview.company_id
                && receipt.recipient_digits == preview.recipient_digits
                && receipt.source_event_id == preview.source_event_id
                && receipt.state == OutboundReceiptState::QuarantinedUncertain
        });
        if has_unresolved_quarantine {
            return Ok(ConfirmSendResult::QuarantinedUncertain {
                effect_key: preview.effect_key,
                reason: "unresolved_uncertain_receipt_blocks_resend".into(),
            });
        }

        // Re-check consent, opt-out, allowlist, and 24h window immediately before I/O.
        self.verify_live_eligibility(
            preview.organization_id,
            preview.company_id,
            &preview.recipient_digits,
            now_epoch,
            requires_session_window,
        )?;

        let attempt = transport(&preview);
        let (state, provider_id, quarantine_reason, result) = match attempt {
            TransportAttempt::Accepted(provider_message_id) => (
                OutboundReceiptState::Accepted,
                Some(provider_message_id.clone()),
                None,
                ConfirmSendResult::Sent {
                    effect_key: preview.effect_key.clone(),
                    provider_message_id,
                },
            ),
            TransportAttempt::Rejected(reason) => (
                OutboundReceiptState::Rejected,
                None,
                None,
                ConfirmSendResult::Rejected {
                    effect_key: preview.effect_key.clone(),
                    reason,
                },
            ),
            TransportAttempt::TimedOut(reason) | TransportAttempt::Uncertain(reason) => (
                OutboundReceiptState::QuarantinedUncertain,
                None,
                Some(reason.clone()),
                ConfirmSendResult::QuarantinedUncertain {
                    effect_key: preview.effect_key.clone(),
                    reason,
                },
            ),
        };

        let audit_action = match state {
            OutboundReceiptState::Accepted => "dispatched",
            OutboundReceiptState::Rejected => "rejected",
            OutboundReceiptState::QuarantinedUncertain => "quarantined_uncertain",
            _ => "recorded",
        };
        let receipt = OutboundReceipt {
            effect_key: preview.effect_key.clone(),
            review_digest: preview.review_digest.clone(),
            organization_id: preview.organization_id,
            company_id: preview.company_id,
            account_id: preview.account_id,
            recipient_digits: preview.recipient_digits.clone(),
            source_event_id: preview.source_event_id.clone(),
            body: preview.body.clone(),
            state,
            provider_message_id: provider_id.clone(),
            quarantine_reason: quarantine_reason.clone(),
            attempted_at_epoch: now_epoch,
            audit: vec![ReconciliationAuditEntry {
                occurred_at_epoch: now_epoch,
                actor_id: actor_id.to_owned(),
                action: audit_action.into(),
                reason: quarantine_reason.unwrap_or_else(|| "confirmed_dispatch".into()),
                provider_message_id: provider_id,
            }],
        };
        self.receipts.insert(receipt_key, receipt);
        Ok(result)
    }

    /// Explicitly reconcile a quarantined uncertain receipt after human/provider verification.
    pub(crate) fn reconcile_uncertain(
        &mut self,
        organization_id: u64,
        company_id: u64,
        effect_key: &str,
        actor_id: &str,
        decision: ReconcileDecision,
        now_epoch: u64,
    ) -> Result<&OutboundReceipt> {
        if actor_id.trim().is_empty() {
            bail!("reconciliation actor is required");
        }
        let key = (organization_id, company_id, effect_key.to_owned());
        let receipt = self
            .receipts
            .get_mut(&key)
            .ok_or_else(|| anyhow::anyhow!("receipt not found"))?;
        if receipt.state != OutboundReceiptState::QuarantinedUncertain {
            bail!("only quarantined uncertain receipts can be reconciled");
        }
        match decision {
            ReconcileDecision::ConfirmedDelivered {
                provider_message_id,
                reason,
            } => {
                if provider_message_id.trim().is_empty() || reason.trim().is_empty() {
                    bail!("provider message id and reason are required");
                }
                receipt.state = OutboundReceiptState::ReconciledDelivered;
                receipt.provider_message_id = Some(provider_message_id.clone());
                receipt.quarantine_reason = None;
                receipt.audit.push(ReconciliationAuditEntry {
                    occurred_at_epoch: now_epoch,
                    actor_id: actor_id.to_owned(),
                    action: "reconciled_delivered".into(),
                    reason: reason.trim().to_owned(),
                    provider_message_id: Some(provider_message_id),
                });
            }
            ReconcileDecision::ConfirmedNotSent { reason } => {
                if reason.trim().is_empty() {
                    bail!("reconciliation verification reason is required");
                }
                receipt.state = OutboundReceiptState::ReconciledNotSent;
                receipt.quarantine_reason = None;
                receipt.audit.push(ReconciliationAuditEntry {
                    occurred_at_epoch: now_epoch,
                    actor_id: actor_id.to_owned(),
                    action: "reconciled_not_sent".into(),
                    reason: reason.trim().to_owned(),
                    provider_message_id: None,
                });
            }
        }
        Ok(receipt)
    }

    pub(crate) fn receipt(
        &self,
        organization_id: u64,
        company_id: u64,
        effect_key: &str,
    ) -> Option<&OutboundReceipt> {
        self.receipts
            .get(&(organization_id, company_id, effect_key.to_owned()))
    }
}
