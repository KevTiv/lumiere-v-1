//! Server-owned document extraction and governed evidence ingestion.
//!
//! This boundary deliberately accepts document identities, never index text.
//! It resolves the current DMS version and its immutable object-store blob,
//! verifies the stored checksum, extracts bounded text, and only then invokes
//! the fixed evidence and semantic-index reducers. Each step is idempotent so
//! a partially completed request can be retried safely.

use std::{collections::HashSet, net::IpAddr, sync::Arc};

use axum::{http::HeaderMap, routing::post, Json, Router};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use lumiere_auth_context::ActorContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    commands::{dispatch_ai_evidence_mutation, dispatch_ai_evidence_search_mutation},
    document_blobs::{managed_blob_url, read_authorized_document_blob, record_indexing_receipt},
    error::ApiError,
    query_exec::resolve_membership_company_id,
    sats::sats_option,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::{presented_api_token, OrgSession},
};

const MAX_EXTRACT_BYTES: usize = 10 * 1024 * 1024;
const MAX_EXTRACT_CHARS: usize = 32_768;
const MAX_PDF_PAGES: usize = 200;
const MAX_OCR_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IngestDocumentBody {
    company_id: u64,
    document_id: Option<u64>,
    object_key: Option<String>,
    language: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct IngestDocumentResponse {
    document_id: u64,
    version_id: u64,
    object_key: String,
    extracted_chars: usize,
    processor: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct EvidenceLifecycleBody {
    company_id: u64,
    document_id: u64,
    change_kind: String,
    reason: String,
}

#[derive(Debug)]
struct CurrentDocument {
    company_id: u64,
    current_version_id: u64,
    version_number: u64,
    title: String,
    url: String,
    checksum: String,
    mimetype: String,
    is_deleted: bool,
}

fn document_source_version_params(
    document: &CurrentDocument,
    version_key: &str,
    object_key: &str,
    source_url: Option<&str>,
    predecessor_id: Option<u64>,
) -> Value {
    json!({
        "version": version_key,
        "edition": sats_option(Some(format!("DMS version {}", document.version_number))),
        "publication_date_micros": sats_option::<i64>(None),
        "uri": sats_option(Some(source_url.unwrap_or(&document.url))),
        "retrieved_at_micros": sats_option::<i64>(None),
        "content_hash": sats_option(Some(document.checksum.as_str())),
        "snapshot_ref": sats_option(Some(object_key)),
        "origin": "user_provided",
        "verification": "inspected",
        "supersedes_version_id": sats_option(predecessor_id),
    })
}

fn value_u64(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    // Company and current-version IDs are nullable SATS values on document rows.
    crate::query_exec::row_u64(row, camel, snake).ok().flatten()
}

fn value_text<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    let value = row.get(camel).or_else(|| row.get(snake))?;
    match value {
        Value::String(text) => Some(text),
        // DocumentVersion.checksum is Option<String> in canonical SATS SQL.
        // Keep the wrapper when reading the row, then decode its one payload.
        Value::Object(option) if option.len() == 1 => match option.get("some")? {
            Value::String(text) => Some(text),
            Value::Array(payload) if payload.len() == 1 => payload[0].as_str(),
            _ => None,
        },
        _ => None,
    }
}

fn value_bool(row: &Value, camel: &str, snake: &str) -> Option<bool> {
    row.get(camel)
        .or_else(|| row.get(snake))
        .and_then(Value::as_bool)
}

async fn load_current_document(
    context: &TrustedOperationContext,
    organization_id: u64,
    document_id: u64,
) -> Result<CurrentDocument, ApiError> {
    let documents = context
        .client()
        .query_sql_sats(&format!(
            "SELECT * FROM document WHERE organization_id = {organization_id} AND id = {document_id} LIMIT 2"
        ))
        .await
        .map_err(ApiError::internal)?;
    if documents.len() != 1 {
        return Err(ApiError::NotFound("document not found".into()));
    }
    let document = &documents[0];
    let company_id = value_u64(document, "companyId", "company_id")
        .ok_or_else(|| ApiError::Unprocessable("document is not company-scoped".into()))?;
    let current_version_id = value_u64(document, "currentVersionId", "current_version_id")
        .ok_or_else(|| ApiError::Conflict("document has no current version".into()))?;
    let is_deleted = value_bool(document, "isDeleted", "is_deleted").unwrap_or(false);

    let versions = context
        .client()
        .query_sql_sats(&format!(
            "SELECT * FROM document_version WHERE organization_id = {organization_id} AND id = {current_version_id} AND document_id = {document_id} LIMIT 2"
        ))
        .await
        .map_err(ApiError::internal)?;
    if versions.len() != 1 {
        return Err(ApiError::Conflict(
            "current document version could not be resolved".into(),
        ));
    }
    let version = &versions[0];
    Ok(CurrentDocument {
        company_id,
        current_version_id,
        title: value_text(document, "name", "name")
            .ok_or_else(|| ApiError::Internal("invalid document title".into()))?
            .to_owned(),
        version_number: value_u64(version, "versionNumber", "version_number")
            .ok_or_else(|| ApiError::Internal("invalid document version number".into()))?,
        url: value_text(version, "url", "url")
            .ok_or_else(|| ApiError::Conflict("document version has no blob URL".into()))?
            .to_owned(),
        checksum: value_text(version, "checksum", "checksum")
            .ok_or_else(|| ApiError::Conflict("document version has no checksum".into()))?
            .to_ascii_lowercase(),
        mimetype: value_text(version, "mimetype", "mimetype")
            .ok_or_else(|| ApiError::Conflict("document version has no mimetype".into()))?
            .to_owned(),
        is_deleted,
    })
}

async fn resolve_ingestion_document_id(
    context: &TrustedOperationContext,
    organization_id: u64,
    body: &IngestDocumentBody,
) -> Result<u64, ApiError> {
    match (body.document_id, body.object_key.as_deref()) {
        (Some(document_id), None) if document_id > 0 => Ok(document_id),
        (None, Some(object_key)) => {
            let url = managed_blob_url(organization_id, object_key)?;
            let versions = context
                .client()
                .query_sql_sats(&format!(
                    "SELECT * FROM document_version WHERE organization_id = {organization_id} AND url = '{url}' AND is_current = true LIMIT 2"
                ))
                .await
                .map_err(ApiError::internal)?;
            if versions.len() != 1 {
                return Err(ApiError::Conflict(
                    "managed blob is not the unique current document version".into(),
                ));
            }
            value_u64(&versions[0], "documentId", "document_id")
                .ok_or_else(|| ApiError::Internal("invalid document version owner".into()))
        }
        _ => Err(ApiError::BadRequest(
            "provide exactly one of documentId or objectKey".into(),
        )),
    }
}

fn bounded_text(text: &str) -> Result<Option<String>, ApiError> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    // Inspection covers the complete extraction. Never discard a tail before
    // checking it, or turn a provider's oversized response into a clean excerpt.
    inspect_extracted_text(text)?;
    if text.chars().count() > MAX_EXTRACT_CHARS {
        return Err(ApiError::Unprocessable(
            "document text exceeds the evidence extraction limit".into(),
        ));
    }
    Ok(Some(text.to_owned()))
}

fn inspect_extracted_text(text: &str) -> Result<(), ApiError> {
    let inspection = lumiere_file_inspection::inspect_text(text)
        .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
    if !inspection.ai_allowed {
        return Err(ApiError::Unprocessable(
            "extracted document text is retained for manual use; AI indexing is withheld".into(),
        ));
    }
    Ok(())
}

fn verify_extracted_dataset(csv: &str, expected_digest: Option<&str>) -> Result<(), ApiError> {
    let inspected = lumiere_file_inspection::inspect_csv(csv)
        .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
    if expected_digest != Some(inspected.dataset_sha256.as_str()) {
        return Err(ApiError::Conflict(
            "extracted workbook dataset does not match its inspected version".into(),
        ));
    }
    if !inspected.report.ai_allowed {
        return Err(ApiError::Unprocessable(
            "extracted workbook dataset is not admitted for AI indexing".into(),
        ));
    }
    Ok(())
}

fn strip_html(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut inside_tag = false;
    for character in input.chars() {
        match character {
            '<' => inside_tag = true,
            '>' => {
                inside_tag = false;
                result.push(' ');
            }
            _ if !inside_tag => result.push(character),
            _ => {}
        }
    }
    result
}

/// Extract text from bytes already resolved through the server-owned blob
/// store. Callers cannot supply replacement text through this seam.
pub(crate) fn extract_server_owned_text(
    content_type: &str,
    bytes: &[u8],
) -> Result<Option<String>, ApiError> {
    if bytes.len() > MAX_EXTRACT_BYTES {
        return Err(ApiError::Unprocessable(
            "document exceeds the extraction byte limit".into(),
        ));
    }
    let content_type = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if content_type == "application/pdf" {
        let document = printpdf::lopdf::Document::load_mem(bytes)
            .map_err(|_| ApiError::Unprocessable("invalid PDF document".into()))?;
        let pages = document.get_pages();
        if pages.len() > MAX_PDF_PAGES {
            return Err(ApiError::Unprocessable(
                "PDF exceeds the evidence extraction page limit".into(),
            ));
        }
        let pages: Vec<u32> = pages.keys().copied().collect();
        return match document.extract_text(&pages) {
            Ok(text) => bounded_text(&text),
            // A valid scanned PDF can have no native text layer.
            Err(_) => Ok(None),
        };
    }
    if content_type == "text/html" || content_type == "application/xhtml+xml" {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| ApiError::Unprocessable("document text is not UTF-8".into()))?;
        return bounded_text(&strip_html(text));
    }
    if content_type.starts_with("text/")
        || matches!(
            content_type.as_str(),
            "application/json" | "application/xml"
        )
    {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| ApiError::Unprocessable("document text is not UTF-8".into()))?;
        return bounded_text(text);
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OcrPage {
    index: u32,
    markdown: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OcrResult {
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    version_id: u64,
    source_sha256: String,
    text: String,
    model: String,
    pages_processed: u32,
    confidence: Option<f32>,
    pages: Vec<OcrPage>,
}

fn ocr_page_allowance(content_type: &str, bytes: &[u8]) -> Result<u32, ApiError> {
    match content_type {
        "application/pdf" => {
            let pdf = printpdf::lopdf::Document::load_mem(bytes)
                .map_err(|_| ApiError::Unprocessable("invalid PDF document".into()))?;
            let pages = pdf.get_pages().len();
            if pages == 0 || pages > MAX_PDF_PAGES {
                return Err(ApiError::Unprocessable(
                    "PDF exceeds OCR page limits".into(),
                ));
            }
            Ok(pages as u32)
        }
        "image/png" | "image/jpeg" | "image/webp" => Ok(1),
        _ => Err(ApiError::Unprocessable(
            "document type has no supported OCR extractor".into(),
        )),
    }
}

fn validate_ocr_result(
    result: OcrResult,
    organization_id: u64,
    document_id: u64,
    document: &CurrentDocument,
    pages: u32,
) -> Result<(String, Value), ApiError> {
    if result.organization_id != organization_id
        || result.company_id != document.company_id
        || result.document_id != document_id
        || result.version_id != document.current_version_id
        || result.source_sha256 != document.checksum
        || result.pages_processed != pages
        || result.pages.len() != pages as usize
        || result.confidence.is_some()
        || !result.model.starts_with("mistral-ocr-")
        || result.model.ends_with("latest")
        || !result
            .pages
            .iter()
            .enumerate()
            .all(|(index, page)| page.index == index as u32)
        || result
            .pages
            .iter()
            .map(|page| page.markdown.as_str())
            .collect::<Vec<_>>()
            .join("\n\n")
            != result.text
    {
        return Err(ApiError::Unavailable(
            "OCR result does not match the document version".into(),
        ));
    }
    bounded_text(&result.text)?
        .ok_or_else(|| ApiError::Unprocessable("OCR returned no document text".into()))?;
    // Preserve exact page offsets; validation above inspects the complete output.
    let text = result.text;
    let mut offset = 0;
    let page_provenance = result.pages.iter().map(|page| {
        let start = offset;
        offset += page.markdown.len();
        let provenance = json!({"index":page.index,"textSha256":format!("{:x}",Sha256::digest(page.markdown.as_bytes())),
            "startByte":start,"endByte":offset});
        offset += 2;
        provenance
    }).collect::<Vec<_>>();
    Ok((
        text,
        json!({"provider":"mistral", "model":result.model,"pagesProcessed":pages,
        "sourceSha256":result.source_sha256,"documentId":document_id,"versionId":document.current_version_id,
        "confidence":null,"pages":page_provenance}),
    ))
}

#[allow(clippy::too_many_arguments)]
async fn extract_with_ocr(
    state: &AppState,
    context: &TrustedOperationContext,
    api_token: &str,
    organization_id: u64,
    document_id: u64,
    document: &CurrentDocument,
    content_type: &str,
    bytes: &[u8],
    language: Option<&str>,
) -> Result<(String, String, Option<Value>), ApiError> {
    if let Some(text) = extract_server_owned_text(content_type, bytes)? {
        return Ok((text, "native".into(), None));
    }
    let pages = ocr_page_allowance(content_type, bytes)?;
    let secret = std::env::var("LUMIERE_AI_GATEWAY_INTERNAL_SECRET")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::Unavailable("document OCR is not configured".into()))?;
    let actor_headers = ActorContext::new(
        context.actor_identity(),
        api_token,
        organization_id,
        document.company_id,
    )
    .and_then(|actor| actor.headers())
    .map_err(|_| ApiError::Unauthorized)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(ApiError::internal)?;
    let mut response = client.post(format!("{}/v1/documents/ocr",state.config.ai_gateway_url.trim_end_matches('/')))
        .header("x-lumiere-gateway-secret",secret).headers(actor_headers)
        .json(&json!({"organizationId":organization_id,"companyId":document.company_id,
            "documentId":document_id,"versionId":document.current_version_id,"sourceSha256":document.checksum,
            "contentType":content_type,"contentBase64":BASE64.encode(bytes),"pageAllowance":pages,"language":language}))
        .send().await.map_err(|_|ApiError::Unavailable("document OCR is unavailable".into()))?;
    require_ocr_success(response.status())?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_OCR_RESPONSE_BYTES as u64)
    {
        return Err(ApiError::Unavailable(
            "OCR response exceeds its byte bound".into(),
        ));
    }
    let mut output = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ApiError::Unavailable("OCR response is unavailable".into()))?
    {
        if output.len().saturating_add(chunk.len()) > MAX_OCR_RESPONSE_BYTES {
            return Err(ApiError::Unavailable(
                "OCR response exceeds its byte bound".into(),
            ));
        }
        output.extend_from_slice(&chunk);
    }
    let result: OcrResult = serde_json::from_slice(&output)
        .map_err(|_| ApiError::Unavailable("invalid OCR response".into()))?;
    let (text, provenance) =
        validate_ocr_result(result, organization_id, document_id, document, pages)?;
    Ok((text, "mistral_ocr".into(), Some(provenance)))
}

fn require_ocr_success(status: reqwest::StatusCode) -> Result<(), ApiError> {
    match status {
        status if status.is_success() => Ok(()),
        reqwest::StatusCode::FORBIDDEN => Err(ApiError::Forbidden(
            "OCR is not permitted for this document. Check OCR access and the company AI profile."
                .into(),
        )),
        _ => Err(ApiError::Unavailable(
            "document OCR admission or extraction is unavailable".into(),
        )),
    }
}

async fn ingest_document(
    axum::extract::State(state): axum::extract::State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    Json(body): Json<IngestDocumentBody>,
) -> Result<Json<IngestDocumentResponse>, ApiError> {
    if body.company_id == 0 {
        return Err(ApiError::BadRequest("invalid companyId".into()));
    }
    let api_token = presented_api_token(&headers, &cookies)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let requested_company = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(body.company_id),
        "evidence ingestion company scope mismatch",
    )
    .await?;
    let document_id = resolve_ingestion_document_id(&context, organization_id, &body).await?;
    let document = load_current_document(&context, organization_id, document_id).await?;
    if let Some(object_key) = body.object_key.as_deref() {
        if managed_blob_url(organization_id, object_key)? != document.url {
            return Err(ApiError::Conflict(
                "the requested document version changed before indexing".into(),
            ));
        }
    }
    if document.company_id != requested_company || document.is_deleted {
        return Err(ApiError::NotFound("document not found".into()));
    }
    let blob = read_authorized_document_blob(
        &state,
        &session,
        requested_company,
        document_id,
        &document.url,
    )
    .await?;
    if blob.checksum != document.checksum || blob.content_type != document.mimetype {
        return Err(ApiError::Conflict(
            "document version does not match its server-owned blob".into(),
        ));
    }
    let indexed = async {
        let (content, processor, ocr_provenance) = if blob.content_type
            == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        {
            let extracted = crate::file_extraction::inspect_xlsx(&blob.bytes).await?;
            verify_extracted_dataset(
                &extracted.csv_text,
                blob.inspection.dataset_sha256.as_deref(),
            )?;
            (extracted.csv_text, "restricted_xlsx".to_owned(), None)
        } else {
            extract_with_ocr(
                &state,
                &context,
                &api_token,
                organization_id,
                document_id,
                &document,
                &blob.content_type,
                &blob.bytes,
                body.language.as_deref(),
            )
            .await?
        };
        // Paid extraction can outlive a user replacing/deleting the DMS version.
        // Re-resolve current scope before recording derived evidence as current.
        let current = load_current_document(&context, organization_id, document_id).await?;
        if current.current_version_id != document.current_version_id
            || current.checksum != document.checksum
            || current.company_id != requested_company
            || current.is_deleted
        {
            return Err(ApiError::Conflict(
                "document changed while evidence was extracted".into(),
            ));
        }
        let extracted_chars = content.chars().count();
        let indexing_jobs = persist_document_evidence(
            &state,
            &session,
            &context,
            organization_id,
            requested_company,
            document_id,
            &document,
            &blob.object_key,
            blob.source_url.as_deref(),
            &content,
            &processor,
            &blob.inspection,
            ocr_provenance.as_ref(),
        )
        .await?;
        crate::document_blobs::upload_receipts::record_indexing_manifest(
            &state.config.document_blob_store,
            &blob.object_key,
            document_id,
            &blob.checksum,
            &indexing_jobs,
        )
        .await?;
        Ok::<_, ApiError>((extracted_chars, processor))
    }
    .await;
    // Queue failures do not undo the blob or document. Keep a durable result
    // so the user can recover after refresh without submitting those again.
    record_indexing_receipt(
        &state.config.document_blob_store,
        &blob.object_key,
        document_id,
        &blob.checksum,
        indexed.is_ok(),
    )
    .await?;
    let (extracted_chars, processor) = indexed?;
    Ok(Json(IngestDocumentResponse {
        document_id,
        version_id: document.current_version_id,
        object_key: blob.object_key,
        extracted_chars,
        processor,
    }))
}

fn document_version_key(version_number: u64, checksum: &str) -> String {
    format!(
        "v{version_number}-{}",
        checksum.get(..16).unwrap_or(checksum)
    )
}

/// Confirm that indexed evidence still describes the file the actor just read.
pub(crate) async fn require_current_evidence_version(
    context: &TrustedOperationContext,
    company_id: u64,
    document_id: u64,
    expected_version: &str,
) -> Result<(), ApiError> {
    let document = load_current_document(context, context.organization_id(), document_id).await?;
    if document.company_id != company_id
        || document.is_deleted
        || document_version_key(document.version_number, &document.checksum) != expected_version
    {
        return Err(ApiError::NotFound(
            "Current document evidence not found".into(),
        ));
    }
    Ok(())
}

fn passage_chunks(text: &str) -> Vec<(String, String, usize, usize)> {
    // Below the Mistral embedding input ceiling (16KiB), including UTF-8.
    const MAX_PASSAGE_BYTES: usize = 8_192;
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < text.len() {
        let mut end = (start + MAX_PASSAGE_BYTES).min(text.len());
        while end > start && !text.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            end = text.len();
        }
        if !text[start..end].trim().is_empty() {
            chunks.push((
                format!("chars-{start}"),
                text[start..end].to_owned(),
                start,
                end,
            ));
        }
        start = end;
    }
    chunks
}

async fn exact_row_id(rows: Vec<Value>, description: &str) -> Result<u64, ApiError> {
    if rows.len() != 1 {
        return Err(ApiError::Internal(format!(
            "{description} could not be resolved uniquely"
        )));
    }
    value_u64(&rows[0], "id", "id")
        .ok_or_else(|| ApiError::Internal(format!("invalid {description} id")))
}

async fn read_document_embedding_job_id(
    client: &stdb_client::StdbClient,
    organization_id: u64,
    company_id: u64,
    semantic_key: &str,
) -> Result<u64, ApiError> {
    // This key is server-derived. Nullable company_id cannot be compared to a
    // scalar in HTTP SQL; validate the exact job's decoded ownership instead.
    let jobs = client.query_sql(&format!(
        "SELECT id, organization_id, company_id, queue_name, semantic_key FROM queue_job WHERE organization_id = {organization_id} AND queue_name = 'embedding' AND semantic_key = '{semantic_key}' LIMIT 2"
    )).await.map_err(ApiError::internal)?;
    if jobs.len() != 1
        || value_u64(&jobs[0], "organizationId", "organization_id") != Some(organization_id)
        || value_u64(&jobs[0], "companyId", "company_id") != Some(company_id)
        || value_text(&jobs[0], "queueName", "queue_name") != Some("embedding")
        || value_text(&jobs[0], "semanticKey", "semantic_key") != Some(semantic_key)
    {
        return Err(ApiError::Internal(
            "document embedding job is missing, ambiguous or outside its exact scope".into(),
        ));
    }
    exact_row_id(jobs, "document embedding job").await
}

/// Read the persisted metadata through the gateway, which owns the dedicated
/// sender-scoped SpacetimeDB reader. Writes still use the actor's session.
struct DocumentEvidenceReadback {
    client: reqwest::Client,
    url: String,
    secret: String,
    organization_id: u64,
    company_id: u64,
    document_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentEvidenceVersions {
    source_id: Option<u64>,
    versions: Vec<Value>,
}

#[derive(Deserialize)]
struct DocumentEvidencePassages {
    passages: Vec<Value>,
}

impl DocumentEvidenceReadback {
    fn new(
        state: &AppState,
        organization_id: u64,
        company_id: u64,
        document_id: u64,
    ) -> Result<Self, ApiError> {
        let secret = std::env::var("LUMIERE_AI_GATEWAY_INTERNAL_SECRET")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                ApiError::Unavailable("Document evidence reader is unavailable".into())
            })?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(ApiError::internal)?;
        Ok(Self {
            client,
            url: format!(
                "{}/v1/internal/documents/evidence-readback",
                state.config.ai_gateway_url.trim_end_matches('/')
            ),
            secret,
            organization_id,
            company_id,
            document_id,
        })
    }

    async fn read<T: serde::de::DeserializeOwned>(
        &self,
        passage: Option<Value>,
    ) -> Result<T, ApiError> {
        fn unavailable() -> ApiError {
            ApiError::Unavailable("Document evidence reader is unavailable".into())
        }
        self.client
            .post(&self.url)
            .header("x-lumiere-gateway-secret", &self.secret)
            .json(&json!({
                "organizationId": self.organization_id,
                "companyId": self.company_id,
                "documentId": self.document_id,
                "passage": passage,
            }))
            .send()
            .await
            .map_err(|_| unavailable())?
            .error_for_status()
            .map_err(|_| unavailable())?
            .json()
            .await
            .map_err(|_| unavailable())
    }
}

#[allow(clippy::too_many_arguments)]
async fn persist_document_evidence(
    state: &AppState,
    session: &crate::session::ApiSession,
    context: &TrustedOperationContext,
    organization_id: u64,
    company_id: u64,
    document_id: u64,
    document: &CurrentDocument,
    object_key: &str,
    source_url: Option<&str>,
    content: &str,
    processor: &str,
    inspection: &crate::document_blobs::BlobInspectionReceipt,
    ocr_provenance: Option<&Value>,
) -> Result<Vec<crate::document_blobs::upload_receipts::IndexingJobRef>, ApiError> {
    // Keep this check at the mutation owner as well as the extractor, so any
    // future caller cannot persist unchecked OCR or other derived text.
    inspect_extracted_text(content)?;
    let evidence_reader =
        DocumentEvidenceReadback::new(state, organization_id, company_id, document_id)?;
    let source_key = format!("document:{document_id}");
    dispatch_ai_evidence_mutation(
        state,
        session,
        "record_ai_evidence_source",
        json!([organization_id, company_id, {
            "source_kind": "document",
            "source_key": source_key,
            "title": document.title,
            "author_attribution": "unknown",
            "authors": [],
            "author_organization": sats_option::<&str>(None),
            "scope": "company",
            "retention_policy": "retain_snapshot",
        }]),
    )
    .await?;
    let readback: DocumentEvidenceVersions = evidence_reader.read(None).await?;
    let source_id = readback.source_id.ok_or_else(|| {
        ApiError::Internal("persisted document evidence source could not be resolved".into())
    })?;

    let version_key = document_version_key(document.version_number, &document.checksum);
    let existing_versions = readback.versions;
    let existing = existing_versions
        .iter()
        .find(|row| value_text(row, "version", "version") == Some(version_key.as_str()));
    let predecessor_id = existing
        .and_then(|row| value_u64(row, "supersedesVersionId", "supersedes_version_id"))
        .or_else(|| {
            existing_versions.iter().find_map(|row| {
                (value_text(row, "status", "status") == Some("current")
                    && value_text(row, "version", "version") != Some(version_key.as_str()))
                .then(|| value_u64(row, "id", "id"))
                .flatten()
            })
        });
    dispatch_ai_evidence_mutation(
        state,
        session,
        "record_ai_evidence_source_version",
        json!([
            organization_id,
            company_id,
            source_id,
            document_source_version_params(
                document,
                &version_key,
                object_key,
                source_url,
                predecessor_id,
            )
        ]),
    )
    .await?;
    let readback: DocumentEvidenceVersions = evidence_reader.read(None).await?;
    if readback.source_id != Some(source_id) {
        return Err(ApiError::Conflict(
            "document evidence source changed while indexing".into(),
        ));
    }
    let source_version_id = exact_row_id(
        readback
            .versions
            .into_iter()
            .filter(|row| value_text(row, "version", "version") == Some(version_key.as_str()))
            .collect(),
        "document evidence version",
    )
    .await?;
    if let Some(predecessor_id) = predecessor_id {
        if predecessor_id != source_version_id
            && existing_versions.iter().any(|row| {
                value_u64(row, "id", "id") == Some(predecessor_id)
                    && value_text(row, "status", "status") == Some("current")
            })
        {
            dispatch_ai_evidence_mutation(
                state,
                session,
                "record_ai_evidence_source_change",
                json!([organization_id, company_id, predecessor_id, {
                    "change_kind": "corrected",
                    "replacement_version_id": sats_option(Some(source_version_id)),
                    "reason": format!("DMS document {document_id} current version changed"),
                }]),
            )
            .await?;
        }
    }
    let text_origin = if matches!(processor, "external_ocr" | "mistral_ocr") {
        "ocr"
    } else {
        "extraction"
    };
    let mut admission_provenance = document_evidence_provenance(inspection, content, processor);
    if let Some(ocr) = ocr_provenance {
        admission_provenance["ocr"] = ocr.clone();
    }
    let mut indexing_jobs = Vec::new();
    for (passage_key, passage_text, start, end) in passage_chunks(content) {
        let source_version = document_version_key(document.version_number, &document.checksum);
        dispatch_ai_evidence_mutation(
            state,
            session,
            "record_ai_evidence_passage",
            json!([organization_id, company_id, {
                "source_kind": "document",
                "source_key": source_key,
                "source_version": source_version,
                "passage_key": passage_key,
                "passage_text": passage_text,
                "effective_from_micros": sats_option::<i64>(None),
                "effective_to_micros": sats_option::<i64>(None),
                "applicability": [format!("document:{document_id}")],
                "source_version_id": sats_option(Some(source_version_id)),
                "coordinates": [format!("chars:{start}-{end}")],
                "text_origin": text_origin,
                "processor_ref": sats_option(Some(format!("server.document_blob_ingestion.v1:{processor}"))),
            }]),
        )
        .await?;
        let readback: DocumentEvidencePassages = evidence_reader
            .read(Some(json!({
                "versionNumber": document.version_number,
                "checksum": document.checksum,
                "startByte": start,
            })))
            .await?;
        let [passage] = readback.passages.as_slice() else {
            return Err(ApiError::Internal(
                "persisted passage could not be resolved uniquely".into(),
            ));
        };
        if value_u64(passage, "sourceVersionId", "source_version_id") != Some(source_version_id) {
            return Err(ApiError::Conflict(
                "persisted passage is linked to a different evidence version".into(),
            ));
        }
        let passage_id = value_u64(passage, "id", "id")
            .ok_or_else(|| ApiError::Internal("invalid persisted passage id".into()))?;
        let content_hash = value_text(passage, "contentHash", "content_hash")
            .ok_or_else(|| ApiError::Internal("invalid persisted passage hash".into()))?;
        if content_hash != hex::encode(Sha256::digest(passage_text.as_bytes())) {
            return Err(ApiError::Conflict(
                "persisted passage differs from the extracted blob text".into(),
            ));
        }
        dispatch_ai_evidence_search_mutation(
            state,
            session,
            "upsert_search_embedding",
            json!([organization_id, company_id, {
                "content_type": "ai_evidence_passage",
                "content_id": passage_id,
                "expected_fingerprint": content_hash,
                "index_generation": "semantic-index-v1",
                "metadata": sats_option(Some(json!({
                    "sourceKind": "document",
                    "sourceKey": format!("document:{document_id}"),
                    "sourceVersion": document_version_key(document.version_number, &document.checksum),
                    "passageKey": passage_key,
                    "admission": admission_provenance,
                }).to_string())),
            }]),
        )
        .await?;
        dispatch_ai_evidence_search_mutation(
            state,
            session,
            "request_embedding_job",
            json!([
                organization_id,
                company_id,
                "ai_evidence_passage",
                passage_id,
                content_hash,
                "semantic-index-v1"
            ]),
        )
        .await?;
        let semantic_key =
            format!("embedding:ai_evidence_passage:{passage_id}:{content_hash}:semantic-index-v1");
        let job_id = read_document_embedding_job_id(
            context.client(),
            organization_id,
            company_id,
            &semantic_key,
        )
        .await?;
        indexing_jobs.push(crate::document_blobs::upload_receipts::IndexingJobRef {
            job_id,
            passage_id,
            fingerprint: content_hash.to_owned(),
        });
    }
    Ok(indexing_jobs)
}

fn document_evidence_provenance(
    inspection: &crate::document_blobs::BlobInspectionReceipt,
    content: &str,
    processor: &str,
) -> Value {
    json!({
        "instructionTrust": "untrusted",
        "inspectionPolicyVersion": inspection.policy_version,
        "contentPolicyVersion": lumiere_file_inspection::INSPECTION_POLICY_VERSION,
        "sourceSha256": inspection.source_sha256,
        "datasetSha256": inspection.dataset_sha256,
        "extractedTextSha256": hex::encode(Sha256::digest(content.as_bytes())),
        "extractionProcessor": processor,
    })
}

fn lifecycle_versions(versions: Vec<Value>) -> Result<Vec<(u64, String)>, ApiError> {
    versions
        .into_iter()
        .map(|row| {
            let id = value_u64(&row, "id", "id")
                .ok_or_else(|| ApiError::Internal("invalid evidence version id".into()))?;
            let status = value_text(&row, "status", "status")
                .ok_or_else(|| ApiError::Internal("invalid evidence version status".into()))?
                .to_owned();
            Ok((id, status))
        })
        .collect()
}

async fn change_document_evidence(
    axum::extract::State(state): axum::extract::State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(body): Json<EvidenceLifecycleBody>,
) -> Result<Json<Value>, ApiError> {
    if body.company_id == 0
        || body.document_id == 0
        || !matches!(body.change_kind.as_str(), "access_revoked" | "deleted")
        || body.reason.trim().is_empty()
        || body.reason.len() > 2_000
    {
        return Err(ApiError::BadRequest(
            "invalid evidence lifecycle request".into(),
        ));
    }
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(body.company_id),
        "evidence lifecycle company scope mismatch",
    )
    .await?;
    let document = load_current_document(&context, organization_id, body.document_id).await?;
    if document.company_id != company_id {
        return Err(ApiError::NotFound("document not found".into()));
    }
    if body.change_kind == "deleted" && !document.is_deleted {
        return Err(ApiError::Conflict(
            "document must be deleted before its evidence is tombstoned".into(),
        ));
    }
    let readback: DocumentEvidenceVersions =
        DocumentEvidenceReadback::new(&state, organization_id, company_id, body.document_id)?
            .read(None)
            .await?;
    let source_versions = lifecycle_versions(readback.versions)?;
    let target_rank = if body.change_kind == "deleted" { 4 } else { 3 };
    let mut changed = Vec::new();
    for (source_version_id, status) in source_versions {
        let rank = match status.as_str() {
            "current" => 0,
            "superseded" => 1,
            "retracted" => 2,
            "access_revoked" => 3,
            "deleted" => 4,
            _ => 5,
        };
        if rank >= target_rank {
            continue;
        }
        dispatch_ai_evidence_mutation(
            &state,
            &session,
            "record_ai_evidence_source_change",
            json!([organization_id, company_id, source_version_id, {
                "change_kind": body.change_kind,
                "replacement_version_id": sats_option::<u64>(None),
                "reason": body.reason.trim(),
            }]),
        )
        .await?;
        changed.push(source_version_id);
    }
    Ok(Json(
        json!({ "ok": true, "changedSourceVersionIds": changed }),
    ))
}

/// Validate a network ingestion target against a mandatory, exact hostname
/// allowlist. Redirects must remain disabled by the caller.
pub(crate) fn validate_network_url(
    raw: &str,
    allowlisted_hosts: &HashSet<String>,
) -> Result<reqwest::Url, ApiError> {
    let url =
        reqwest::Url::parse(raw).map_err(|_| ApiError::BadRequest("invalid source URL".into()))?;
    let host = url
        .host_str()
        .ok_or_else(|| ApiError::BadRequest("source URL has no host".into()))?
        .to_ascii_lowercase();
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || host.parse::<IpAddr>().is_ok()
        || !allowlisted_hosts.contains(&host)
    {
        return Err(ApiError::Forbidden(
            "source URL is not on the evidence ingestion allowlist".into(),
        ));
    }
    Ok(url)
}

pub(crate) fn configured_network_hosts() -> Result<HashSet<String>, ApiError> {
    let hosts: HashSet<String> = std::env::var("LUMIERE_EVIDENCE_NETWORK_HOSTS")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    if hosts.is_empty() {
        return Err(ApiError::Forbidden(
            "network evidence ingestion is disabled".into(),
        ));
    }
    Ok(hosts)
}

pub(crate) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/ai/evidence/ingestion/documents", post(ingest_document))
        .route(
            "/ai/evidence/ingestion/documents/lifecycle",
            post(change_document_evidence),
        )
}

#[cfg(test)]
#[path = "evidence_ingestion_tests.rs"]
mod tests;
