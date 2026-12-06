//! Company-selected reads for the Alpha Documents workspace.

use std::collections::{HashMap, HashSet};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::{Response, StatusCode};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::wire::{Data, aliased, option_id, row_id};
use crate::{ClientError, DesktopClient, Scoped, SessionSnapshot};

mod preview;

pub use preview::{OfficeDocumentPreview, OfficePreviewSheet, OfficeWordBlock};

const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX_MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_OFFICE_SOURCE_BYTES: usize = 5_000_000;

/// Live files visible to the actor through the selected company.
#[derive(Clone, Debug)]
pub struct DocumentSnapshot {
    pub documents: Vec<DocumentSummary>,
    /// Some list records omitted the company needed to verify their visibility.
    pub scope_withheld: bool,
}

/// Projected metadata for a live file. An explicit organization-wide file has no company ID.
#[derive(Clone, Debug)]
pub struct DocumentSummary {
    pub id: u64,
    pub company_id: Option<u64>,
    pub name: Option<String>,
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub file_size: Option<u64>,
    pub version_count: Option<u64>,
    pub is_locked: Option<bool>,
    pub fiscal_kind: Option<String>,
    pub residency_region: Option<String>,
    pub retention_days: Option<u64>,
}

/// Projected metadata for an exact version of a live document.
#[derive(Clone, Debug)]
pub struct DocumentVersion {
    pub id: u64,
    pub version_number: Option<u64>,
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub file_size: Option<u64>,
    pub is_current: Option<bool>,
    pub file_available: bool,
}

/// Exact document metadata and any authorized history.
#[derive(Clone, Debug)]
pub struct DocumentDetail {
    pub document: DocumentSummary,
    pub current_file_available: bool,
    /// Absent when the server does not authorize or offer version history.
    pub versions: Option<Vec<DocumentVersion>>,
}

/// An authenticated file whose media type, size and digest match its current metadata.
pub struct DocumentDownload {
    pub file_name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

struct ReadDocument {
    detail: DocumentDetail,
    files: HashMap<Option<u64>, BlobSource>,
    current_version_id: Option<Option<u64>>,
}

impl ReadDocument {
    fn same_selection(&self, refreshed: &Self, version_id: Option<u64>) -> bool {
        self.files.get(&version_id) == refreshed.files.get(&version_id)
            && (version_id.is_some() || self.current_version_id == refreshed.current_version_id)
    }
}

struct VisibleDocument {
    id: u64,
    company_id: Option<u64>,
    row: Value,
}

#[derive(Eq, PartialEq)]
struct BlobSource {
    path: String,
    checksum: String,
    file_name: String,
    mime_type: String,
    size: usize,
}

impl BlobSource {
    fn same_content(&self, other: &Self) -> bool {
        self.path == other.path
            && self.checksum == other.checksum
            && self.mime_type == other.mime_type
            && self.size == other.size
    }
}

impl DesktopClient {
    /// List live Documents with the release's owner and folder policy.
    pub async fn load_documents(&self) -> Result<Scoped<DocumentSnapshot>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let parameters = document_parameters(&session, company_id);
        let result = self
            .get::<Data<Vec<Value>>>(&bearer, "/api/query/documents", &parameters)
            .await
            .and_then(|response| {
                let (rows, scope_withheld) =
                    visible_documents(response.data, session.organization_id, company_id)?;
                let documents = rows
                    .into_iter()
                    .map(|record| summary(&record.row, record.company_id))
                    .collect::<Result<_, _>>()?;
                Ok(DocumentSnapshot {
                    documents,
                    scope_withheld,
                })
            });
        self.finish_read(session.scope, result)
    }

    /// Read exact authorized document metadata and refreshed version history.
    pub async fn load_document(&self, id: u64) -> Result<Scoped<DocumentDetail>, ClientError> {
        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = self
            .read_document(&bearer, &session, company_id, id)
            .await
            .map(|record| record.detail);
        self.finish_read(session.scope, result)
    }

    /// Refresh the exact selection before transferring a managed file and again before returning bytes.
    pub async fn download_document(
        &self,
        id: u64,
        version_id: Option<u64>,
    ) -> Result<Scoped<DocumentDownload>, ClientError> {
        if id == 0 || version_id == Some(0) {
            return Err(ClientError::InvalidRecordId);
        }

        let (bearer, session) = self.request_session()?;
        let company_id = session.active_company_id.ok_or(ClientError::NoCompany)?;
        let result = async {
            let document = self
                .read_document(&bearer, &session, company_id, id)
                .await?;
            let source = document
                .files
                .get(&version_id)
                .ok_or(ClientError::Http(404))?;
            if !self.is_current(session.scope) {
                return Err(ClientError::Stale);
            }
            let bytes = self.download_document_bytes(&bearer, source).await?;
            if !self.is_current(session.scope) {
                return Err(ClientError::Stale);
            }

            // The download owner validates blob access. Verify the selected
            // document/version still names those bytes before returning them.
            let refreshed = self
                .read_document(&bearer, &session, company_id, id)
                .await?;
            if !document.same_selection(&refreshed, version_id) {
                return Err(ClientError::InvalidResponse);
            }
            Ok(DocumentDownload {
                file_name: source.file_name.clone(),
                mime_type: source.mime_type.clone(),
                bytes,
            })
        }
        .await;
        self.finish_read(session.scope, result)
    }

    async fn read_document(
        &self,
        bearer: &str,
        session: &SessionSnapshot,
        company_id: u64,
        id: u64,
    ) -> Result<ReadDocument, ClientError> {
        if id == 0 {
            return Err(ClientError::InvalidRecordId);
        }
        let path = format!("/api/authoritative/documents/{id}");
        let record_parameters = [("companyId", company_id.to_string())];
        let parameters = document_parameters(session, company_id);
        let (exact, rows, versions) = tokio::try_join!(
            self.get::<Data<Value>>(bearer, &path, &record_parameters),
            self.get::<Data<Vec<Value>>>(bearer, "/api/query/documents", &parameters),
            self.document_version_rows(bearer, &parameters),
        )?;
        let organization_id = session.organization_id;
        if row_id(&exact.data, "id", "id")? != Some(id)
            || row_id(&exact.data, "organizationId", "organization_id")? != Some(organization_id)
        {
            return Err(ClientError::InvalidResponse);
        }
        let (records, _) = visible_documents(rows.data, organization_id, company_id)?;
        let VisibleDocument {
            company_id: document_company,
            row,
            ..
        } = records
            .into_iter()
            .find(|record| record.id == id)
            .ok_or(ClientError::Http(404))?;
        if aliased(&exact.data, "companyId", "company_id")?.is_none()
            || row_id(&exact.data, "companyId", "company_id")? != document_company
        {
            return Err(ClientError::InvalidResponse);
        }

        let mut document = summary(&row, document_company)?;
        let exact = summary(&exact.data, document_company)?;
        let live = boolean(&row, "isDeleted", "is_deleted")? == Some(false);
        let current_file = if live
            && document.file_name == exact.file_name
            && document.mime_type == exact.mime_type
            && document.file_size == exact.file_size
        {
            blob_source(&row, organization_id, &document)?
        } else {
            None
        };
        document.name = exact.name;
        document.file_name = exact.file_name;
        document.mime_type = exact.mime_type;
        document.file_size = exact.file_size;

        let mut files = HashMap::new();
        if let Some(source) = current_file {
            files.insert(None, source);
        }
        let current_id = aliased(&row, "currentVersionId", "current_version_id")?
            .map(option_id)
            .transpose()?;
        let versions = versions
            .map(|rows| collect_versions(rows, organization_id, id, live, current_id, &mut files))
            .transpose()?;
        Ok(ReadDocument {
            detail: DocumentDetail {
                document,
                current_file_available: files.contains_key(&None),
                versions,
            },
            files,
            current_version_id: current_id,
        })
    }

    async fn document_version_rows(
        &self,
        bearer: &str,
        parameters: &[(&str, String)],
    ) -> Result<Option<Vec<Value>>, ClientError> {
        match self
            .get::<Data<Vec<Value>>>(bearer, "/api/query/document-versions", parameters)
            .await
        {
            Ok(response) => Ok(Some(response.data)),
            Err(ClientError::Denied | ClientError::Http(404)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    async fn download_document_bytes(
        &self,
        bearer: &str,
        source: &BlobSource,
    ) -> Result<Vec<u8>, ClientError> {
        let response = self
            .get_document_blob(bearer, source, &source.mime_type, &[])
            .await?;
        if !has_content_type(&response, &source.mime_type) {
            return Err(ClientError::InvalidResponse);
        }

        let bytes = read_bounded_body(response, source.size).await?;
        if bytes.len() != source.size || format!("{:x}", Sha256::digest(&bytes)) != source.checksum
        {
            return Err(ClientError::InvalidResponse);
        }
        Ok(bytes)
    }

    async fn get_document_blob(
        &self,
        bearer: &str,
        source: &BlobSource,
        accept: &str,
        parameters: &[(&str, String)],
    ) -> Result<Response, ClientError> {
        let mut url = self.origin.clone();
        url.set_path(&source.path);
        url.query_pairs_mut()
            .append_pair("sha256", &source.checksum)
            .extend_pairs(parameters);
        let mut authorization = HeaderValue::from_maybe_shared(format!("Bearer {bearer}"))
            .map_err(|_| ClientError::InvalidCredential)?;
        authorization.set_sensitive(true);
        let response = self
            .http
            .get(url)
            .header(AUTHORIZATION, authorization)
            .header(ACCEPT, accept)
            .send()
            .await
            .map_err(|_| ClientError::Transport)?;
        match response.status() {
            StatusCode::OK => Ok(response),
            StatusCode::UNAUTHORIZED => Err(ClientError::Unauthenticated),
            StatusCode::FORBIDDEN => Err(ClientError::Denied),
            other => Err(ClientError::Http(other.as_u16())),
        }
    }
}

fn has_content_type(response: &Response, expected: &str) -> bool {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case(expected))
}

async fn read_bounded_body(mut response: Response, maximum: usize) -> Result<Vec<u8>, ClientError> {
    if response
        .content_length()
        .is_some_and(|size| size > maximum as u64)
    {
        return Err(ClientError::InvalidResponse);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ClientError::Transport)? {
        if chunk.len() > maximum - bytes.len() {
            return Err(ClientError::InvalidResponse);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn document_parameters(session: &SessionSnapshot, company_id: u64) -> [(&'static str, String); 2] {
    [
        ("organizationId", session.organization_id.to_string()),
        ("companyId", company_id.to_string()),
    ]
}

fn visible_documents(
    rows: Vec<Value>,
    organization_id: u64,
    company_id: u64,
) -> Result<(Vec<VisibleDocument>, bool), ClientError> {
    let mut records = Vec::new();
    let mut scope_withheld = false;
    let mut ids = HashSet::new();
    for row in rows {
        if row_id(&row, "organizationId", "organization_id")? != Some(organization_id) {
            return Err(ClientError::InvalidResponse);
        }
        if aliased(&row, "companyId", "company_id")?.is_none() {
            scope_withheld = true;
            continue;
        }
        let company = row_id(&row, "companyId", "company_id")?;
        if company.is_some_and(|id| id != company_id)
            || boolean(&row, "isDeleted", "is_deleted")? == Some(true)
        {
            continue;
        }
        let id = row_id(&row, "id", "id")?.ok_or(ClientError::InvalidResponse)?;
        if !ids.insert(id) {
            return Err(ClientError::InvalidResponse);
        }
        records.push(VisibleDocument {
            id,
            company_id: company,
            row,
        });
    }
    Ok((records, scope_withheld))
}

fn summary(row: &Value, company_id: Option<u64>) -> Result<DocumentSummary, ClientError> {
    Ok(DocumentSummary {
        id: row_id(row, "id", "id")?.ok_or(ClientError::InvalidResponse)?,
        company_id,
        name: text(row, "name", "name")?,
        file_name: text(row, "fileName", "file_name")?,
        mime_type: text(row, "mimetype", "mimetype")?,
        file_size: unsigned(row, "fileSize", "file_size")?,
        version_count: unsigned(row, "versionCount", "version_count")?,
        is_locked: boolean(row, "isLocked", "is_locked")?,
        fiscal_kind: text(row, "fiscalKind", "fiscal_kind")?,
        residency_region: text(row, "residencyRegion", "residency_region")?,
        retention_days: unsigned(row, "retentionDays", "retention_days")?,
    })
}

fn collect_versions(
    rows: Vec<Value>,
    organization_id: u64,
    document_id: u64,
    live: bool,
    current_id: Option<Option<u64>>,
    files: &mut HashMap<Option<u64>, BlobSource>,
) -> Result<Vec<DocumentVersion>, ClientError> {
    let mut versions = Vec::new();
    let mut ids = HashSet::new();
    for row in rows {
        let parent =
            row_id(&row, "documentId", "document_id")?.ok_or(ClientError::InvalidResponse)?;
        if parent != document_id {
            continue;
        }
        if row_id(&row, "organizationId", "organization_id")? != Some(organization_id) {
            return Err(ClientError::InvalidResponse);
        }
        let metadata = summary(&row, None)?;
        let id = metadata.id;
        let version_number = unsigned(&row, "versionNumber", "version_number")?;
        let is_current = boolean(&row, "isCurrent", "is_current")?;
        if !ids.insert(id) {
            return Err(ClientError::InvalidResponse);
        }
        let source = blob_source(&row, organization_id, &metadata)?;
        if live
            && version_number.is_some_and(|number| number > 0)
            && let Some(is_current) = is_current
            && let Some(source) = source
        {
            if current_id.is_some_and(|current_id| is_current != (current_id == Some(id))) {
                return Err(ClientError::InvalidResponse);
            }
            let current = files.get(&None);
            if is_current && current.is_some_and(|current| !current.same_content(&source)) {
                return Err(ClientError::InvalidResponse);
            }
            if !is_current || (current_id.is_some() && current.is_some()) {
                files.insert(Some(id), source);
            }
        }
        versions.push(DocumentVersion {
            id,
            version_number,
            file_name: metadata.file_name,
            mime_type: metadata.mime_type,
            file_size: metadata.file_size,
            is_current,
            file_available: files.contains_key(&Some(id)),
        });
    }
    versions.sort_unstable_by_key(|row| std::cmp::Reverse((row.version_number, row.id)));
    Ok(versions)
}

fn blob_source(
    row: &Value,
    organization_id: u64,
    metadata: &DocumentSummary,
) -> Result<Option<BlobSource>, ClientError> {
    let path = text(row, "url", "url")?;
    let checksum = text(row, "checksum", "checksum")?;
    let (Some(path), Some(checksum), Some(file_name), Some(mime_type), Some(size)) = (
        path,
        checksum,
        metadata.file_name.as_ref(),
        metadata.mime_type.as_ref(),
        metadata
            .file_size
            .and_then(|size| usize::try_from(size).ok()),
    ) else {
        return Ok(None);
    };
    if !managed_document_path(&path, organization_id)
        || checksum.len() != 64
        || !checksum
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        || file_name
            .chars()
            .any(|character| character.is_control() || matches!(character, '/' | '\\' | ':'))
        || !file_size_allowed(file_name, mime_type, size)
    {
        return Ok(None);
    }
    Ok(Some(BlobSource {
        path,
        checksum,
        file_name: file_name.clone(),
        mime_type: mime_type.clone(),
        size,
    }))
}

fn managed_document_path(path: &str, organization_id: u64) -> bool {
    let Some(suffix) = path.strip_prefix("/api/documents/blobs/object/") else {
        return false;
    };
    let mut segments = suffix.split('/');
    let (Some(organization), Some(residency), Some(object), None) = (
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
    ) else {
        return false;
    };
    organization == organization_id.to_string()
        && !residency.is_empty()
        && residency.len() <= 32
        && residency
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        && object.len() == 32
        && object.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn file_size_allowed(file_name: &str, mime_type: &str, size: usize) -> bool {
    let Some((_, extension)) = file_name.rsplit_once('.') else {
        return false;
    };
    let mime_type = mime_type.to_ascii_lowercase();
    let (expected, maximum) = match extension.to_ascii_lowercase().as_str() {
        "csv" if mime_type == "application/csv" => ("application/csv", 2_000_000),
        "csv" => ("text/csv", 2_000_000),
        "txt" | "text" | "log" => ("text/plain", 2_000_000),
        "md" | "markdown" => ("text/markdown", 2_000_000),
        "json" => ("application/json", 2_000_000),
        "pdf" => ("application/pdf", 16 * 1024 * 1024),
        "png" => ("image/png", 20 * 1024 * 1024),
        "jpg" | "jpeg" => ("image/jpeg", 20 * 1024 * 1024),
        "webp" => ("image/webp", 20 * 1024 * 1024),
        "xlsx" => (XLSX_MIME, MAX_OFFICE_SOURCE_BYTES),
        "docx" => (DOCX_MIME, MAX_OFFICE_SOURCE_BYTES),
        _ => return false,
    };
    mime_type == expected && (1..=maximum).contains(&size)
}

fn projection<'a>(
    row: &'a Value,
    camel: &str,
    snake: &str,
) -> Result<Option<&'a Value>, ClientError> {
    let value = aliased(row, camel, snake)?;
    Ok(value.and_then(|value| {
        if value.is_null() || value.get("none").is_some() || value.get("None").is_some() {
            return None;
        }
        match value.get("some").or_else(|| value.get("Some")) {
            Some(inner) => match inner.as_array() {
                Some(items) if items.len() == 1 => Some(&items[0]),
                Some(_) => None,
                None => Some(inner),
            },
            None => Some(value),
        }
    }))
}

fn text(row: &Value, camel: &str, snake: &str) -> Result<Option<String>, ClientError> {
    Ok(projection(row, camel, snake)?
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned))
}

fn unsigned(row: &Value, camel: &str, snake: &str) -> Result<Option<u64>, ClientError> {
    Ok(projection(row, camel, snake)?
        .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok())))
}

fn boolean(row: &Value, camel: &str, snake: &str) -> Result<Option<bool>, ClientError> {
    Ok(projection(row, camel, snake)?.and_then(Value::as_bool))
}
