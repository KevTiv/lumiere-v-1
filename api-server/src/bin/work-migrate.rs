//! Explicit deployment step. Runtime credentials need no DDL privileges.
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    api_server::run_work_migration().await
}
