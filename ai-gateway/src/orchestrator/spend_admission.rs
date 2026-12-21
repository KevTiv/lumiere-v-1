//! H5b spend admission around provider completions.
//!
//! `SpendAdmittedLlm` wraps any `LlmCompletion` so each provider attempt is
//! reserved and durably accepted before dispatch, claimed once at dispatch, and
//! recorded plus settled afterwards. It is an internal seam for governed
//! routing; no HTTP handler or skill uses it yet.
//!
//! Per call the sequence is: reserve -> accept attempt -> claim dispatch ->
//! provider call -> record result -> settle. The attempt row is the provider
//! truth, so it is recorded before spend is settled; a settlement failure then
//! leaves a `succeeded` attempt against a `reserved` reservation, which is
//! unambiguous to reconcile.
//!
//! Failure policy:
//! - no budget, price snapshot or visible reservation: the provider is not called;
//! - an existing reservation or attempt for the key: the provider is not called,
//!   because recovering either row does not authorize redispatch;
//! - provider error or timeout: the attempt becomes `outcome_unknown` and the
//!   reservation stays reserved; neither is retried or settled here. The
//!   transport cannot tell a lost response from a provider that never ran, so
//!   no dispatch error is recorded as a definite `failed`;
//! - a definite unusable completion (length exhaustion, filtering, or
//!   malformed structured output): the attempt becomes `failed` with bounded
//!   metadata and its known usage is settled;
//! - usage above the reserved allowance: the module rejects the result and the
//!   error propagates with the attempt dispatched and the reservation reserved.

mod admitted_llm;
mod ledger;
mod reconcile;

#[cfg(test)]
#[path = "spend_admission_tests.rs"]
pub(crate) mod tests;

pub(super) use admitted_llm::{SpendAdmittedLlm, UnresolvedProviderAttempt};
pub(crate) use ledger::{SpendLedger, StdbSpendLedger};
pub(crate) use reconcile::ReconciledOutcome;
pub(super) use reconcile::{
    abandon_accepted_provider_spend, reconcile_provider_spend, spend_binding_for_profile,
    spend_binding_from_agent, AcceptedAttemptAbandonment, ProviderAttemptReconciliation,
    SpendBinding,
};
