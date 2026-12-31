//! Private health endpoints for `whatsapp-inbox-worker`. No message data.
use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{http::StatusCode, routing::get, Json, Router};
use serde_json::{json, Value};

pub(super) const PORT_ENV: &str = "LUMIERE_WHATSAPP_WORKER_PORT";
const DEFAULT_PORT: u16 = 8097;
/// One event may take 45 seconds, so allow two before calling the loop stuck.
const STALE_AFTER: Duration = Duration::from_secs(120);
const MAX_CONSECUTIVE_ERRORS: u32 = 3;

#[derive(Default)]
struct State {
    last_success: Option<Instant>,
    consecutive_errors: u32,
}

#[derive(Clone, Default)]
pub(super) struct Health(Arc<Mutex<State>>);

impl Health {
    pub(super) fn success(&self) {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.last_success = Some(Instant::now());
        state.consecutive_errors = 0;
    }

    pub(super) fn failure(&self) {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.consecutive_errors = state.consecutive_errors.saturating_add(1);
    }

    fn report(&self, now: Instant) -> (StatusCode, Json<Value>) {
        let state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let ready = state.consecutive_errors < MAX_CONSECUTIVE_ERRORS
            && state
                .last_success
                .is_some_and(|last| now.saturating_duration_since(last) < STALE_AFTER);
        let status = if ready {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        };
        let body = json!({
            "service": "whatsapp-inbox-worker",
            "ready": ready,
            "consecutiveErrors": state.consecutive_errors,
        });
        (status, Json(body))
    }
}

pub(super) fn port(raw: Option<&str>) -> anyhow::Result<u16> {
    match raw.map(str::trim).filter(|value| !value.is_empty()) {
        None => Ok(DEFAULT_PORT),
        Some(value) => value
            .parse::<u16>()
            .ok()
            .filter(|port| *port > 0)
            .ok_or_else(|| anyhow::anyhow!("{PORT_ENV} must be a port number")),
    }
}

pub(super) async fn serve(port: u16, health: Health) -> anyhow::Result<()> {
    let app = Router::new()
        .route(
            "/health",
            get(|| async { Json(json!({"status": "ok", "service": "whatsapp-inbox-worker"})) }),
        )
        .route(
            "/health/ready",
            get(move || {
                let report = health.report(Instant::now());
                async move { report }
            }),
        );
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await?;
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, app).await {
            tracing::error!(%error, "whatsapp worker health server stopped");
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readiness_needs_a_recent_success_and_few_errors() {
        let health = Health::default();
        let now = Instant::now();
        assert_eq!(health.report(now).0, StatusCode::SERVICE_UNAVAILABLE);
        health.success();
        assert_eq!(health.report(Instant::now()).0, StatusCode::OK);
        assert_eq!(
            health.report(Instant::now() + STALE_AFTER).0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        for _ in 0..MAX_CONSECUTIVE_ERRORS {
            health.failure();
        }
        assert_eq!(
            health.report(Instant::now()).0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        health.success();
        assert_eq!(health.report(Instant::now()).0, StatusCode::OK);
    }

    #[test]
    fn port_has_a_default_and_rejects_bad_values() {
        assert_eq!(port(None).unwrap(), DEFAULT_PORT);
        assert_eq!(port(Some("9000")).unwrap(), 9000);
        assert!(port(Some("0")).is_err());
        assert!(port(Some("http")).is_err());
    }
}
