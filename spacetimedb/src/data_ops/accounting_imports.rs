//! Accounting CSV Imports — AccountAccount, AccountTax, AccountMove, AccountMoveLine,
//! CrossoveredBudget, CrossoveredBudgetLines, AccountAnalyticAccount

#[macro_use]
mod helpers;
mod accounts;
mod budgets;
mod bundle;
mod historical;
mod move_lines;
mod moves;

pub use accounts::*;
pub use budgets::*;
pub use move_lines::*;
pub use moves::*;

pub(crate) use bundle::{account_move_bundle_fingerprint, account_move_bundle_token};

#[cfg(test)]
use bundle::{
    account_move_parent_bundle_marker, account_move_parent_marker_matches,
    consume_account_move_bundle_marker, is_historical_residual_line, move_totals_are_balanced,
    parse_account_move_bundle_marker, resulting_move_totals, MoveLineImportPlan, StagedMoveLine,
};
#[cfg(test)]
use helpers::{
    imported_move_type, internal_type_from_account_type, line_currency_ids, move_currency_ids,
    normalized_opening_balance, validate_imported_debit_credit,
};
#[cfg(test)]
use historical::{
    historical_document_marker, validate_historical_account_dimensions,
    validate_historical_document_parent, validate_historical_line_dimensions,
    HistoricalDocumentMarker, HistoricalDocumentMode, ACCOUNT_MOVE_BUNDLE_METADATA_KEY,
};

#[cfg(test)]
#[path = "accounting_imports_tests.rs"]
mod tests;
