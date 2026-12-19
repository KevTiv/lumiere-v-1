//! Private monthly expense summaries for `monthly_expense_review_v1`.
//!
//! Compile the original UTF-8 bytes before any JSON normalization. The 16 KiB
//! proposal can order three mandatory blocks. Its only condition tests whether
//! y3 is positive. Both arms are checked even if one will never be selected.
//!
//! | Slot | Type | Meaning in one native expense posting report |
//! | ---- | ---- | -------------------------------------------- |
//! | y1 | Count | Included expense lines |
//! | y2 | Money | Signed total at the envelope's currency and scale |
//! | y3 | Count | Posted or done expenses with no linked posted entry |
//! | y4 | Count | Standard lines flagged for missing receipts |
//!
//! Reports obtains one protected observation and rechecks access before
//! releasing the summary and source context to the initiating actor. The
//! authoring interface never receives the binding, errors or evidence.

use super::{common::ReportEnvelope, expense_posting::ExpensePostingReviewReportV1};

pub(crate) use binding::PrivateBinding;
pub(crate) use compiler::Object;

pub(super) mod binding;
pub(super) mod compiler;
#[cfg_attr(not(test), allow(dead_code))]
pub(super) mod lifecycle;
#[cfg_attr(not(test), allow(dead_code))]
pub(super) mod mcp;
pub(crate) mod program;

pub(super) const MONTHLY_PROPOSAL: &[u8] =
    include_bytes!("fixtures/monthly-expense-review-v1.json");

pub(super) fn monthly_design() -> Result<compiler::CompiledDesign, compiler::CompileError> {
    compiler::compile(MONTHLY_PROPOSAL)
}

/// The application owns this layout. Neither a client-supplied proposal nor
/// an untrusted design ID can select or alter the private report.
pub(crate) fn monthly_expense_review(
    source: &ReportEnvelope<ExpensePostingReviewReportV1>,
) -> Option<PrivateBinding<'_>> {
    binding::bind(&monthly_design().ok()?, source).ok()
}

#[cfg(test)]
mod expansion;
#[cfg(test)]
mod finance_pack;
#[cfg(test)]
pub(super) mod fixtures;
#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;
