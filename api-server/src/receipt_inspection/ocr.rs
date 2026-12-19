//! Local OCR for structurally validated, malware-scanned receipts. Keep all
//! document data in pipes and discard native diagnostics, which may contain PII.

use super::OcrError::{self, Invalid, Unavailable};
use std::env;
use std::io::ErrorKind;
use std::path::{Component, Path};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const TESSERACT: &str = "/usr/bin/tesseract";
const PDFTOPPM: &str = "/usr/bin/pdftoppm";
const PRLIMIT: &str = "/usr/bin/prlimit";
const MAX_CHARS: usize = 16_000;
const PAGE_LIMIT: usize = 3;
const PAGE_EDGE: usize = 2400;
const TIME_LIMIT: Duration = Duration::from_secs(60);
static OCR_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

pub(super) async fn recognize(bytes: &[u8], mime: &str) -> Result<String, OcrError> {
    if bytes.len() > 3 * 1024 * 1024 || !matches_format(bytes, mime) {
        return Err(Invalid);
    }
    let _slot = OCR_SLOTS.try_acquire().map_err(|_| Unavailable)?;
    let tesseract = setting("LUMIERE_RECEIPT_TESSERACT", TESSERACT)?;
    let pdftoppm = setting("LUMIERE_RECEIPT_PDFTOPPM", PDFTOPPM)?;
    let languages = setting("LUMIERE_RECEIPT_LANGUAGES", "eng")?;
    tokio::time::timeout(
        TIME_LIMIT,
        extract(bytes, mime, &tesseract, &pdftoppm, &languages),
    )
    .await
    .map_err(|_| Unavailable)?
}

fn matches_format(bytes: &[u8], mime: &str) -> bool {
    match mime {
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        _ => false,
    }
}

fn setting(name: &str, default: &str) -> Result<String, OcrError> {
    match env::var(name) {
        Ok(value) => Ok(value),
        Err(env::VarError::NotPresent) => Ok(default.to_owned()),
        Err(_) => Err(Unavailable),
    }
}

async fn extract(
    bytes: &[u8],
    mime: &str,
    tesseract: &str,
    pdftoppm: &str,
    languages: &str,
) -> Result<String, OcrError> {
    // Tesseract can silently skip a missing pack in a multi-language request.
    let packs = run(tesseract, &["--list-langs"], &[], 16 * 1024)
        .await
        .map_err(|_| Unavailable)?;
    let installed = std::str::from_utf8(&packs).map_err(|_| Unavailable)?;
    if languages.len() > 64
        || !languages.split('+').all(|lang| {
            !lang.is_empty()
                && lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && installed.lines().any(|name| name == lang)
        })
    {
        return Err(Unavailable);
    }

    let raster;
    let pages = if mime == "application/pdf" {
        // With no output prefix Poppler writes consecutive grayscale PGM
        // images on stdout. Feed them separately to avoid losing later pages.
        raster = run(
            pdftoppm,
            &[
                "-f",
                "1",
                "-l",
                &PAGE_LIMIT.to_string(),
                "-scale-to",
                &PAGE_EDGE.to_string(),
                "-gray",
                "-",
            ],
            bytes,
            PAGE_LIMIT * (PAGE_EDGE * PAGE_EDGE + 64),
        )
        .await?;
        pgm_pages(&raster)?
    } else {
        vec![bytes]
    };

    let mut result = String::new();
    for page in pages {
        let text = run(
            tesseract,
            &[
                "stdin", "stdout", "-l", languages, "--dpi", "300", "--psm", "6",
            ],
            page,
            4 * MAX_CHARS,
        )
        .await?;
        append_text(&mut result, &text)?;
    }
    Ok(result)
}

fn pgm_pages(mut bytes: &[u8]) -> Result<Vec<&[u8]>, OcrError> {
    let mut pages = Vec::with_capacity(PAGE_LIMIT);
    while !bytes.is_empty() {
        if pages.len() == PAGE_LIMIT {
            return Err(Invalid);
        }
        let header = &bytes[..bytes.len().min(64)];
        let line = header.strip_prefix(b"P5\n").ok_or(Invalid)?;
        let end = line.iter().position(|&b| b == b'\n').ok_or(Invalid)?;
        let (width, height) = std::str::from_utf8(&line[..end])
            .map_err(|_| Invalid)?
            .split_once(' ')
            .ok_or(Invalid)?;
        let dimension = |s: &str| {
            s.parse::<usize>()
                .ok()
                .filter(|n| (1..=PAGE_EDGE).contains(n))
                .ok_or(Invalid)
        };
        if !line[end..].starts_with(b"\n255\n") {
            return Err(Invalid);
        }
        let size = b"P5\n".len() + end + b"\n255\n".len() + dimension(width)? * dimension(height)?;
        pages.push(bytes.get(..size).ok_or(Invalid)?);
        bytes = &bytes[size..];
    }
    if pages.is_empty() {
        return Err(Invalid);
    }
    Ok(pages)
}

fn append_text(result: &mut String, bytes: &[u8]) -> Result<(), OcrError> {
    let text = std::str::from_utf8(bytes).map_err(|_| Invalid)?;
    let clean: String = text
        .chars()
        .filter(|&ch| {
            matches!(ch, '\n' | '\t')
                || (!ch.is_control()
                    && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        })
        .collect();
    if !clean.trim().is_empty() {
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(clean.trim());
        // Never present a silently truncated amount to a reviewer.
        if result.chars().count() > MAX_CHARS {
            return Err(Invalid);
        }
    }
    Ok(())
}

async fn run(
    program: &str,
    args: &[&str],
    bytes: &[u8],
    limit: usize,
) -> Result<Vec<u8>, OcrError> {
    let path = Path::new(program);
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err(Unavailable);
    }
    // prlimit execs the binary directly, so cancellation of the enclosing
    // timeout kills the decoder itself. No fallback to an unlimited process.
    let mut child = Command::new(PRLIMIT)
        .args([
            "--cpu=15:15",
            "--as=805306368:805306368",
            "--core=0:0",
            "--fsize=0:0",
            "--nofile=64:64",
            "--",
        ])
        .arg(path)
        .args(args)
        .env_clear()
        .env("OMP_THREAD_LIMIT", "1")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Unavailable)?;
    let mut stdin = child.stdin.take().ok_or(Unavailable)?;
    let stdout = child.stdout.take().ok_or(Unavailable)?;
    let send = async {
        let write = stdin.write_all(bytes).await;
        drop(stdin);
        match write {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == ErrorKind::BrokenPipe => Ok(false),
            Err(_) => Err(Unavailable),
        }
    };
    let receive = async {
        let mut output = Vec::new();
        stdout
            .take(limit as u64 + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|_| Unavailable)?;
        if output.len() > limit {
            return Err(Invalid);
        }
        Ok(output)
    };
    let (sent, output, status) = tokio::try_join!(send, receive, async {
        child.wait().await.map_err(|_| Unavailable)
    })?;
    match status.code() {
        Some(0) if sent => Ok(output),
        Some(126 | 127) => Err(Unavailable),
        _ => Err(Invalid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use printpdf::{BuiltinFont, Mm, PdfDocument};
    use std::io::BufWriter;

    #[test]
    fn splits_only_complete_bounded_poppler_pages() {
        let first = &b"P5\n2 1\n255\n \n"[..];
        let second = &b"P5\n1 2\n255\n\0\xff"[..];
        let joined = [first, second].concat();
        assert_eq!(pgm_pages(&joined).unwrap(), [first, second]);
        for bad in [
            &b""[..],
            b"P5\n2401 1\n255\n",
            b"P5\n0 1\n255\n",
            b"P5\n1 1\n65535\nXX",
            b"P5\n2 2\n255\n123",
            &joined.repeat(2),
        ] {
            assert!(matches!(pgm_pages(bad), Err(Invalid)));
        }
    }

    #[test]
    fn preserves_lines_and_bounds_unicode_text_across_pages() {
        let mut result = String::new();
        append_text(&mut result, b" \n\x0c").unwrap();
        assert!(result.is_empty());
        append_text(&mut result, " A\r\nB\u{202e}".as_bytes()).unwrap();
        append_text(&mut result, b"TOTAL 10.00\n").unwrap();
        assert_eq!(result, "A\nB\nTOTAL 10.00");
        assert!(matches!(append_text(&mut result, &[0xff]), Err(Invalid)));
        let mut full = String::new();
        append_text(&mut full, "金".repeat(MAX_CHARS).as_bytes()).unwrap();
        assert!(matches!(append_text(&mut full, b"1"), Err(Invalid)));
    }

    #[tokio::test]
    async fn rejects_invalid_formats_and_program_paths_before_spawning() {
        for mime in [
            "application/pdf",
            "image/jpeg",
            "image/webp",
            "image/png",
            "text/plain",
        ] {
            assert!(matches!(recognize(b"hello", mime).await, Err(Invalid)));
        }
        for path in ["tesseract", "/opt/../tesseract"] {
            assert!(matches!(run(path, &[], &[], 10).await, Err(Unavailable)));
        }
    }

    fn sample_receipt() -> Vec<u8> {
        let (doc, mut page, mut layer) = PdfDocument::new("Receipt", Mm(101.6), Mm(63.5), "Layer");
        let font = doc.add_builtin_font(BuiltinFont::HelveticaBold).unwrap();
        for index in 1..=4 {
            if index > 1 {
                (page, layer) = doc.add_page(Mm(101.6), Mm(63.5), "Layer");
            }
            doc.get_page(page).get_layer(layer).use_text(
                format!("TOTAL 48500{index}"),
                22.0,
                Mm(10.0),
                Mm(30.0),
                &font,
            );
        }
        let mut data = Vec::new();
        doc.save(&mut BufWriter::new(&mut data)).unwrap();
        data
    }

    #[tokio::test]
    async fn reads_local_pdf_and_raster_receipts_if_tools_installed() {
        if ![PRLIMIT, TESSERACT, PDFTOPPM]
            .iter()
            .all(|tool| Path::new(tool).is_file())
        {
            return;
        }
        let pdf = sample_receipt();
        let text = extract(&pdf, "application/pdf", TESSERACT, PDFTOPPM, "eng")
            .await
            .unwrap();
        for amount in ["485001", "485002", "485003"] {
            assert!(text.contains(amount), "{text}");
        }
        assert!(!text.contains("485004"));
        for (format, mime) in [("-jpeg", "image/jpeg"), ("-png", "image/png")] {
            let image = run(
                PDFTOPPM,
                &["-singlefile", "-r", "240", format, "-"],
                &pdf,
                1024 * 1024,
            )
            .await
            .unwrap();
            assert!(matches_format(&image, mime));
            let text = extract(&image, mime, TESSERACT, PDFTOPPM, "eng")
                .await
                .unwrap();
            assert!(text.contains("485001"), "{text}");
        }
        assert!(matches!(
            extract(&pdf, "application/pdf", TESSERACT, PDFTOPPM, "eng+../osd").await,
            Err(Unavailable)
        ));
        assert!(matches!(
            run(TESSERACT, &["--list-langs"], &[], 2).await,
            Err(Invalid)
        ));
    }
}
