//! Standalone mobile-money webhook & status-polling worker.
//!
//! Supported flags:
//! - `--migrate`: opt-in `lumiere_payments` PostgreSQL schema install (requires
//!   `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION=1`)
//! - `--check-readiness`: print JSON release-readiness diagnostics and exit
//! - default: run polling/callback verification loop with `/health` and `/health/ready`
//!   probes (requires `LUMIERE_PAYMENT_WORKER_ENABLED=1` and `LUMIERE_MOMO_ENABLED=1`)
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    api_server::run_payment_integration_worker().await
}
