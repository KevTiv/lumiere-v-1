use std::path::Path;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::{Method, Response};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::wire::Data;
use crate::{ClientError, DesktopClient, Scoped, SessionSnapshot};

use super::{
    ExpenseAttempt, ExpenseCheckpoint, ExpenseError, find_request_record, required_id,
    required_text, scoped_parameters,
};

pub const MAX_RECEIPT_BYTES: usize = 20 * 1024 * 1024;
const MAX_PDF_BYTES: usize = 16 * 1024 * 1024;
const MAX_BLOB_REPLY_BYTES: usize = 64 * 1024;
const PRESIGN: &str = "/api/documents/blobs/presign";
const COMPLETE: &str = "/api/documents/blobs/complete";
const CREATE_RECEIPT: &str = "/api/operations/erp.create_expense_receipt";
const RECEIPTS: &str = "/api/query/expense-receipts";

pub(super) type PersistReceipt<'a> =
    dyn FnMut(&ExpenseCheckpoint) -> Result<(), String> + Send + 'a;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReceiptMetadata {
    pub file_name: String,
    pub mime_type: String,
    pub file_size: u64,
    pub sha256: String,
}

pub fn validate_expense_receipt(
    file_name: &str,
    data: &[u8],
) -> Result<ReceiptMetadata, ExpenseError> {
    let mime_type = declared_mime(file_name).ok_or(ExpenseError::InvalidReceipt)?;
    if data.is_empty() || data.len() > size_limit(mime_type) {
        return Err(ExpenseError::InvalidReceiptSize);
    }
    let valid_header = match mime_type {
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "image/webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
        "application/pdf" => data.starts_with(b"%PDF-"),
        _ => false,
    };
    if !valid_header {
        return Err(ExpenseError::InvalidReceipt);
    }
    Ok(ReceiptMetadata {
        file_name: file_name.into(),
        mime_type: mime_type.into(),
        file_size: data.len() as u64,
        sha256: format!("{:x}", Sha256::digest(data)),
    })
}

fn declared_mime(file_name: &str) -> Option<&'static str> {
    if file_name.trim().is_empty()
        || file_name.len() > 255
        || file_name
            .chars()
            .any(|character| character.is_control() || matches!(character, '/' | '\\'))
    {
        return None;
    }
    match Path::new(file_name)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "pdf" => Some("application/pdf"),
        _ => None,
    }
}

fn size_limit(mime_type: &str) -> usize {
    if mime_type == "application/pdf" {
        MAX_PDF_BYTES
    } else {
        MAX_RECEIPT_BYTES
    }
}

fn server_file_name(name: &str) -> String {
    name.chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_' | ' ') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ReceiptCheckpoint {
    metadata: ReceiptMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    upload: Option<UploadCheckpoint>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct UploadCheckpoint {
    object_key: String,
    completed: bool,
    receipt_id: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reservation {
    object_key: String,
    upload_url: String,
    completed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Completion {
    object_key: String,
    file_size: u64,
    checksum: String,
    mimetype: String,
    file_name: String,
    inspection: Inspection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inspection {
    organization_id: u64,
    company_id: u64,
    object_key: String,
    source_sha256: String,
    source_size: u64,
    content_type: String,
    file_name: String,
}

impl ReceiptCheckpoint {
    pub(super) fn metadata(&self) -> &ReceiptMetadata {
        &self.metadata
    }

    pub(super) fn validate(&self, organization_id: u64) -> Result<(), ExpenseError> {
        let metadata = &self.metadata;
        if declared_mime(&metadata.file_name) != Some(metadata.mime_type.as_str())
            || metadata.file_size == 0
            || metadata.file_size > size_limit(&metadata.mime_type) as u64
            || metadata.sha256.len() != 64
            || !metadata
                .sha256
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ExpenseError::InvalidReceipt);
        }
        if let Some(upload) = &self.upload {
            upload_path(organization_id, &upload.object_key)?;
            if upload.receipt_id == Some(0) || (upload.receipt_id.is_some() && !upload.completed) {
                return Err(ExpenseError::ReceiptMismatch);
            }
        }
        Ok(())
    }

    fn verify_bytes(&self, bytes: &[u8]) -> Result<(), ExpenseError> {
        let actual = validate_expense_receipt(&self.metadata.file_name, bytes)
            .map_err(|_| ExpenseError::ReceiptFileMismatch)?;
        if actual != self.metadata {
            return Err(ExpenseError::ReceiptFileMismatch);
        }
        Ok(())
    }

    fn upload(&self) -> Result<&UploadCheckpoint, ExpenseError> {
        self.upload.as_ref().ok_or(ExpenseError::ReceiptMismatch)
    }

    fn validate_completion(
        &self,
        completion: &Completion,
        organization_id: u64,
        company_id: u64,
    ) -> Result<(), ExpenseError> {
        let upload = self.upload()?;
        let expected = &self.metadata;
        let inspection = &completion.inspection;
        let file_name = server_file_name(&expected.file_name);
        if completion.object_key != upload.object_key
            || completion.file_size != expected.file_size
            || completion.checksum != expected.sha256
            || completion.mimetype != expected.mime_type
            || completion.file_name != file_name
            || inspection.organization_id != organization_id
            || inspection.company_id != company_id
            || inspection.object_key != upload.object_key
            || inspection.source_sha256 != expected.sha256
            || inspection.source_size != expected.file_size
            || inspection.content_type != expected.mime_type
            || inspection.file_name != file_name
        {
            return Err(ExpenseError::ReceiptMismatch);
        }
        Ok(())
    }

    fn registration_body(
        &self,
        attempt: &ExpenseAttempt,
        request_id: &str,
    ) -> Result<Value, ExpenseError> {
        let upload = self.upload()?;
        if !upload.completed {
            return Err(ExpenseError::ReceiptMismatch);
        }
        Ok(json!({
            "params": {
                "company_id": {"some": attempt.checkpoint.company_id},
                "employee_id": attempt.checkpoint.input.employee_id,
                "file_name": {"some": server_file_name(&self.metadata.file_name)},
                "mime_type": {"some": self.metadata.mime_type},
                "storage_key": upload.object_key,
                "content_hash": {"some": self.metadata.sha256},
                "client_request_id": {"some": request_id}
            }
        }))
    }
}

impl ExpenseAttempt {
    pub fn attach_receipt(&mut self, metadata: ReceiptMetadata) -> Result<(), ExpenseError> {
        if self.dispatched || self.checkpoint.receipt.is_some() {
            return Err(ExpenseError::ReceiptMismatch);
        }
        let receipt = ReceiptCheckpoint {
            metadata,
            upload: None,
        };
        receipt.validate(self.checkpoint.organization_id)?;
        self.checkpoint.receipt = Some(receipt);
        Ok(())
    }

    fn receipt_request_id(&self) -> String {
        format!(
            "desktop-receipt-{:x}",
            Sha256::digest(self.request_id().as_bytes())
        )
    }

    fn persist_receipt(
        &mut self,
        receipt: &ReceiptCheckpoint,
        persist: &mut PersistReceipt<'_>,
    ) -> Result<(), ExpenseError> {
        let mut next = self.checkpoint();
        next.receipt = Some(receipt.clone());
        persist(&next).map_err(ExpenseError::ReceiptCheckpoint)?;
        self.checkpoint = next;
        Ok(())
    }
}

impl DesktopClient {
    pub async fn save_standard_expense_with_receipt(
        &self,
        attempt: &mut ExpenseAttempt,
        bytes: Option<&[u8]>,
        mut persist: impl FnMut(&ExpenseCheckpoint) -> Result<(), String> + Send,
    ) -> Result<Scoped<u64>, ExpenseError> {
        if attempt.checkpoint.receipt.is_none() {
            return Err(ExpenseError::ReceiptFileRequired);
        }
        self.save_expense(attempt, bytes, Some(&mut persist)).await
    }

    pub async fn retry_standard_expense_with_receipt(
        &self,
        checkpoint: ExpenseCheckpoint,
        bytes: Option<&[u8]>,
        persist: impl FnMut(&ExpenseCheckpoint) -> Result<(), String> + Send,
    ) -> Result<Scoped<u64>, ExpenseError> {
        let mut attempt = self.restore_standard_expense(checkpoint)?;
        attempt.dispatched = false;
        self.save_standard_expense_with_receipt(&mut attempt, bytes, persist)
            .await
    }

    pub(super) async fn ensure_expense_receipt(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        attempt: &mut ExpenseAttempt,
        bytes: Option<&[u8]>,
        persist: &mut PersistReceipt<'_>,
    ) -> Result<u64, ExpenseError> {
        let mut receipt = attempt
            .checkpoint
            .receipt
            .clone()
            .ok_or(ExpenseError::ReceiptMismatch)?;
        if let Some(bytes) = bytes {
            receipt.verify_bytes(bytes)?;
        }
        let mut receipt_id = self
            .read_receipt_effect(bearer, snapshot, attempt, &receipt)
            .await?;
        if receipt_id.is_none() {
            if receipt
                .upload
                .as_ref()
                .is_some_and(|upload| upload.receipt_id.is_some())
            {
                return Err(ExpenseError::ReceiptMismatch);
            }
            self.complete_receipt_blob(bearer, snapshot, attempt, &mut receipt, bytes, persist)
                .await?;
            let request_id = attempt.receipt_request_id();
            let body = receipt.registration_body(attempt, &request_id)?;
            self.require_receipt_scope(snapshot)?;
            let result = self.post_operation(bearer, CREATE_RECEIPT, &body).await;
            if matches!(result, Err(ClientError::Unauthenticated)) {
                self.finish_read(snapshot.scope, Err::<(), _>(ClientError::Unauthenticated))?;
            }
            receipt_id = self
                .read_receipt_effect(bearer, snapshot, attempt, &receipt)
                .await?;
            if receipt_id.is_none() {
                result.map_err(|error| match error {
                    ClientError::Transport | ClientError::Http(500..=599) => {
                        ExpenseError::ReceiptUnconfirmed
                    }
                    error => error.into(),
                })?;
                return Err(ExpenseError::ReceiptUnconfirmed);
            }
        }
        let id = receipt_id.ok_or(ExpenseError::ReceiptUnconfirmed)?;
        if receipt.upload()?.receipt_id != Some(id) {
            receipt
                .upload
                .as_mut()
                .ok_or(ExpenseError::ReceiptMismatch)?
                .receipt_id = Some(id);
            attempt.persist_receipt(&receipt, persist)?;
        }
        Ok(id)
    }

    async fn complete_receipt_blob(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        attempt: &mut ExpenseAttempt,
        receipt: &mut ReceiptCheckpoint,
        bytes: Option<&[u8]>,
        persist: &mut PersistReceipt<'_>,
    ) -> Result<(), ExpenseError> {
        let company_id = attempt.checkpoint.company_id;
        if receipt.upload.is_none() {
            if bytes.is_none() {
                return Err(ExpenseError::ReceiptFileRequired);
            }
            let metadata = &receipt.metadata;
            let response = self
                .blob_request(
                    bearer,
                    snapshot,
                    Method::POST,
                    PRESIGN,
                    "application/json",
                    json!({
                        "companyId": company_id,
                        "fileName": metadata.file_name,
                        "contentType": metadata.mime_type,
                        "contentLength": metadata.file_size,
                        "checksum": metadata.sha256,
                        "purpose": "expense_receipt",
                    })
                    .to_string()
                    .into_bytes(),
                )
                .await?;
            let reservation: Reservation = read_blob_reply(response).await?;
            self.require_receipt_scope(snapshot)?;
            if upload_path(snapshot.organization_id, &reservation.object_key)?
                != reservation.upload_url
            {
                return Err(ExpenseError::ReceiptMismatch);
            }
            receipt.upload = Some(UploadCheckpoint {
                object_key: reservation.object_key,
                // The completion response also proves actor, company, hash and file properties.
                completed: false,
                receipt_id: None,
            });
            attempt.persist_receipt(receipt, persist)?;
            if reservation.completed {
                return self
                    .finish_receipt_blob(bearer, snapshot, attempt, receipt, persist)
                    .await;
            }
        }
        let upload = receipt.upload()?;
        if upload.completed {
            return Ok(());
        }
        if let Some(data) = bytes {
            let path = upload_path(snapshot.organization_id, &upload.object_key)?;
            let result = self
                .blob_request(
                    bearer,
                    snapshot,
                    Method::PUT,
                    &path,
                    &receipt.metadata.mime_type,
                    data.to_vec(),
                )
                .await;
            // An earlier attempt may already have stored the exact bytes in this slot.
            // Verify through completion before reporting a conflicting or lost PUT response.
            match result {
                Ok(_) | Err(ClientError::Transport | ClientError::Http(409 | 422 | 500..=599)) => {}
                Err(error) => return Err(error.into()),
            }
        }
        match self
            .finish_receipt_blob(bearer, snapshot, attempt, receipt, persist)
            .await
        {
            Err(ExpenseError::Client(ClientError::Http(422))) if bytes.is_none() => {
                Err(ExpenseError::ReceiptFileRequired)
            }
            result => result,
        }
    }

    async fn finish_receipt_blob(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        attempt: &mut ExpenseAttempt,
        receipt: &mut ReceiptCheckpoint,
        persist: &mut PersistReceipt<'_>,
    ) -> Result<(), ExpenseError> {
        let upload = receipt.upload()?;
        let response = self
            .blob_request(
                bearer,
                snapshot,
                Method::POST,
                COMPLETE,
                "application/json",
                json!({"objectKey": upload.object_key, "checksum": receipt.metadata.sha256})
                    .to_string()
                    .into_bytes(),
            )
            .await?;
        let completion: Completion = read_blob_reply(response).await?;
        self.require_receipt_scope(snapshot)?;
        receipt.validate_completion(
            &completion,
            snapshot.organization_id,
            attempt.checkpoint.company_id,
        )?;
        receipt
            .upload
            .as_mut()
            .ok_or(ExpenseError::ReceiptMismatch)?
            .completed = true;
        attempt.persist_receipt(receipt, persist)
    }

    pub(super) async fn read_receipt_effect(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        attempt: &ExpenseAttempt,
        receipt: &ReceiptCheckpoint,
    ) -> Result<Option<u64>, ExpenseError> {
        let company_id = attempt.checkpoint.company_id;
        let rows = self
            .get::<Data<Vec<Value>>>(bearer, RECEIPTS, &scoped_parameters(snapshot, company_id))
            .await;
        let rows = self.finish_read(snapshot.scope, rows)?;
        let request_id = attempt.receipt_request_id();
        let Some(row) = find_request_record(
            &rows.data.data,
            snapshot.organization_id,
            company_id,
            &request_id,
        )?
        else {
            return Ok(None);
        };
        let upload = receipt.upload()?;
        let id = required_id(row, "id", "id")?;
        if !upload.completed
            || upload.receipt_id.is_some_and(|expected| id != expected)
            || required_id(row, "employeeId", "employee_id")?
                != attempt.checkpoint.input.employee_id
            || required_text(row, "storageKey", "storage_key")? != upload.object_key
            || required_text(row, "contentHash", "content_hash")? != receipt.metadata.sha256
            || required_text(row, "fileName", "file_name")?
                != server_file_name(&receipt.metadata.file_name)
            || required_text(row, "mimeType", "mime_type")? != receipt.metadata.mime_type
        {
            return Err(ExpenseError::ReceiptMismatch);
        }
        Ok(Some(id))
    }

    fn require_receipt_scope(&self, snapshot: &SessionSnapshot) -> Result<(), ClientError> {
        if self.is_current(snapshot.scope) {
            Ok(())
        } else {
            Err(ClientError::Stale)
        }
    }

    async fn blob_request(
        &self,
        bearer: &str,
        snapshot: &SessionSnapshot,
        method: Method,
        path: &str,
        content_type: &str,
        body: Vec<u8>,
    ) -> Result<Response, ClientError> {
        self.require_receipt_scope(snapshot)?;
        let mut url = self.origin.clone();
        url.set_path(path);
        let mut authorization = HeaderValue::from_maybe_shared(format!("Bearer {bearer}"))
            .map_err(|_| ClientError::InvalidCredential)?;
        authorization.set_sensitive(true);
        let result = self
            .http
            .request(method, url)
            .header(AUTHORIZATION, authorization)
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, content_type)
            .body(body)
            .send()
            .await
            .map_err(|_| ClientError::Transport)
            .and_then(|response| match response.status().as_u16() {
                200..=299 => Ok(response),
                401 => Err(ClientError::Unauthenticated),
                403 => Err(ClientError::Denied),
                code => Err(ClientError::Http(code)),
            });
        self.finish_read(snapshot.scope, result)
            .map(|scoped| scoped.data)
    }
}

fn upload_path(organization_id: u64, object_key: &str) -> Result<String, ExpenseError> {
    let mut parts = object_key.split('/');
    let org = parts.next().ok_or(ExpenseError::ReceiptMismatch)?;
    let region = parts.next().ok_or(ExpenseError::ReceiptMismatch)?;
    let id = parts.next().ok_or(ExpenseError::ReceiptMismatch)?;
    if org != format!("org-{organization_id}")
        || !(1..=32).contains(&region.len())
        || !region
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        || id.len() != 32
        || !id.bytes().all(|byte| byte.is_ascii_hexdigit())
        || parts.next().is_some()
    {
        return Err(ExpenseError::ReceiptMismatch);
    }
    Ok(format!(
        "/api/documents/blobs/upload/{organization_id}/{region}/{id}"
    ))
}

async fn read_blob_reply<T: DeserializeOwned>(mut response: Response) -> Result<T, ClientError> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ClientError::Transport)? {
        if chunk.len() > MAX_BLOB_REPLY_BYTES - body.len() {
            return Err(ClientError::InvalidResponse);
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| ClientError::InvalidResponse)
}
