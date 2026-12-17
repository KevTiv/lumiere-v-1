//! `/v1/messaging/*` — operational message batch exclusions.

use std::sync::Arc;

use axum::{routing::get, Router};

use crate::state::AppState;

#[path = "messaging_exclusions.rs"]
mod exclusions;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/messaging/batches/exclusions", get(exclusions::get))
}
