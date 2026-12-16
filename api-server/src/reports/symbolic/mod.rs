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
//! A future intake adapter may acknowledge a durably accepted proposal using
//! only the compiled design. It must not wait for, or inspect, a binding.
//! The Reports owner must obtain a protected observation and recheck access
//! before showing the summary and its full source context to the initiating
//! actor. All clauses, errors and evidence remain private. A missing source
//! fails binding. An empty month gets a distinct message.
//!
//! This module performs no I/O, model calls, persistence or business actions.

pub(super) mod binding;
pub(super) mod compiler;

#[cfg(test)]
mod fixtures;
#[cfg(test)]
mod tests;
