//! `/v1/messaging/*` — Meta WhatsApp accounts and operational message batch exclusions.

use std::sync::Arc;

use axum::{routing::get, Router};

use crate::state::AppState;

#[path = "messaging_exclusions.rs"]
mod exclusions;
#[path = "messaging_meta.rs"]
mod meta;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/messaging/whatsapp/accounts", get(meta::accounts))
        .route("/messaging/batches/exclusions", get(exclusions::get))
}
