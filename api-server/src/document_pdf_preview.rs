//! Native PDF text for manual comparison. Parsing runs in a short-lived,
//! credential-free process. Never send these documents to an OCR service.
use std::{
    io::{Read, Write},
    process::Stdio,
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};

const INPUT_LIMIT: usize = 10 * 1024 * 1024;
const OUTPUT_LIMIT: usize = 32_768 * 4;
const ARGUMENT: &str = "--document-pdf-preview";
static WORKERS: Semaphore = Semaphore::const_new(2);

pub(crate) fn is_worker(args: &[String]) -> bool {
    matches!(args, [arg] if arg == ARGUMENT)
}

// Keep this path independent of configuration, database and network clients.
pub(crate) fn run_worker() -> anyhow::Result<()> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(INPUT_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    if let Some(text) = extract(&bytes) {
        std::io::stdout().write_all(text.as_bytes())?;
    }
    Ok(())
}

fn extract(bytes: &[u8]) -> Option<String> {
    if bytes.len() > INPUT_LIMIT || !bytes.starts_with(b"%PDF-") {
        return None;
    }
    crate::evidence_ingestion::extract_server_owned_text("application/pdf", bytes)
        .ok()
        .flatten()
        .filter(|text| text.len() <= OUTPUT_LIMIT)
}

/// The API runtime is Debian (prlimit is part of util-linux). A missing or
/// busy worker, a scan or an oversized PDF leaves the visual previews usable.
/// In particular, never fall back to decompressing PDF streams in the API.
pub(crate) async fn native_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() > INPUT_LIMIT {
        return None;
    }
    let _slot = WORKERS.try_acquire().ok()?;
    let mut child = Command::new("/usr/bin/prlimit")
        .args(["--as=536870912", "--cpu=5", "--core=0", "--"])
        .arg(std::env::current_exe().ok()?)
        .arg(ARGUMENT)
        .env_clear()
        .env("TOKIO_WORKER_THREADS", "1")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let output = child.stdout.take()?;
    tokio::time::timeout(Duration::from_secs(8), async {
        input.write_all(bytes).await.ok()?;
        drop(input);
        let mut result = Vec::new();
        output
            .take(OUTPUT_LIMIT as u64 + 1)
            .read_to_end(&mut result)
            .await
            .ok()?;
        if result.is_empty() || result.len() > OUTPUT_LIMIT || !child.wait().await.ok()?.success() {
            return None;
        }
        String::from_utf8(result).ok()
    })
    .await
    .ok()?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_a_native_text_pdf_without_ocr_or_an_index() {
        let pdf = crate::document_render::pdf::render_lines_pdf(
            "Invoice",
            &["Payment in 60 days".into()],
        )
        .unwrap();
        let text = extract(&pdf).expect("the generated PDF has native text");
        assert!(text.contains("Payment in 60 days"), "{text}");
        assert!(extract(b"%PDF-1.7\n%%EOF").is_none());
        assert!(extract(b"not a PDF").is_none());
    }
}
