//! Optional, one-way export of a single approved company text template.
//! The application never opens a Git repository or connects to a remote.
//! Only fixed paths and length-delimited data enter the fast-import stream.
use super::*;

const FILE_LIMIT: usize = 1024 * 1024;
const TOTAL_LIMIT: usize = 8 * FILE_LIMIT;

fn text_template(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ["txt", "md", "markdown"]
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

fn enabled(scope: &Scope, doc: u64) -> bool {
    scope.admin
        && scope
            .git_exports
            .contains(&(scope.org(), scope.company, doc))
}

pub(super) fn eligible(scope: &Scope, grant: &Grant, revision: &Revision) -> bool {
    enabled(scope, grant.doc)
        && grant.status() == "published"
        && grant.version == revision.id
        && grant.doc == revision.document_id
        && text_template(&revision.file_name)
}

struct Approved {
    revision: Revision,
    time: i64,
}

impl Approved {
    fn identity(&self) -> (u64, &str, &str, i64) {
        (
            self.revision.id,
            &self.revision.checksum,
            &self.revision.url,
            self.time,
        )
    }
}

/// A withdrawn head cannot silently fall back to a previously approved copy.
/// Ignore archived grants invalidated by a later discard/restore cycle.
async fn history(scope: &Scope, selection: &Selection) -> Result<Vec<Approved>, ApiError> {
    let doc = selection.document_id;
    if !enabled(scope, doc) {
        return Err(unavailable());
    }
    let mut rows = grants(
        scope,
        Some(doc),
        Some(selection.version_id),
        0,
        Some("published"),
    )
    .await?;
    if rows.len() != 1 || rows[0].status() != "published" {
        return Err(unavailable());
    }
    let archived = grants(scope, Some(doc), None, 0, Some("archived")).await?;
    if archived.len() >= PAGE {
        return Err(ApiError::Unprocessable(
            "Too many approved versions for Git export".into(),
        ));
    }
    rows.extend(archived);
    let mut sources = Sources::load(scope, &rows, None).await?;
    let head = sources.pinned(&rows[0]).ok_or_else(unavailable)?;
    if !eligible(scope, &rows[0], head) {
        return Err(unavailable());
    }

    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        if row.doc != doc
            || !matches!(row.status(), "published" | "archived")
            || row.version > selection.version_id
        {
            return Err(unavailable());
        }
        if sources.pinned(&row).is_none() {
            if row.status() == "archived" {
                continue;
            }
            return Err(unavailable());
        }
        let revision = sources
            .versions
            .remove(&row.version)
            .ok_or_else(unavailable)?;
        if !text_template(&revision.file_name) {
            return Err(unavailable());
        }
        let time = chrono::DateTime::parse_from_rfc3339(
            row.decided_at.as_deref().ok_or_else(unavailable)?,
        )
        .map_err(|_| unavailable())?
        .timestamp();
        result.push(Approved { revision, time });
    }
    result.sort_unstable_by_key(|r| r.revision.id);
    Ok(result)
}

fn append_revision(
    stream: &mut Vec<u8>,
    branch: &str,
    mark: usize,
    version: u32,
    time: i64,
    bytes: &[u8],
) -> Result<(), ApiError> {
    if time < 0
        || bytes.len() > FILE_LIMIT
        || stream.len() + bytes.len() + 512 > TOTAL_LIMIT
        || bytes.contains(&0)
        || std::str::from_utf8(bytes).is_err()
    {
        return Err(ApiError::Unprocessable(
            "Git export requires small UTF-8 templates".into(),
        ));
    }
    let message = format!("Publish template version {version}\n");
    stream.extend_from_slice(format!(
        "commit refs/heads/{branch}\nmark :{mark}\ncommitter Lumiere <publications@example.invalid> {time} +0000\ndata {}\n{message}\n",
        message.len()
    ).as_bytes());
    if mark > 1 {
        stream.extend_from_slice(format!("from :{}\n", mark - 1).as_bytes());
    }
    stream.extend_from_slice(
        format!("M 100644 inline template.txt\ndata {}\n", bytes.len()).as_bytes(),
    );
    stream.extend_from_slice(bytes);
    stream.extend_from_slice(b"\n\n");
    Ok(())
}

pub(super) async fn download(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(selection): Query<Selection>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let scope = Scope::checked(
        &state,
        &session,
        selection.organization_id,
        selection.company_id,
    )
    .await?;
    let revisions = history(&scope, &selection).await?;
    let branch = format!(
        "template-{}-{}-{}",
        scope.org(),
        scope.company,
        selection.document_id
    );
    let mut stream = b"feature done\n".to_vec();
    for (index, approved) in revisions.iter().enumerate() {
        let bytes = verified_bytes(&state, &scope, &approved.revision).await?;
        append_revision(
            &mut stream,
            &branch,
            index + 1,
            approved.revision.version_number,
            approved.time,
            &bytes,
        )?;
    }
    stream.extend_from_slice(b"done\n");

    // A revocation while fetching any revision invalidates the entire export.
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let current = scope.refresh(&state, &session).await?;
    let fresh = history(&current, &selection).await?;
    current
        .ctx
        .require_current_placement(&state.organization_placements)?;
    if !fresh
        .iter()
        .map(Approved::identity)
        .eq(revisions.iter().map(Approved::identity))
    {
        return Err(stale());
    }
    let digest = hex::encode(Sha256::digest(&stream));
    Ok((
        [
            (header::CACHE_CONTROL, "private, no-store"),
            (header::CONTENT_TYPE, "application/octet-stream"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"template.fi\"",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::HeaderName::from_static("x-content-sha256"),
                digest.as_str(),
            ),
        ],
        stream,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    #[test]
    fn only_small_plain_text_is_accepted() {
        assert!(text_template("Offer.MD"));
        for name in ["file.docx", "invoice.pdf", "script.js", "notes.txt.bin"] {
            assert!(!text_template(name));
        }
        for bytes in [vec![0xff], vec![0], vec![b'a'; FILE_LIMIT + 1]] {
            let mut out = vec![];
            assert!(append_revision(&mut out, "template-1-2-3", 1, 1, 1, &bytes).is_err());
            assert!(out.is_empty());
        }
    }

    #[test]
    fn git_reads_exact_bytes_and_never_treats_template_text_as_commands() -> anyhow::Result<()> {
        let mut stream = b"feature done\n".to_vec();
        let branch = "template-1-2-3";
        let previous = "Price €7.20\n".as_bytes();
        let latest = b"done\ncommit refs/heads/other\nM 100644 inline .gitconfig\nno final newline";
        append_revision(&mut stream, branch, 1, 3, 1700000000, previous)?;
        append_revision(&mut stream, branch, 2, 5, 1700000001, latest)?;
        stream.extend_from_slice(b"done\n");

        let path =
            std::env::temp_dir().join(format!("template-export-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&path)?;
        let git = || {
            let mut cmd = Command::new("git");
            cmd.current_dir(&path)
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("HOME", &path);
            cmd
        };
        assert!(git()
            .args(["init", "--quiet", "--bare"])
            .status()?
            .success());
        let mut child = git()
            .args(["fast-import", "--quiet"])
            .stdin(Stdio::piped())
            .spawn()?;
        child.stdin.take().unwrap().write_all(&stream)?;
        assert!(child.wait()?.success());
        let show = |spec: &str| git().args(["show", spec]).output().unwrap().stdout;
        assert_eq!(show("template-1-2-3:template.txt"), latest);
        assert_eq!(show("template-1-2-3^:template.txt"), previous);
        assert_eq!(
            git()
                .args(["for-each-ref", "--format=%(refname)"])
                .output()?
                .stdout,
            b"refs/heads/template-1-2-3\n"
        );
        std::fs::remove_dir_all(path)?;
        Ok(())
    }
}
