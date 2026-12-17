//! Standalone mobile-money webhook & status-polling worker (`--migrate` supported).
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    api_server::run_payment_integration_worker().await
}
