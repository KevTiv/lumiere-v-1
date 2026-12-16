pub(crate) mod artifacts;
pub mod auth;
pub mod catalog;
pub mod commercial;
pub mod common;
pub mod daily_business_summary;
pub(crate) mod execution_context;
mod expense_posting;
pub mod financial_position;
pub(crate) mod generation;
pub mod low_stock;
pub mod margin_supply;
pub mod open_balances;
pub mod render;
pub mod service;
pub mod stock_movement;
// S1 is internal until the protected preview route is admitted.
#[cfg_attr(not(test), allow(dead_code))]
mod symbolic;
pub mod timezone;
