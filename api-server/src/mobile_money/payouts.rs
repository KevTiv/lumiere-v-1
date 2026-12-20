//! Outbound payouts with independent approval (SoD), per-transaction & daily
//! minor-unit limits, beneficiary review/allowlist verification, timeout ->
//! deterministic status inquiry (never blind retry), and linked receipt +
//! ledger + compensating entry integrity (PAY-04).
//!
//! Explicitly distinct from recording a ledger refund (`LedgerRefundRecording`
//! can never dispatch external money movement). Zero `.unwrap()` in production
//! code and zero locks held across `.await`.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;

use crate::mobile_money::crypto::{mask_secret, new_uuid_v4, sha256_hex};
use crate::mobile_money::providers::{capabilities_for, MobileMoneyProvider};
use crate::mobile_money::reconciliation::MILLIS_PER_DAY;

/// Explicitly separates actual outbound money transfer from ledger-only refund recording.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutboundMovementKind {
    /// Actual outbound funds transfer through a payment provider rail.
    ExternalPayout,
    /// Accounting/ledger refund recording only — NEVER dispatches external funds.
    LedgerRefundRecording,
}

/// Beneficiary allowlist review status. Only `Verified` beneficiaries may receive payouts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BeneficiaryReviewStatus {
    PendingReview,
    Verified,
    Suspended,
    Rejected,
}

/// Reviewed beneficiary allowlist entry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeneficiaryRecord {
    pub beneficiary_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub display_name: String,
    pub provider: MobileMoneyProvider,
    pub market: String,
    pub currency_code: String,
    pub destination_masked: String,
    pub destination_hash: String,
    pub review_status: BeneficiaryReviewStatus,
    pub reviewed_by: Option<String>,
    pub reviewed_at_ms: Option<i64>,
    pub review_note: Option<String>,
}

/// Company-scoped per-transaction and daily payout limit policy (integer minor units).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutLimitPolicy {
    pub organization_id: u64,
    pub company_id: u64,
    pub currency_code: String,
    pub per_transaction_limit_minor: i64,
    pub daily_limit_minor: i64,
}

/// Strict payout lifecycle state machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PayoutState {
    PendingApproval,
    Approved,
    Denied,
    Revoked,
    Dispatching,
    StatusInquiryRequired,
    Completed,
    Failed,
    Reversed,
}

impl PayoutState {
    /// Whether this payout counts against the company's daily limit budget.
    #[must_use]
    pub const fn consumes_daily_limit(self) -> bool {
        matches!(
            self,
            Self::PendingApproval
                | Self::Approved
                | Self::Dispatching
                | Self::StatusInquiryRequired
                | Self::Completed
        )
    }

    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Denied | Self::Revoked | Self::Completed | Self::Failed | Self::Reversed
        )
    }
}

/// Provider confirmation or failure receipt linked to a payout.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutProviderReceipt {
    pub provider: MobileMoneyProvider,
    pub provider_reference: String,
    pub financial_transaction_id: Option<String>,
    pub raw_status: String,
    pub amount_minor: i64,
    pub currency_code: String,
    pub verified_at_ms: i64,
    pub failure_reason: Option<String>,
}

/// Linked ledger entry or compensating reversal entry in minor units.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutLedgerLink {
    pub entry_id: u64,
    pub entry_ref: String,
    /// Positive for initial outbound disbursement posting; negative for compensating reversal.
    pub signed_amount_minor: i64,
    pub currency_code: String,
    pub posted_at_ms: i64,
}

/// Audit verification of provider receipt + ledger entry + compensating entry linkage.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutAccountingLinkage {
    pub verified: bool,
    pub net_ledger_impact_minor: i64,
    pub has_provider_receipt: bool,
    pub has_ledger_entry: bool,
    pub has_compensating_entry: bool,
    pub reason: String,
}

/// Canonical outbound payout record with full SoD, dispatch, inquiry, and accounting links.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayoutRecord {
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub movement_kind: OutboundMovementKind,
    pub provider: MobileMoneyProvider,
    pub market: String,
    pub currency_code: String,
    pub sandbox: bool,
    pub amount_minor: i64,
    pub beneficiary_id: String,
    pub beneficiary_display_name: String,
    pub beneficiary_destination_masked: String,
    pub idempotency_key: String,
    pub provider_reference: String,
    pub memo: String,
    pub requester_id: String,
    pub approver_id: Option<String>,
    pub denied_by: Option<String>,
    pub revoked_by: Option<String>,
    pub decision_reason: Option<String>,
    pub state: PayoutState,
    pub dispatch_attempts: u32,
    pub status_inquiry_attempts: u32,
    pub provider_receipt: Option<PayoutProviderReceipt>,
    pub ledger_entry: Option<PayoutLedgerLink>,
    pub compensating_entry: Option<PayoutLedgerLink>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug)]
pub struct UpsertBeneficiaryInput {
    pub organization_id: u64,
    pub company_id: u64,
    pub beneficiary_id: String,
    pub display_name: String,
    pub provider: MobileMoneyProvider,
    pub market: String,
    pub currency_code: String,
    pub destination: String,
    pub review_status: BeneficiaryReviewStatus,
    pub reviewed_by: Option<String>,
    pub review_note: Option<String>,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct CreatePayoutRequest {
    pub organization_id: u64,
    pub company_id: u64,
    pub movement_kind: OutboundMovementKind,
    pub provider: MobileMoneyProvider,
    pub market: String,
    pub currency_code: String,
    pub sandbox: bool,
    pub amount_minor: i64,
    pub beneficiary_id: String,
    pub requester_id: String,
    pub idempotency_key: Option<String>,
    pub memo: String,
    pub now_ms: i64,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum PayoutError {
    #[error("requester cannot self-approve their own payout (separation of duties required)")]
    SelfApprovalForbidden,
    #[error("actor lacks payout approval authority")]
    ApproverUnauthorized,
    #[error("beneficiary '{0}' is not registered in this company allowlist")]
    BeneficiaryNotFound(String),
    #[error("beneficiary '{0}' is not verified (status={1})")]
    BeneficiaryNotVerified(String, String),
    #[error("beneficiary scope mismatch: {0}")]
    BeneficiaryMismatch(String),
    #[error("payout limit policy is not configured for company {0} currency {1}")]
    LimitPolicyMissing(u64, String),
    #[error("payout amount {amount_minor} exceeds per-transaction limit {limit_minor}")]
    PerTransactionLimitExceeded { amount_minor: i64, limit_minor: i64 },
    #[error("payout amount {amount_minor} plus daily used {used_minor} exceeds daily limit {limit_minor}")]
    DailyLimitExceeded {
        amount_minor: i64,
        used_minor: i64,
        limit_minor: i64,
    },
    #[error("ledger refund recording cannot dispatch external money movement; use ExternalPayout")]
    RefundRecordingCannotDispatch,
    #[error("blind retry is forbidden while payout is in status_inquiry_required; run status inquiry instead")]
    BlindRetryForbidden,
    #[error("invalid payout state transition: {0}")]
    InvalidStateTransition(String),
    #[error("provider payout unsupported: {0}")]
    ProviderUnsupported(String),
    #[error("payout #{0} not found")]
    PayoutNotFound(u64),
    #[error("validation error: {0}")]
    ValidationFailed(String),
    #[error("provider transport/dispatch error: {0}")]
    ProviderFailed(String),
}

/// Outcome returned by a provider payout dispatch attempt.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PayoutDispatchOutcome {
    Confirmed { receipt: PayoutProviderReceipt },
    AcceptedPending { provider_reference: String },
    Failed { receipt: PayoutProviderReceipt },
    TimedOut { reason: String },
}

/// Outcome returned by a deterministic provider status inquiry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PayoutInquiryOutcome {
    Confirmed { receipt: PayoutProviderReceipt },
    Pending { raw_status: String },
    Failed { receipt: PayoutProviderReceipt },
    Reversed { receipt: PayoutProviderReceipt },
}

/// Async external rail interface for payout dispatch and status inquiry.
pub trait PayoutDispatcher: Send + Sync {
    fn initiate_payout<'a>(
        &'a self,
        payout: &'a PayoutRecord,
    ) -> BoxFuture<'a, Result<PayoutDispatchOutcome, String>>;

    fn query_payout_status<'a>(
        &'a self,
        payout: &'a PayoutRecord,
    ) -> BoxFuture<'a, Result<PayoutInquiryOutcome, String>>;
}

/// Sandbox simulator dispatcher used by default HTTP routes when live payouts are off.
#[derive(Clone, Default)]
pub struct SandboxPayoutDispatcher;

impl PayoutDispatcher for SandboxPayoutDispatcher {
    fn initiate_payout<'a>(
        &'a self,
        payout: &'a PayoutRecord,
    ) -> BoxFuture<'a, Result<PayoutDispatchOutcome, String>> {
        Box::pin(async move {
            if !payout.sandbox {
                return Err(
                    "live outbound payout dispatch is disabled until field-test rail authorization is configured"
                        .to_string(),
                );
            }
            if payout
                .memo
                .to_ascii_lowercase()
                .contains("[simulate_timeout]")
            {
                return Ok(PayoutDispatchOutcome::TimedOut {
                    reason: "simulated upstream dispatch timeout; status inquiry required"
                        .to_string(),
                });
            }
            if payout.memo.to_ascii_lowercase().contains("[simulate_fail]") {
                return Ok(PayoutDispatchOutcome::Failed {
                    receipt: PayoutProviderReceipt {
                        provider: payout.provider,
                        provider_reference: payout.provider_reference.clone(),
                        financial_transaction_id: None,
                        raw_status: "FAILED".to_string(),
                        amount_minor: payout.amount_minor,
                        currency_code: payout.currency_code.clone(),
                        verified_at_ms: payout.updated_at_ms,
                        failure_reason: Some("simulated provider rejection".to_string()),
                    },
                });
            }
            Ok(PayoutDispatchOutcome::Confirmed {
                receipt: PayoutProviderReceipt {
                    provider: payout.provider,
                    provider_reference: payout.provider_reference.clone(),
                    financial_transaction_id: Some(format!(
                        "SBX-PAYOUT-{}",
                        &payout.provider_reference[..8.min(payout.provider_reference.len())]
                    )),
                    raw_status: "SUCCESSFUL".to_string(),
                    amount_minor: payout.amount_minor,
                    currency_code: payout.currency_code.clone(),
                    verified_at_ms: payout.updated_at_ms,
                    failure_reason: None,
                },
            })
        })
    }

    fn query_payout_status<'a>(
        &'a self,
        payout: &'a PayoutRecord,
    ) -> BoxFuture<'a, Result<PayoutInquiryOutcome, String>> {
        Box::pin(async move {
            if payout
                .memo
                .to_ascii_lowercase()
                .contains("[simulate_reverse]")
            {
                return Ok(PayoutInquiryOutcome::Reversed {
                    receipt: PayoutProviderReceipt {
                        provider: payout.provider,
                        provider_reference: payout.provider_reference.clone(),
                        financial_transaction_id: Some(format!(
                            "SBX-REV-{}",
                            &payout.provider_reference[..8.min(payout.provider_reference.len())]
                        )),
                        raw_status: "REVERSED".to_string(),
                        amount_minor: payout.amount_minor,
                        currency_code: payout.currency_code.clone(),
                        verified_at_ms: payout.updated_at_ms,
                        failure_reason: Some("reversed by provider after timeout".to_string()),
                    },
                });
            }
            Ok(PayoutInquiryOutcome::Confirmed {
                receipt: PayoutProviderReceipt {
                    provider: payout.provider,
                    provider_reference: payout.provider_reference.clone(),
                    financial_transaction_id: Some(format!(
                        "SBX-INQ-{}",
                        &payout.provider_reference[..8.min(payout.provider_reference.len())]
                    )),
                    raw_status: "SUCCESSFUL".to_string(),
                    amount_minor: payout.amount_minor,
                    currency_code: payout.currency_code.clone(),
                    verified_at_ms: payout.updated_at_ms,
                    failure_reason: None,
                },
            })
        })
    }
}

/// Verify provider receipt, ledger entry, and compensating entry linkage on a payout record.
#[must_use]
pub fn verify_accounting_linkage(payout: &PayoutRecord) -> PayoutAccountingLinkage {
    let has_receipt = payout.provider_receipt.is_some();
    let has_ledger = payout.ledger_entry.is_some();
    let has_comp = payout.compensating_entry.is_some();

    let ledger_amt = payout
        .ledger_entry
        .as_ref()
        .map_or(0, |l| l.signed_amount_minor);
    let comp_amt = payout
        .compensating_entry
        .as_ref()
        .map_or(0, |c| c.signed_amount_minor);
    let net_impact = ledger_amt.saturating_add(comp_amt);

    match payout.state {
        PayoutState::Completed => {
            let receipt_matches = payout.provider_receipt.as_ref().is_some_and(|r| {
                r.provider_reference == payout.provider_reference
                    && r.amount_minor == payout.amount_minor
                    && r.currency_code.eq_ignore_ascii_case(&payout.currency_code)
            });
            let ledger_matches = payout.ledger_entry.as_ref().is_some_and(|l| {
                l.signed_amount_minor == payout.amount_minor
                    && l.currency_code.eq_ignore_ascii_case(&payout.currency_code)
            });
            let ok =
                receipt_matches && ledger_matches && !has_comp && net_impact == payout.amount_minor;
            PayoutAccountingLinkage {
                verified: ok,
                net_ledger_impact_minor: net_impact,
                has_provider_receipt: has_receipt,
                has_ledger_entry: has_ledger,
                has_compensating_entry: has_comp,
                reason: if ok {
                    "completed payout linked to verified provider receipt and matching ledger entry"
                        .to_string()
                } else {
                    "completed payout missing matching provider receipt or ledger entry".to_string()
                },
            }
        }
        PayoutState::Failed | PayoutState::Reversed => {
            let receipt_linked = payout
                .provider_receipt
                .as_ref()
                .is_some_and(|r| r.provider_reference == payout.provider_reference);
            let balanced = if has_ledger {
                has_comp && net_impact == 0
            } else {
                !has_comp && net_impact == 0
            };
            let ok = receipt_linked && balanced;
            PayoutAccountingLinkage {
                verified: ok,
                net_ledger_impact_minor: net_impact,
                has_provider_receipt: has_receipt,
                has_ledger_entry: has_ledger,
                has_compensating_entry: has_comp,
                reason: if ok {
                    "failed/reversed payout linked to provider receipt with balanced compensating entry"
                        .to_string()
                } else {
                    "failed/reversed payout missing provider receipt or unbalanced compensating entry"
                        .to_string()
                },
            }
        }
        PayoutState::Denied
        | PayoutState::Revoked
        | PayoutState::PendingApproval
        | PayoutState::Approved => {
            let ok = !has_receipt && !has_ledger && !has_comp && net_impact == 0;
            PayoutAccountingLinkage {
                verified: ok,
                net_ledger_impact_minor: net_impact,
                has_provider_receipt: has_receipt,
                has_ledger_entry: has_ledger,
                has_compensating_entry: has_comp,
                reason: if ok {
                    "pre-dispatch or cancelled payout has zero external money movement".to_string()
                } else {
                    "unexpected ledger or receipt link on non-dispatched payout".to_string()
                },
            }
        }
        PayoutState::Dispatching | PayoutState::StatusInquiryRequired => PayoutAccountingLinkage {
            verified: has_ledger && !has_comp,
            net_ledger_impact_minor: net_impact,
            has_provider_receipt: has_receipt,
            has_ledger_entry: has_ledger,
            has_compensating_entry: has_comp,
            reason: "payout awaiting deterministic provider status confirmation".to_string(),
        },
    }
}

#[derive(Default)]
struct PayoutStoreInner {
    next_payout_id: u64,
    next_ledger_entry_id: u64,
    beneficiaries: BTreeMap<(u64, u64, String), BeneficiaryRecord>,
    limits: BTreeMap<(u64, u64, String), PayoutLimitPolicy>,
    payouts: BTreeMap<u64, PayoutRecord>,
    idempotency_index: BTreeMap<(u64, u64, String), u64>,
}

/// Thread-safe outbound payout governance and execution service.
#[derive(Clone, Default)]
pub struct PayoutService {
    inner: Arc<RwLock<PayoutStoreInner>>,
}

impl PayoutService {
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(RwLock::new(PayoutStoreInner {
                next_payout_id: 1,
                next_ledger_entry_id: 1000,
                ..PayoutStoreInner::default()
            })),
        }
    }

    pub async fn upsert_beneficiary(
        &self,
        input: UpsertBeneficiaryInput,
    ) -> Result<BeneficiaryRecord, PayoutError> {
        let beneficiary_id = input.beneficiary_id.trim().to_string();
        if beneficiary_id.is_empty() {
            return Err(PayoutError::ValidationFailed(
                "beneficiary_id is required".into(),
            ));
        }
        let display_name = input.display_name.trim().to_string();
        if display_name.is_empty() {
            return Err(PayoutError::ValidationFailed(
                "beneficiary display_name is required".into(),
            ));
        }
        let dest = input.destination.trim();
        if dest.len() < 5 {
            return Err(PayoutError::ValidationFailed(
                "beneficiary destination must be at least 5 characters".into(),
            ));
        }
        let market = input.market.trim().to_ascii_uppercase();
        let currency = input.currency_code.trim().to_ascii_uppercase();
        let caps = capabilities_for(input.provider);
        if !caps.supports_market_currency(&market, &currency, true) {
            return Err(PayoutError::ProviderUnsupported(format!(
                "{} does not support market '{}' with currency '{}'",
                caps.display_name, market, currency
            )));
        }
        let record = BeneficiaryRecord {
            beneficiary_id: beneficiary_id.clone(),
            organization_id: input.organization_id,
            company_id: input.company_id,
            display_name,
            provider: input.provider,
            market,
            currency_code: currency,
            destination_masked: mask_secret(dest),
            destination_hash: sha256_hex(dest.as_bytes()),
            review_status: input.review_status,
            reviewed_by: input.reviewed_by,
            reviewed_at_ms: Some(input.now_ms),
            review_note: input.review_note,
        };
        let mut guard = self.inner.write().await;
        guard.beneficiaries.insert(
            (input.organization_id, input.company_id, beneficiary_id),
            record.clone(),
        );
        Ok(record)
    }

    pub async fn set_limit_policy(
        &self,
        policy: PayoutLimitPolicy,
    ) -> Result<PayoutLimitPolicy, PayoutError> {
        if policy.per_transaction_limit_minor <= 0 {
            return Err(PayoutError::ValidationFailed(
                "per_transaction_limit_minor must be positive".into(),
            ));
        }
        if policy.daily_limit_minor < policy.per_transaction_limit_minor {
            return Err(PayoutError::ValidationFailed(
                "daily_limit_minor must be >= per_transaction_limit_minor".into(),
            ));
        }
        let currency = policy.currency_code.trim().to_ascii_uppercase();
        if currency.len() != 3 {
            return Err(PayoutError::ValidationFailed(
                "currency_code must be a 3-letter ISO code".into(),
            ));
        }
        let normalized = PayoutLimitPolicy {
            currency_code: currency.clone(),
            ..policy
        };
        let mut guard = self.inner.write().await;
        guard.limits.insert(
            (normalized.organization_id, normalized.company_id, currency),
            normalized.clone(),
        );
        Ok(normalized)
    }

    /// Create an outbound payout request. Rejects unverified beneficiaries,
    /// over-limit amounts, unsupported providers, and ledger-refund confusion.
    pub async fn request_payout(
        &self,
        req: CreatePayoutRequest,
    ) -> Result<PayoutRecord, PayoutError> {
        if req.movement_kind != OutboundMovementKind::ExternalPayout {
            return Err(PayoutError::RefundRecordingCannotDispatch);
        }
        if req.amount_minor <= 0 {
            return Err(PayoutError::ValidationFailed(
                "payout amount_minor must be strictly positive".into(),
            ));
        }
        let requester_id = req.requester_id.trim().to_string();
        if requester_id.is_empty() {
            return Err(PayoutError::ValidationFailed(
                "requester_id is required".into(),
            ));
        }
        let market = req.market.trim().to_ascii_uppercase();
        let currency = req.currency_code.trim().to_ascii_uppercase();
        let caps = capabilities_for(req.provider);
        if !caps.supports_payout(&market, &currency, req.sandbox) {
            return Err(PayoutError::ProviderUnsupported(format!(
                "{} payouts are not enabled for market '{}' currency '{}' in {} mode",
                caps.display_name,
                market,
                currency,
                if req.sandbox { "sandbox" } else { "live" }
            )));
        }

        let mut guard = self.inner.write().await;

        let idempotency_key = req
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(new_uuid_v4);
        if let Some(existing_id) = guard
            .idempotency_index
            .get(&(req.organization_id, req.company_id, idempotency_key.clone()))
            .copied()
        {
            if let Some(existing) = guard.payouts.get(&existing_id) {
                return Ok(existing.clone());
            }
        }

        let beneficiary = validate_beneficiary_locked(
            &guard,
            req.organization_id,
            req.company_id,
            &req.beneficiary_id,
            req.provider,
            &market,
            &currency,
        )?
        .clone();
        validate_limits_locked(
            &guard,
            req.organization_id,
            req.company_id,
            &currency,
            req.amount_minor,
            req.now_ms,
            None,
        )?;

        if guard.next_payout_id == 0 {
            guard.next_payout_id = 1;
        }
        let id = guard.next_payout_id;
        guard.next_payout_id += 1;

        let provider_reference = format!("payout-{}-{}-{}", req.company_id, id, new_uuid_v4());
        let record = PayoutRecord {
            id,
            organization_id: req.organization_id,
            company_id: req.company_id,
            movement_kind: OutboundMovementKind::ExternalPayout,
            provider: req.provider,
            market,
            currency_code: currency,
            sandbox: req.sandbox,
            amount_minor: req.amount_minor,
            beneficiary_id: beneficiary.beneficiary_id.clone(),
            beneficiary_display_name: beneficiary.display_name.clone(),
            beneficiary_destination_masked: beneficiary.destination_masked.clone(),
            idempotency_key: idempotency_key.clone(),
            provider_reference,
            memo: req.memo.trim().to_string(),
            requester_id,
            approver_id: None,
            denied_by: None,
            revoked_by: None,
            decision_reason: None,
            state: PayoutState::PendingApproval,
            dispatch_attempts: 0,
            status_inquiry_attempts: 0,
            provider_receipt: None,
            ledger_entry: None,
            compensating_entry: None,
            created_at_ms: req.now_ms,
            updated_at_ms: req.now_ms,
        };

        guard.payouts.insert(id, record.clone());
        guard
            .idempotency_index
            .insert((req.organization_id, req.company_id, idempotency_key), id);
        Ok(record)
    }

    /// Independent SoD approval: requester cannot self-approve.
    pub async fn approve_payout(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
        approver_id: &str,
        has_approval_authority: bool,
        now_ms: i64,
    ) -> Result<PayoutRecord, PayoutError> {
        if !has_approval_authority {
            return Err(PayoutError::ApproverUnauthorized);
        }
        let approver = approver_id.trim();
        if approver.is_empty() {
            return Err(PayoutError::ValidationFailed(
                "approver_id is required".into(),
            ));
        }

        let mut guard = self.inner.write().await;
        let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
        if payout.state != PayoutState::PendingApproval {
            return Err(PayoutError::InvalidStateTransition(format!(
                "cannot approve payout in state {:?}",
                payout.state
            )));
        }
        if payout.requester_id.eq_ignore_ascii_case(approver) {
            return Err(PayoutError::SelfApprovalForbidden);
        }
        payout.approver_id = Some(approver.to_string());
        payout.state = PayoutState::Approved;
        payout.updated_at_ms = now_ms;
        Ok(payout.clone())
    }

    /// Deny a pending payout. Terminal — money can never be dispatched.
    pub async fn deny_payout(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
        actor_id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<PayoutRecord, PayoutError> {
        let mut guard = self.inner.write().await;
        let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
        if !matches!(
            payout.state,
            PayoutState::PendingApproval | PayoutState::Approved
        ) {
            return Err(PayoutError::InvalidStateTransition(format!(
                "cannot deny payout in state {:?}",
                payout.state
            )));
        }
        payout.denied_by = Some(actor_id.trim().to_string());
        payout.decision_reason = Some(reason.trim().to_string());
        payout.state = PayoutState::Denied;
        payout.updated_at_ms = now_ms;
        Ok(payout.clone())
    }

    /// Revoke an approved or pending payout prior to dispatch. Terminal — never dispatches.
    pub async fn revoke_payout(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
        actor_id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<PayoutRecord, PayoutError> {
        let mut guard = self.inner.write().await;
        let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
        if !matches!(
            payout.state,
            PayoutState::PendingApproval | PayoutState::Approved
        ) {
            return Err(PayoutError::InvalidStateTransition(format!(
                "cannot revoke payout in state {:?}",
                payout.state
            )));
        }
        payout.revoked_by = Some(actor_id.trim().to_string());
        payout.decision_reason = Some(reason.trim().to_string());
        payout.state = PayoutState::Revoked;
        payout.updated_at_ms = now_ms;
        Ok(payout.clone())
    }

    /// Execute an approved payout via external dispatcher.
    ///
    /// Never blind-retries on `StatusInquiryRequired`, never dispatches denied/revoked/
    /// completed/failed payouts, and never holds any lock across `.await`.
    pub async fn execute_payout(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
        dispatcher: &dyn PayoutDispatcher,
        now_ms: i64,
    ) -> Result<PayoutRecord, PayoutError> {
        // Phase 1: Validate & transition Approved -> Dispatching under short write lock.
        let snapshot = {
            let mut guard = self.inner.write().await;
            let (
                movement_kind,
                state,
                approver_id,
                requester_id,
                provider,
                market,
                currency,
                sandbox,
                amount_minor,
                beneficiary_id,
            ) = {
                let p = get_scoped_payout_ref(&guard, organization_id, company_id, payout_id)?;
                (
                    p.movement_kind,
                    p.state,
                    p.approver_id.clone(),
                    p.requester_id.clone(),
                    p.provider,
                    p.market.clone(),
                    p.currency_code.clone(),
                    p.sandbox,
                    p.amount_minor,
                    p.beneficiary_id.clone(),
                )
            };

            if movement_kind != OutboundMovementKind::ExternalPayout {
                return Err(PayoutError::RefundRecordingCannotDispatch);
            }
            match state {
                PayoutState::Approved => {}
                PayoutState::StatusInquiryRequired => {
                    return Err(PayoutError::BlindRetryForbidden);
                }
                other => {
                    return Err(PayoutError::InvalidStateTransition(format!(
                        "cannot execute payout in state {other:?}; must be Approved"
                    )));
                }
            }
            let Some(approver) = approver_id else {
                return Err(PayoutError::InvalidStateTransition(
                    "payout missing independent approver".into(),
                ));
            };
            if approver.eq_ignore_ascii_case(&requester_id) {
                return Err(PayoutError::SelfApprovalForbidden);
            }
            let caps = capabilities_for(provider);
            if !caps.supports_payout(&market, &currency, sandbox) {
                return Err(PayoutError::ProviderUnsupported(format!(
                    "{} payouts unsupported for {market}/{currency}",
                    caps.display_name
                )));
            }
            validate_beneficiary_locked(
                &guard,
                organization_id,
                company_id,
                &beneficiary_id,
                provider,
                &market,
                &currency,
            )?;
            validate_limits_locked(
                &guard,
                organization_id,
                company_id,
                &currency,
                amount_minor,
                now_ms,
                Some(payout_id),
            )?;

            if guard.next_ledger_entry_id == 0 {
                guard.next_ledger_entry_id = 1000;
            }
            let ledger_id = guard.next_ledger_entry_id;
            guard.next_ledger_entry_id += 1;

            let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
            payout.state = PayoutState::Dispatching;
            payout.dispatch_attempts = payout.dispatch_attempts.saturating_add(1);
            payout.updated_at_ms = now_ms;
            if payout.ledger_entry.is_none() {
                payout.ledger_entry = Some(PayoutLedgerLink {
                    entry_id: ledger_id,
                    entry_ref: format!("JE-PAYOUT-{}-{ledger_id}", payout.id),
                    signed_amount_minor: payout.amount_minor,
                    currency_code: payout.currency_code.clone(),
                    posted_at_ms: now_ms,
                });
            }
            payout.clone()
        }; // Lock dropped before awaiting provider HTTP I/O!

        // Phase 2: Perform external dispatch without holding any lock.
        let outcome = dispatcher.initiate_payout(&snapshot).await;

        // Phase 3: Re-acquire write lock and record exact outcome + compensating entry on failure.
        let mut guard = self.inner.write().await;
        let next_comp_id = {
            if guard.next_ledger_entry_id == 0 {
                guard.next_ledger_entry_id = 1000;
            }
            let id = guard.next_ledger_entry_id;
            guard.next_ledger_entry_id += 1;
            id
        };
        let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
        payout.updated_at_ms = now_ms;

        match outcome {
            Ok(PayoutDispatchOutcome::Confirmed { receipt }) => {
                payout.provider_receipt = Some(receipt);
                payout.state = PayoutState::Completed;
                Ok(payout.clone())
            }
            Ok(PayoutDispatchOutcome::AcceptedPending { .. }) => {
                payout.state = PayoutState::StatusInquiryRequired;
                payout.decision_reason =
                    Some("accepted pending provider settlement; run status inquiry".into());
                Ok(payout.clone())
            }
            Ok(PayoutDispatchOutcome::TimedOut { reason }) => {
                payout.state = PayoutState::StatusInquiryRequired;
                payout.decision_reason = Some(reason);
                Ok(payout.clone())
            }
            Ok(PayoutDispatchOutcome::Failed { receipt }) => {
                payout.decision_reason = receipt.failure_reason.clone();
                payout.provider_receipt = Some(receipt);
                payout.state = PayoutState::Failed;
                ensure_compensating_entry(payout, next_comp_id, now_ms);
                Ok(payout.clone())
            }
            Err(transport_err) => {
                // Ambiguous transport error is treated identically to timeout: NEVER blind retry!
                payout.state = PayoutState::StatusInquiryRequired;
                payout.decision_reason = Some(format!(
                    "ambiguous dispatch error (status inquiry required): {transport_err}"
                ));
                Ok(payout.clone())
            }
        }
    }

    /// Deterministic provider status lookup for a payout in `StatusInquiryRequired` (or `Dispatching`).
    /// Never initiates a second money transfer.
    pub async fn inquire_payout_status(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
        dispatcher: &dyn PayoutDispatcher,
        now_ms: i64,
    ) -> Result<PayoutRecord, PayoutError> {
        let snapshot = {
            let guard = self.inner.read().await;
            let payout = get_scoped_payout_ref(&guard, organization_id, company_id, payout_id)?;
            if !matches!(
                payout.state,
                PayoutState::StatusInquiryRequired | PayoutState::Dispatching
            ) {
                return Err(PayoutError::InvalidStateTransition(format!(
                    "status inquiry is only valid for StatusInquiryRequired/Dispatching, got {:?}",
                    payout.state
                )));
            }
            payout.clone()
        }; // Lock dropped before `.await`!

        let outcome = dispatcher
            .query_payout_status(&snapshot)
            .await
            .map_err(PayoutError::ProviderFailed)?;

        let mut guard = self.inner.write().await;
        let next_comp_id = {
            if guard.next_ledger_entry_id == 0 {
                guard.next_ledger_entry_id = 1000;
            }
            let id = guard.next_ledger_entry_id;
            guard.next_ledger_entry_id += 1;
            id
        };
        let payout = get_scoped_payout_mut(&mut guard, organization_id, company_id, payout_id)?;
        payout.status_inquiry_attempts = payout.status_inquiry_attempts.saturating_add(1);
        payout.updated_at_ms = now_ms;

        match outcome {
            PayoutInquiryOutcome::Confirmed { receipt } => {
                payout.provider_receipt = Some(receipt);
                payout.state = PayoutState::Completed;
                payout.decision_reason = Some("confirmed via deterministic status inquiry".into());
            }
            PayoutInquiryOutcome::Pending { raw_status } => {
                payout.state = PayoutState::StatusInquiryRequired;
                payout.decision_reason =
                    Some(format!("provider status still pending: {raw_status}"));
            }
            PayoutInquiryOutcome::Failed { receipt } => {
                payout.decision_reason = receipt.failure_reason.clone();
                payout.provider_receipt = Some(receipt);
                payout.state = PayoutState::Failed;
                ensure_compensating_entry(payout, next_comp_id, now_ms);
            }
            PayoutInquiryOutcome::Reversed { receipt } => {
                payout.decision_reason = receipt.failure_reason.clone();
                payout.provider_receipt = Some(receipt);
                payout.state = PayoutState::Reversed;
                ensure_compensating_entry(payout, next_comp_id, now_ms);
            }
        }
        Ok(payout.clone())
    }

    pub async fn list_company_state(
        &self,
        organization_id: u64,
        company_id: u64,
    ) -> (
        Vec<PayoutRecord>,
        Vec<BeneficiaryRecord>,
        Vec<PayoutLimitPolicy>,
    ) {
        let guard = self.inner.read().await;
        let payouts = guard
            .payouts
            .values()
            .filter(|p| p.organization_id == organization_id && p.company_id == company_id)
            .cloned()
            .collect();
        let beneficiaries = guard
            .beneficiaries
            .values()
            .filter(|b| b.organization_id == organization_id && b.company_id == company_id)
            .cloned()
            .collect();
        let limits = guard
            .limits
            .values()
            .filter(|l| l.organization_id == organization_id && l.company_id == company_id)
            .cloned()
            .collect();
        (payouts, beneficiaries, limits)
    }

    pub async fn get_payout(
        &self,
        organization_id: u64,
        company_id: u64,
        payout_id: u64,
    ) -> Result<PayoutRecord, PayoutError> {
        let guard = self.inner.read().await;
        Ok(get_scoped_payout_ref(&guard, organization_id, company_id, payout_id)?.clone())
    }
}

fn ensure_compensating_entry(payout: &mut PayoutRecord, entry_id: u64, now_ms: i64) {
    if payout.ledger_entry.is_some() && payout.compensating_entry.is_none() {
        payout.compensating_entry = Some(PayoutLedgerLink {
            entry_id,
            entry_ref: format!("JE-PAYOUT-COMP-{}-{entry_id}", payout.id),
            signed_amount_minor: -payout.amount_minor,
            currency_code: payout.currency_code.clone(),
            posted_at_ms: now_ms,
        });
    }
}

fn get_scoped_payout_ref(
    inner: &PayoutStoreInner,
    organization_id: u64,
    company_id: u64,
    payout_id: u64,
) -> Result<&PayoutRecord, PayoutError> {
    inner
        .payouts
        .get(&payout_id)
        .filter(|p| p.organization_id == organization_id && p.company_id == company_id)
        .ok_or(PayoutError::PayoutNotFound(payout_id))
}

fn get_scoped_payout_mut(
    inner: &mut PayoutStoreInner,
    organization_id: u64,
    company_id: u64,
    payout_id: u64,
) -> Result<&mut PayoutRecord, PayoutError> {
    inner
        .payouts
        .get_mut(&payout_id)
        .filter(|p| p.organization_id == organization_id && p.company_id == company_id)
        .ok_or(PayoutError::PayoutNotFound(payout_id))
}

fn validate_beneficiary_locked<'a>(
    inner: &'a PayoutStoreInner,
    organization_id: u64,
    company_id: u64,
    beneficiary_id: &str,
    provider: MobileMoneyProvider,
    market: &str,
    currency: &str,
) -> Result<&'a BeneficiaryRecord, PayoutError> {
    let ben = inner
        .beneficiaries
        .get(&(
            organization_id,
            company_id,
            beneficiary_id.trim().to_string(),
        ))
        .ok_or_else(|| PayoutError::BeneficiaryNotFound(beneficiary_id.to_string()))?;
    if ben.review_status != BeneficiaryReviewStatus::Verified {
        return Err(PayoutError::BeneficiaryNotVerified(
            ben.beneficiary_id.clone(),
            format!("{:?}", ben.review_status),
        ));
    }
    if ben.provider != provider {
        return Err(PayoutError::BeneficiaryMismatch(format!(
            "beneficiary registered for {:?}, requested {:?}",
            ben.provider, provider
        )));
    }
    if !ben.market.eq_ignore_ascii_case(market) || !ben.currency_code.eq_ignore_ascii_case(currency)
    {
        return Err(PayoutError::BeneficiaryMismatch(format!(
            "beneficiary registered for {}/{}, requested {market}/{currency}",
            ben.market, ben.currency_code
        )));
    }
    Ok(ben)
}

fn validate_limits_locked(
    inner: &PayoutStoreInner,
    organization_id: u64,
    company_id: u64,
    currency: &str,
    amount_minor: i64,
    now_ms: i64,
    exclude_payout_id: Option<u64>,
) -> Result<(), PayoutError> {
    let policy = inner
        .limits
        .get(&(organization_id, company_id, currency.to_ascii_uppercase()))
        .ok_or_else(|| PayoutError::LimitPolicyMissing(company_id, currency.to_string()))?;

    if amount_minor > policy.per_transaction_limit_minor {
        return Err(PayoutError::PerTransactionLimitExceeded {
            amount_minor,
            limit_minor: policy.per_transaction_limit_minor,
        });
    }

    let utc_day = now_ms.div_euclid(MILLIS_PER_DAY);
    let used_today: i64 = inner
        .payouts
        .values()
        .filter(|p| {
            p.organization_id == organization_id
                && p.company_id == company_id
                && p.currency_code.eq_ignore_ascii_case(currency)
                && Some(p.id) != exclude_payout_id
                && p.state.consumes_daily_limit()
                && p.created_at_ms.div_euclid(MILLIS_PER_DAY) == utc_day
        })
        .fold(0_i64, |acc, p| acc.saturating_add(p.amount_minor));

    if used_today.saturating_add(amount_minor) > policy.daily_limit_minor {
        return Err(PayoutError::DailyLimitExceeded {
            amount_minor,
            used_minor: used_today,
            limit_minor: policy.daily_limit_minor,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Mutex;

    struct MockPayoutDispatcher {
        dispatch_calls: AtomicU32,
        inquiry_calls: AtomicU32,
        next_dispatch: Mutex<PayoutDispatchOutcome>,
        next_inquiry: Mutex<PayoutInquiryOutcome>,
    }

    impl MockPayoutDispatcher {
        fn new(dispatch: PayoutDispatchOutcome, inquiry: PayoutInquiryOutcome) -> Self {
            Self {
                dispatch_calls: AtomicU32::new(0),
                inquiry_calls: AtomicU32::new(0),
                next_dispatch: Mutex::new(dispatch),
                next_inquiry: Mutex::new(inquiry),
            }
        }
    }

    impl PayoutDispatcher for MockPayoutDispatcher {
        fn initiate_payout<'a>(
            &'a self,
            payout: &'a PayoutRecord,
        ) -> BoxFuture<'a, Result<PayoutDispatchOutcome, String>> {
            Box::pin(async move {
                self.dispatch_calls.fetch_add(1, Ordering::SeqCst);
                let mut outcome = self.next_dispatch.lock().expect("lock").clone();
                // Align receipt provider_reference with the payout's actual reference.
                match &mut outcome {
                    PayoutDispatchOutcome::Confirmed { receipt }
                    | PayoutDispatchOutcome::Failed { receipt } => {
                        receipt.provider_reference = payout.provider_reference.clone();
                    }
                    PayoutDispatchOutcome::AcceptedPending { provider_reference } => {
                        *provider_reference = payout.provider_reference.clone();
                    }
                    PayoutDispatchOutcome::TimedOut { .. } => {}
                }
                Ok(outcome)
            })
        }

        fn query_payout_status<'a>(
            &'a self,
            payout: &'a PayoutRecord,
        ) -> BoxFuture<'a, Result<PayoutInquiryOutcome, String>> {
            Box::pin(async move {
                self.inquiry_calls.fetch_add(1, Ordering::SeqCst);
                let mut outcome = self.next_inquiry.lock().expect("lock").clone();
                match &mut outcome {
                    PayoutInquiryOutcome::Confirmed { receipt }
                    | PayoutInquiryOutcome::Failed { receipt }
                    | PayoutInquiryOutcome::Reversed { receipt } => {
                        receipt.provider_reference = payout.provider_reference.clone();
                    }
                    PayoutInquiryOutcome::Pending { .. } => {}
                }
                Ok(outcome)
            })
        }
    }

    async fn setup_service() -> PayoutService {
        let svc = PayoutService::new();
        svc.set_limit_policy(PayoutLimitPolicy {
            organization_id: 1,
            company_id: 10,
            currency_code: "RWF".into(),
            per_transaction_limit_minor: 500_000,
            daily_limit_minor: 1_000_000,
        })
        .await
        .expect("policy");
        svc.upsert_beneficiary(UpsertBeneficiaryInput {
            organization_id: 1,
            company_id: 10,
            beneficiary_id: "ben-verified".into(),
            display_name: "Kigali Supplier Ltd".into(),
            provider: MobileMoneyProvider::MtnMomo,
            market: "RW".into(),
            currency_code: "RWF".into(),
            destination: "250788123456".into(),
            review_status: BeneficiaryReviewStatus::Verified,
            reviewed_by: Some("compliance-officer".into()),
            review_note: Some("KYC verified".into()),
            now_ms: 1_750_000_000_000,
        })
        .await
        .expect("verified beneficiary");
        svc.upsert_beneficiary(UpsertBeneficiaryInput {
            organization_id: 1,
            company_id: 10,
            beneficiary_id: "ben-pending".into(),
            display_name: "Unreviewed Vendor".into(),
            provider: MobileMoneyProvider::MtnMomo,
            market: "RW".into(),
            currency_code: "RWF".into(),
            destination: "250788999999".into(),
            review_status: BeneficiaryReviewStatus::PendingReview,
            reviewed_by: None,
            review_note: None,
            now_ms: 1_750_000_000_000,
        })
        .await
        .expect("pending beneficiary");
        svc
    }

    #[tokio::test]
    async fn pay04_self_approval_rejected_and_distinct_approver_succeeds_with_linked_receipt() {
        let svc = setup_service().await;
        let now = 1_750_000_100_000;

        // Distinct from refund recording: LedgerRefundRecording must be blocked from payout dispatch.
        assert_eq!(
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::LedgerRefundRecording,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 100_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("ref-refund-nope".into()),
                memo: "Should not dispatch".into(),
                now_ms: now,
            })
            .await,
            Err(PayoutError::RefundRecordingCannotDispatch)
        );

        let payout = svc
            .request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 250_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("payout-key-1".into()),
                memo: "Supplier invoice INV-1".into(),
                now_ms: now,
            })
            .await
            .expect("create payout");

        // Requester self-approval is rejected (SoD).
        assert_eq!(
            svc.approve_payout(1, 10, payout.id, "alice", true, now + 1000)
                .await,
            Err(PayoutError::SelfApprovalForbidden)
        );

        // Unauthorized approver is rejected.
        assert_eq!(
            svc.approve_payout(1, 10, payout.id, "bob", false, now + 1000)
                .await,
            Err(PayoutError::ApproverUnauthorized)
        );

        // Distinct authorized approver succeeds.
        let approved = svc
            .approve_payout(1, 10, payout.id, "bob", true, now + 2000)
            .await
            .expect("distinct approval");
        assert_eq!(approved.state, PayoutState::Approved);
        assert_eq!(approved.approver_id.as_deref(), Some("bob"));

        let dispatcher = MockPayoutDispatcher::new(
            PayoutDispatchOutcome::Confirmed {
                receipt: PayoutProviderReceipt {
                    provider: MobileMoneyProvider::MtnMomo,
                    provider_reference: String::new(),
                    financial_transaction_id: Some("FIN-PAYOUT-1".into()),
                    raw_status: "SUCCESSFUL".into(),
                    amount_minor: 250_000,
                    currency_code: "RWF".into(),
                    verified_at_ms: now + 3000,
                    failure_reason: None,
                },
            },
            PayoutInquiryOutcome::Pending {
                raw_status: "PENDING".into(),
            },
        );

        let completed = svc
            .execute_payout(1, 10, payout.id, &dispatcher, now + 3000)
            .await
            .expect("execute payout");
        assert_eq!(completed.state, PayoutState::Completed);
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 1);

        // Repeated retry after completion never sends money twice.
        assert!(matches!(
            svc.execute_payout(1, 10, payout.id, &dispatcher, now + 4000)
                .await,
            Err(PayoutError::InvalidStateTransition(_))
        ));
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 1);

        // Verify linked provider receipt + ledger entry.
        let linkage = verify_accounting_linkage(&completed);
        assert!(linkage.verified, "linkage failed: {}", linkage.reason);
        assert!(linkage.has_provider_receipt);
        assert!(linkage.has_ledger_entry);
        assert!(!linkage.has_compensating_entry);
        assert_eq!(linkage.net_ledger_impact_minor, 250_000);
    }

    #[tokio::test]
    async fn pay04_over_limit_and_unverified_beneficiary_blocked_fail_closed() {
        let svc = setup_service().await;
        let now = 1_750_000_200_000;

        // Unverified beneficiary blocked.
        assert!(matches!(
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 100_000,
                beneficiary_id: "ben-pending".into(),
                requester_id: "alice".into(),
                idempotency_key: None,
                memo: "Pending ben".into(),
                now_ms: now,
            })
            .await,
            Err(PayoutError::BeneficiaryNotVerified(_, _))
        ));

        // Unknown beneficiary blocked.
        assert!(matches!(
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 100_000,
                beneficiary_id: "ben-unknown".into(),
                requester_id: "alice".into(),
                idempotency_key: None,
                memo: "Unknown ben".into(),
                now_ms: now,
            })
            .await,
            Err(PayoutError::BeneficiaryNotFound(_))
        ));

        // Per-transaction limit exceeded (500_001 > 500_000).
        assert_eq!(
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 500_001,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: None,
                memo: "Over per-tx".into(),
                now_ms: now,
            })
            .await,
            Err(PayoutError::PerTransactionLimitExceeded {
                amount_minor: 500_001,
                limit_minor: 500_000
            })
        );

        // Daily limit exceeded: two 450_000 payouts succeed (900_000), third 200_000 blocked (> 1_000_000).
        for idx in 0..2 {
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 450_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some(format!("day-key-{idx}")),
                memo: "Within limit".into(),
                now_ms: now,
            })
            .await
            .expect("within daily limit");
        }
        assert_eq!(
            svc.request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 200_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("day-key-over".into()),
                memo: "Over daily limit".into(),
                now_ms: now,
            })
            .await,
            Err(PayoutError::DailyLimitExceeded {
                amount_minor: 200_000,
                used_minor: 900_000,
                limit_minor: 1_000_000
            })
        );
    }

    #[tokio::test]
    async fn pay04_timeout_routes_to_status_inquiry_never_blind_retry_and_links_compensating_entry()
    {
        let svc = setup_service().await;
        let now = 1_750_000_300_000;

        let payout = svc
            .request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 300_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("timeout-payout-1".into()),
                memo: "Timeout test".into(),
                now_ms: now,
            })
            .await
            .expect("create");
        svc.approve_payout(1, 10, payout.id, "bob", true, now + 1000)
            .await
            .expect("approve");

        let dispatcher = MockPayoutDispatcher::new(
            PayoutDispatchOutcome::TimedOut {
                reason: "gateway timeout after 30s".into(),
            },
            PayoutInquiryOutcome::Reversed {
                receipt: PayoutProviderReceipt {
                    provider: MobileMoneyProvider::MtnMomo,
                    provider_reference: String::new(),
                    financial_transaction_id: Some("FIN-REV-77".into()),
                    raw_status: "REVERSED".into(),
                    amount_minor: 300_000,
                    currency_code: "RWF".into(),
                    verified_at_ms: now + 5000,
                    failure_reason: Some("timed out at telco and reversed".into()),
                },
            },
        );

        let after_timeout = svc
            .execute_payout(1, 10, payout.id, &dispatcher, now + 2000)
            .await
            .expect("timeout handled deterministically");
        assert_eq!(after_timeout.state, PayoutState::StatusInquiryRequired);
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 1);

        // Blind retry MUST be rejected and MUST NOT trigger a second provider dispatch!
        assert_eq!(
            svc.execute_payout(1, 10, payout.id, &dispatcher, now + 3000)
                .await,
            Err(PayoutError::BlindRetryForbidden)
        );
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 1);

        // Deterministic status inquiry resolves the payout and links receipt + ledger + compensating entry.
        let resolved = svc
            .inquire_payout_status(1, 10, payout.id, &dispatcher, now + 5000)
            .await
            .expect("status inquiry");
        assert_eq!(resolved.state, PayoutState::Reversed);
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 1);
        assert_eq!(dispatcher.inquiry_calls.load(Ordering::SeqCst), 1);

        let linkage = verify_accounting_linkage(&resolved);
        assert!(linkage.verified, "linkage failed: {}", linkage.reason);
        assert!(linkage.has_provider_receipt);
        assert!(linkage.has_ledger_entry);
        assert!(linkage.has_compensating_entry);
        assert_eq!(linkage.net_ledger_impact_minor, 0);
    }

    #[tokio::test]
    async fn pay04_denial_and_revocation_never_send_money() {
        let svc = setup_service().await;
        let now = 1_750_000_400_000;
        let dispatcher = MockPayoutDispatcher::new(
            PayoutDispatchOutcome::Confirmed {
                receipt: PayoutProviderReceipt {
                    provider: MobileMoneyProvider::MtnMomo,
                    provider_reference: String::new(),
                    financial_transaction_id: Some("FIN-SHOULD-NOT-EXIST".into()),
                    raw_status: "SUCCESSFUL".into(),
                    amount_minor: 100_000,
                    currency_code: "RWF".into(),
                    verified_at_ms: now,
                    failure_reason: None,
                },
            },
            PayoutInquiryOutcome::Pending {
                raw_status: "PENDING".into(),
            },
        );

        // 1. Denied payout cannot be approved or dispatched.
        let p_denied = svc
            .request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 100_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("deny-key".into()),
                memo: "Deny me".into(),
                now_ms: now,
            })
            .await
            .expect("create denied");
        let denied = svc
            .deny_payout(
                1,
                10,
                p_denied.id,
                "bob",
                "duplicate vendor bill",
                now + 100,
            )
            .await
            .expect("deny");
        assert_eq!(denied.state, PayoutState::Denied);
        assert!(svc
            .approve_payout(1, 10, p_denied.id, "charlie", true, now + 200)
            .await
            .is_err());
        assert!(svc
            .execute_payout(1, 10, p_denied.id, &dispatcher, now + 300)
            .await
            .is_err());

        // 2. Approved then revoked payout cannot be dispatched.
        let p_revoked = svc
            .request_payout(CreatePayoutRequest {
                organization_id: 1,
                company_id: 10,
                movement_kind: OutboundMovementKind::ExternalPayout,
                provider: MobileMoneyProvider::MtnMomo,
                market: "RW".into(),
                currency_code: "RWF".into(),
                sandbox: true,
                amount_minor: 100_000,
                beneficiary_id: "ben-verified".into(),
                requester_id: "alice".into(),
                idempotency_key: Some("revoke-key".into()),
                memo: "Revoke me".into(),
                now_ms: now,
            })
            .await
            .expect("create revoked");
        svc.approve_payout(1, 10, p_revoked.id, "bob", true, now + 100)
            .await
            .expect("approve");
        let revoked = svc
            .revoke_payout(
                1,
                10,
                p_revoked.id,
                "bob",
                "bank details changed",
                now + 200,
            )
            .await
            .expect("revoke");
        assert_eq!(revoked.state, PayoutState::Revoked);
        assert!(svc
            .execute_payout(1, 10, p_revoked.id, &dispatcher, now + 300)
            .await
            .is_err());

        // Zero external dispatches across both denial and revocation.
        assert_eq!(dispatcher.dispatch_calls.load(Ordering::SeqCst), 0);
        assert!(verify_accounting_linkage(&denied).verified);
        assert!(verify_accounting_linkage(&revoked).verified);
    }
}
