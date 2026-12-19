//! Run with restricted OS permissions, access to the work store and private clamd only.
#[tokio::main(worker_threads = 2)]
async fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let once = match args.as_slice() {
        [] => false,
        [arg] if arg == "--once" => true,
        _ => anyhow::bail!("usage: receipt-worker [--once]"),
    };
    api_server::run_receipt_worker(once).await
}
