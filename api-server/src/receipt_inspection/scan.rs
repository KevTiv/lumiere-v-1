//! Structural receipt admission followed by ClamAV scanning of the same bytes.
//! Only the server operator can set the private clamd endpoint. The TCP protocol
//! provides no transport encryption, so never send receipts over a public link.

use super::Verdict;
use crate::document_blobs::validate_receipt_profile;
use std::{io, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

const MAX_RECEIPT_BYTES: usize = 3 * 1024 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 1024;
const SCAN_DEADLINE: Duration = Duration::from_secs(15);

/// Missing configuration, daemon failures and ambiguous responses all leave the
/// receipt quarantined. No file names, local paths or account data go to clamd.
pub(super) async fn scan(bytes: &[u8], mime: &str) -> Verdict {
    let address = std::env::var("LUMIERE_RECEIPT_CLAMD_ADDR").ok();
    scan_at(bytes, mime, address.as_deref(), SCAN_DEADLINE).await
}

async fn scan_at(bytes: &[u8], mime: &str, address: Option<&str>, deadline: Duration) -> Verdict {
    if bytes.is_empty()
        || bytes.len() > MAX_RECEIPT_BYTES
        || validate_receipt_profile(mime, bytes).is_err()
        || (mime == "application/pdf" && !valid_pdf_envelope(bytes))
    {
        return Verdict::Invalid;
    }
    let Some(address) = address.map(str::trim).filter(|s| !s.is_empty()) else {
        return Verdict::Unavailable;
    };
    match timeout(deadline, instream(address, bytes)).await {
        Ok(Ok(verdict)) => verdict,
        _ => Verdict::Unavailable,
    }
}

// Require the final cross-reference pointer at the advertised offset. Avoid
// decompressing streams or building an untrusted PDF object graph in the API.
fn valid_pdf_envelope(bytes: &[u8]) -> bool {
    if !matches!(
        bytes.get(5..9),
        Some([b'1', b'.', b'0'..=b'7', b'\r' | b'\n'] | [b'2', b'.', b'0', b'\r' | b'\n'])
    ) {
        return false;
    }
    let Some(body) = bytes.trim_ascii_end().strip_suffix(b"%%EOF") else {
        return false;
    };
    let mut trailer = body
        .rsplit(u8::is_ascii_whitespace)
        .filter(|part| !part.is_empty());
    let Some(offset) = trailer
        .next()
        .filter(|s| s.iter().all(u8::is_ascii_digit))
        .and_then(|s| std::str::from_utf8(s).ok())
        .and_then(|s| s.parse::<usize>().ok())
    else {
        return false;
    };
    let Some(table) = body.get(offset..) else {
        return false;
    };
    if trailer.next() != Some(b"startxref") || !body.windows(5).any(|s| s == b"/Page") {
        return false;
    }
    if table.starts_with(b"xref") {
        return table.windows(7).any(|s| s == b"trailer");
    }
    // PDF 1.5+ may store the cross-reference table in an indirect stream.
    table.first().is_some_and(u8::is_ascii_digit)
        && table.windows(5).take(1024).any(|s| s == b"/XRef")
}

async fn instream(address: &str, bytes: &[u8]) -> io::Result<Verdict> {
    let mut socket = TcpStream::connect(address).await?;
    socket.write_all(b"zINSTREAM\0").await?;
    for chunk in bytes.chunks(CHUNK_BYTES) {
        socket.write_u32(chunk.len() as u32).await?;
        socket.write_all(chunk).await?;
    }
    socket.write_u32(0).await?;

    // A single clamd command closes the connection after the reply. Read one
    // extra byte to detect overlong responses and reject extra frames.
    let mut reply = Vec::new();
    socket
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut reply)
        .await?;
    Ok(parse_reply(&reply))
}

fn parse_reply(reply: &[u8]) -> Verdict {
    if reply == b"stream: OK\0" {
        return Verdict::Clean;
    }
    if reply.len() <= MAX_RESPONSE_BYTES
        && reply
            .strip_prefix(b"stream: ")
            .and_then(|s| s.strip_suffix(b" FOUND\0"))
            .is_some_and(|signature| {
                !signature.is_empty() && signature.iter().all(u8::is_ascii_graphic)
            })
    {
        return Verdict::Infected;
    }
    Verdict::Unavailable
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use tokio::net::TcpListener;

    fn png() -> Vec<u8> {
        STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap()
    }

    // With no daemon configured, structurally valid receipts stay quarantined.
    async fn admission(bytes: &[u8], mime: &str) -> Verdict {
        scan_at(bytes, mime, None, SCAN_DEADLINE).await
    }

    #[tokio::test]
    async fn structural_checks_run_before_scanning() {
        let mut image = png();
        assert!(matches!(
            admission(&image, "image/png").await,
            Verdict::Unavailable
        ));
        for mime in ["image/jpeg", "image/webp", "application/pdf", "text/html"] {
            assert!(matches!(admission(&image, mime).await, Verdict::Invalid));
        }
        assert!(matches!(
            admission(&image[..40], "image/png").await,
            Verdict::Invalid
        ));
        image[16..20].copy_from_slice(&8193_u32.to_be_bytes());
        assert!(matches!(
            admission(&image, "image/png").await,
            Verdict::Invalid
        ));
        image[16..20].copy_from_slice(&4096_u32.to_be_bytes());
        image[20..24].copy_from_slice(&4096_u32.to_be_bytes());
        assert!(matches!(
            admission(&image, "image/png").await,
            Verdict::Invalid
        ));

        let mut jpeg = vec![
            255, 216, 255, 192, 0, 11, 8, 11, 184, 15, 160, 1, 1, 17, 0, 255, 217,
        ];
        assert!(matches!(
            admission(&jpeg, "image/jpeg").await,
            Verdict::Invalid
        ));
        jpeg.splice(15..15, [255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 1]);
        // A 4000 x 3000 phone photo is above the logo budget.
        assert!(matches!(
            admission(&jpeg, "image/jpeg").await,
            Verdict::Unavailable
        ));
    }

    #[tokio::test]
    async fn pdf_requires_a_final_cross_reference_and_no_unsafe_features() {
        let pdf = crate::document_render::pdf::render_lines_pdf("Receipt", &[]).unwrap();
        assert!(matches!(
            admission(&pdf, "application/pdf").await,
            Verdict::Unavailable
        ));
        let start = pdf
            .windows(9)
            .rposition(|part| part == b"startxref")
            .unwrap();
        for feature in [
            "/Java#53cript",
            "/Encrypt",
            "/Obj#53tm",
            "/GoToR",
            "/EmbeddedFile",
        ] {
            let mut active = pdf.clone();
            active.splice(start..start, format!("{feature}\n").bytes());
            assert!(valid_pdf_envelope(&active));
            assert!(matches!(
                admission(&active, "application/pdf").await,
                Verdict::Invalid
            ));
        }
        let mut malformed = pdf[..start].to_vec();
        malformed.extend_from_slice(b"startxref\n999999999\n%%EOF");
        assert!(matches!(
            admission(&malformed, "application/pdf").await,
            Verdict::Invalid
        ));
        let mut trailing = pdf;
        trailing.extend_from_slice(b"junk");
        assert!(matches!(
            admission(&trailing, "application/pdf").await,
            Verdict::Invalid
        ));
    }

    async fn mock_clamd(bytes: &[u8], reply: &[u8]) -> Verdict {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = async {
            let (mut client, _) = listener.accept().await.unwrap();
            let mut command = [0; 10];
            client.read_exact(&mut command).await.unwrap();
            assert_eq!(&command, b"zINSTREAM\0");
            for expected in bytes.chunks(CHUNK_BYTES) {
                assert_eq!(client.read_u32().await.unwrap() as usize, expected.len());
                let mut chunk = vec![0; expected.len()];
                client.read_exact(&mut chunk).await.unwrap();
                assert_eq!(chunk, expected);
            }
            assert_eq!(client.read_u32().await.unwrap(), 0);
            client.write_all(reply).await.unwrap();
        };
        timeout(Duration::from_secs(3), async {
            tokio::join!(instream(&addr, bytes), server).0.unwrap()
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn clamd_receives_exact_framed_chunks_and_only_an_exact_ok_clears_quarantine() {
        let data = vec![42; 2 * CHUNK_BYTES + 1];
        assert!(matches!(
            mock_clamd(&data, b"stream: OK\0").await,
            Verdict::Clean
        ));
        assert!(matches!(
            mock_clamd(&png(), b"stream: Test.Signature FOUND\0").await,
            Verdict::Infected
        ));
        let malformed: &[&[u8]] = &[
            b"",
            b"stream: OK",
            b"stream: OK\n",
            b"stream: NOT OK\0",
            b"stream: OK\0extra",
            b"stream: ERROR\0",
            b"stream:  FOUND\0",
            b"stream: OK\0stream: Virus FOUND\0",
            &[b'X'; MAX_RESPONSE_BYTES + 1],
        ];
        for reply in malformed {
            assert!(matches!(
                mock_clamd(&png(), reply).await,
                Verdict::Unavailable
            ));
        }
    }

    #[tokio::test]
    async fn unresponsive_daemon_keeps_receipt_quarantined() {
        // The socket accepts connections but never returns a verdict.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let result = scan_at(&png(), "image/png", Some(&addr), Duration::from_millis(50)).await;
        assert!(matches!(result, Verdict::Unavailable));
    }

    #[tokio::test]
    #[ignore = "requires a private clamd configured with LUMIERE_RECEIPT_CLAMD_ADDR"]
    async fn live_clamd_accepts_small_png() {
        assert!(matches!(scan(&png(), "image/png").await, Verdict::Clean));
    }
}
