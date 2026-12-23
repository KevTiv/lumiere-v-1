//! Reviewed sales, including daily shop sales, and physical counts have durable module records.
pub(super) mod sales_summary;

mod catalog;
pub(super) mod changeset;
mod duplicate_review;
mod durable;
#[cfg(test)]
mod durable_postgres_tests;
mod prepare;
mod query;
mod reconciliation;
mod types;
mod write;

#[cfg(test)]
#[path = "module_backfill_tests.rs"]
mod tests;

use super::{history_period::calendar_date, model::decimal, scope};
pub(super) use catalog::Catalog;
use duplicate_review::DuplicateApproval;
pub(super) use durable::{execute_chunk, validate_durable_group};
#[cfg(test)]
pub(super) use durable_postgres_tests::{
    exercise_revoked_product_term, exercise_shop_sales_volume,
};
#[cfg(test)]
use prepare::{backfill_customers, customer, prepare};
pub(super) use query::{read, task_results, workflow_results};
#[cfg(test)]
pub(super) use reconciliation::exercise_persistence;
pub(super) use reconciliation::lock_shop_sales;
use reconciliation::{BackfillRow, Existing};
use types::{BackfillLookups, Facts, PreparedTask, ReviewedFacts, Selection};
pub(super) use types::{Module, ReadQuery, WriteBody};
#[cfg(test)]
use write::apply_reviewed_rows;
pub(super) use write::write;
use write::{preview_digest, write_reviewed_rows};
