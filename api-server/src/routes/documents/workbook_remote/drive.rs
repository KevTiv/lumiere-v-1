//! Google Drive v2 retains the File.etag needed for conditional media replacement.
use std::time::Duration;

use reqwest::{header::IF_MATCH, Client, Response, StatusCode};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::{error::ApiError, file_extraction::MAX_WORKBOOK_BYTES};

pub(super) const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DRIVE: &str = "https://www.googleapis.com/drive/v2/files";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v2/files";
const STOP_CHANNEL: &str = "https://www.googleapis.com/drive/v2/channels/stop";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Credentials {
    client_id: String,
    client_secret: String,
    refresh_token: String,
}

pub(super) struct Drive {
    client: Client,
    token: String,
    file_id: String,
    shared_drive: Option<String>,
    files: String,
    upload: String,
    limit: usize,
}

pub(super) trait WriteIntent {
    async fn pending(&self) -> Result<bool, ApiError>;
    async fn start(&self) -> Result<(), ApiError>;
    async fn reject(&self) -> Result<(), ApiError>;
}

pub(super) struct Snapshot {
    pub name: String,
    pub etag: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WatchChannel {
    pub id: String,
    pub resource_id: String,
    pub expiration: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    id: String,
    drive_id: Option<String>,
    etag: String,
    title: String,
    mime_type: String,
    file_size: String,
    labels: Labels,
    capabilities: Capabilities,
}
#[derive(Deserialize)]
struct Labels {
    trashed: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    can_edit: bool,
}

pub(super) fn valid_file_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn strong_tag(tag: &str) -> bool {
    let Some(inner) = tag.strip_prefix('"').and_then(|v| v.strip_suffix('"')) else {
        return false;
    };
    !inner.is_empty()
        && inner.len() <= 250
        && inner
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && b != b'"')
}
fn changed() -> ApiError {
    ApiError::Conflict("The Drive workbook changed. Pull the current file and review again.".into())
}
fn unavailable() -> ApiError {
    ApiError::Unavailable("Google Drive could not verify the workbook. Retry the request.".into())
}

async fn checked(response: Result<Response, reqwest::Error>) -> Result<Response, ApiError> {
    let response = response.map_err(|_| unavailable())?;
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::CONFLICT | StatusCode::PRECONDITION_FAILED => Err(changed()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ApiError::Forbidden(
            "Google Drive denied access to the linked file.".into(),
        )),
        StatusCode::NOT_FOUND | StatusCode::GONE => Err(ApiError::NotFound(
            "Linked Google Drive file unavailable.".into(),
        )),
        _ => Err(unavailable()),
    }
}

async fn bounded(mut response: Response, limit: usize) -> Result<Vec<u8>, ApiError> {
    let too_large =
        || ApiError::Unprocessable("Drive workbook exceeds the configured size limit.".into());
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if chunk.len() > limit - bytes.len() {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

impl Drive {
    pub(super) async fn watch(
        &self,
        channel_id: &str,
        channel_token: &str,
        address: &str,
        expires_millis: i64,
    ) -> Result<WatchChannel, ApiError> {
        self.metadata(false).await?;
        let response = self
            .client
            .post(format!("{}/{}/watch", self.files, self.file_id))
            .bearer_auth(&self.token)
            .query(&[("supportsAllDrives", "true")])
            .json(&serde_json::json!({
                "id": channel_id,
                "type": "web_hook",
                "address": address,
                "token": channel_token,
                "expiration": expires_millis.to_string(),
            }))
            .send()
            .await;
        serde_json::from_slice(&bounded(checked(response).await?, 16 * 1024).await?)
            .map_err(|_| unavailable())
    }

    pub(super) async fn stop_watch(&self, channel_id: &str, resource_id: &str) -> bool {
        self.client
            .post(STOP_CHANNEL)
            .bearer_auth(&self.token)
            .json(&serde_json::json!({"id":channel_id, "resourceId":resource_id}))
            .send()
            .await
            .is_ok_and(|response| {
                response.status().is_success() || response.status() == StatusCode::NOT_FOUND
            })
    }

    pub async fn connect(
        file_id: &str,
        creds: &Credentials,
        limit: usize,
        shared_drive: Option<&str>,
    ) -> Result<Self, ApiError> {
        if !valid_file_id(file_id) {
            return Err(unavailable());
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(ApiError::internal)?;
        let response = client
            .post("https://oauth2.googleapis.com/token")
            .form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", creds.refresh_token.as_str()),
                ("client_id", creds.client_id.as_str()),
                ("client_secret", creds.client_secret.as_str()),
            ])
            .send()
            .await;
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
            token_type: String,
        }
        let token: Token =
            serde_json::from_slice(&bounded(checked(response).await?, 16 * 1024).await?)
                .map_err(|_| unavailable())?;
        if token.access_token.is_empty() || !token.token_type.eq_ignore_ascii_case("bearer") {
            return Err(unavailable());
        }
        Ok(Self {
            client,
            token: token.access_token,
            file_id: file_id.to_owned(),
            shared_drive: shared_drive.map(str::to_owned),
            files: DRIVE.into(),
            upload: UPLOAD.into(),
            limit: limit.min(MAX_WORKBOOK_BYTES),
        })
    }

    async fn metadata(&self, writing: bool) -> Result<Metadata, ApiError> {
        let response = self
            .client
            .get(format!("{}/{}", self.files, self.file_id))
            .bearer_auth(&self.token)
            .query(&[
                ("supportsAllDrives", "true"),
                (
                    "fields",
                    "id,driveId,etag,title,mimeType,fileSize,labels(trashed),capabilities(canEdit)",
                ),
            ])
            .send()
            .await;
        let meta: Metadata =
            serde_json::from_slice(&bounded(checked(response).await?, 16 * 1024).await?)
                .map_err(|_| unavailable())?;
        if meta.id != self.file_id
            || !strong_tag(&meta.etag)
            || meta.labels.trashed
            || meta.mime_type != XLSX
            || !meta.title.to_ascii_lowercase().ends_with(".xlsx")
            || meta.title.len() > 255
            || meta
                .title
                .chars()
                .any(|c| c.is_control() || c == '/' || c == '\\')
        {
            return Err(ApiError::Conflict(
                "The linked file must be a versioned Excel workbook.".into(),
            ));
        }
        if self
            .shared_drive
            .as_deref()
            .is_some_and(|id| meta.drive_id.as_deref() != Some(id))
        {
            return Err(ApiError::Forbidden(
                "The Google Drive file is outside the configured shared drive.".into(),
            ));
        }
        if writing && !meta.capabilities.can_edit {
            return Err(ApiError::Forbidden(
                "The Google Drive connection has read-only access to this file.".into(),
            ));
        }
        if !meta
            .file_size
            .parse::<usize>()
            .is_ok_and(|s| s > 0 && s <= self.limit)
        {
            return Err(ApiError::Unprocessable(
                "Drive workbook exceeds the configured size limit.".into(),
            ));
        }
        Ok(meta)
    }

    pub async fn snapshot(&self, writing: bool) -> Result<Snapshot, ApiError> {
        let before = self.metadata(writing).await?;
        let response = self
            .client
            .get(format!("{}/{}", self.files, self.file_id))
            .bearer_auth(&self.token)
            .header(IF_MATCH, &before.etag)
            .query(&[("alt", "media"), ("supportsAllDrives", "true")])
            .send()
            .await;
        let bytes = bounded(checked(response).await?, self.limit).await?;
        if bytes.len().to_string() != before.file_size
            || self.metadata(writing).await?.etag != before.etag
        {
            return Err(changed());
        }
        Ok(Snapshot {
            name: before.title,
            etag: before.etag,
            sha256: hex::encode(Sha256::digest(&bytes)),
            bytes,
        })
    }

    /// The precondition on the *media PUT* protects overlapping editors. Re-read
    /// even after an uncertain transport result, since a committed upload can lose its response.
    pub async fn publish(
        &self,
        etag: &str,
        source: &str,
        output: &[u8],
        digest: &str,
        intent: &impl WriteIntent,
    ) -> Result<Snapshot, ApiError> {
        if !strong_tag(etag)
            || output.is_empty()
            || output.len() > self.limit
            || hex::encode(Sha256::digest(output)) != digest
        {
            return Err(changed());
        }
        let pending = intent.pending().await?;
        let current = self.snapshot(true).await?;
        if current.sha256 == digest && (pending || (source == digest && current.etag == etag)) {
            return Ok(current);
        }
        if current.etag != etag || current.sha256 != source {
            return Err(changed());
        }
        intent.start().await?;
        let response = self
            .client
            .put(format!("{}/{}", self.upload, self.file_id))
            .query(&[
                ("uploadType", "media"),
                ("supportsAllDrives", "true"),
                ("newRevision", "true"),
                ("fields", "id,etag"),
            ])
            .bearer_auth(&self.token)
            .header(IF_MATCH, etag)
            .header(reqwest::header::CONTENT_TYPE, XLSX)
            .body(output.to_vec())
            .send()
            .await;
        let failure = match checked(response).await {
            Ok(_) => None,
            Err(failure @ ApiError::Unavailable(_)) => Some(failure),
            Err(failure) => {
                intent.reject().await?;
                return Err(failure);
            }
        };
        let observed = self.snapshot(false).await?;
        if observed.sha256 == digest {
            return Ok(observed);
        }
        if observed.etag != etag {
            return Err(changed());
        }
        Err(failure.unwrap_or_else(unavailable))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Bytes,
        extract::{Query, State},
        http::HeaderMap,
        response::{IntoResponse, Response as AxumResponse},
        routing::{get, post, put},
        Json, Router,
    };
    use serde_json::json;
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    #[test]
    fn identity_and_version_cannot_change_target_or_disable_the_precondition() {
        for id in [
            "",
            "../id",
            "id?fields=token",
            "other/id",
            "https://elsewhere",
        ] {
            assert!(!valid_file_id(id));
        }
        for value in ["*", "", "W/\"a\"", "\"\"", "\"a\", \"b\"", "\"\r\n\""] {
            assert!(!strong_tag(value));
        }
        assert!(strong_tag("\"strong-version:123=\""));
    }

    #[derive(Default)]
    struct MemoryIntent(std::sync::atomic::AtomicU8);
    impl WriteIntent for MemoryIntent {
        async fn pending(&self) -> Result<bool, ApiError> {
            match self.0.load(std::sync::atomic::Ordering::SeqCst) {
                0 => Ok(false),
                1 => Ok(true),
                _ => Err(changed()),
            }
        }
        async fn start(&self) -> Result<(), ApiError> {
            self.0.store(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
        async fn reject(&self) -> Result<(), ApiError> {
            self.0.store(2, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
    }

    #[derive(PartialEq)]
    enum Scenario {
        Success,
        ConcurrentEdit,
        UncertainResponse,
        ReadOnly,
    }
    struct File {
        scenario: Scenario,
        version: usize,
        bytes: Vec<u8>,
        writes: usize,
    }
    type Fixture = Arc<Mutex<File>>;
    async fn read(
        State(file): State<Fixture>,
        Query(params): Query<HashMap<String, String>>,
        headers: HeaderMap,
    ) -> AxumResponse {
        assert_eq!(headers["authorization"], "Bearer offline-test");
        let file = file.lock().unwrap();
        let tag = format!("\"v{}\"", file.version);
        if params.contains_key("alt") {
            assert_eq!(headers["if-match"], tag);
            return file.bytes.clone().into_response();
        }
        Json(json!({"id":"the-file","etag":tag,"title":"Sales.xlsx","mimeType":XLSX,"fileSize":file.bytes.len().to_string(),"labels":{"trashed":false},"capabilities":{"canEdit":file.scenario!=Scenario::ReadOnly}})).into_response()
    }
    async fn replace(State(file): State<Fixture>, headers: HeaderMap, bytes: Bytes) -> StatusCode {
        let mut file = file.lock().unwrap();
        assert_eq!(headers["authorization"], "Bearer offline-test");
        if file.scenario == Scenario::ConcurrentEdit {
            file.version += 1;
            file.bytes = b"another editor".to_vec();
        }
        if headers["if-match"].to_str().unwrap() != format!("\"v{}\"", file.version) {
            return StatusCode::PRECONDITION_FAILED;
        }
        file.bytes = bytes.to_vec();
        file.version += 1;
        file.writes += 1;
        if file.scenario == Scenario::UncertainResponse {
            StatusCode::BAD_GATEWAY
        } else {
            StatusCode::OK
        }
    }

    async fn create_watch(
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Json<serde_json::Value> {
        assert_eq!(headers["authorization"], "Bearer offline-test");
        assert_eq!(body["id"], "test-channel");
        assert_eq!(body["token"], "test-token");
        assert_eq!(body["type"], "web_hook");
        assert_eq!(
            body["address"],
            "https://workbook.example.com/api/documents/workbook-remote/notifications"
        );
        assert_eq!(body["expiration"], "123000");
        Json(json!({"id":"test-channel","resourceId":"provider-resource","expiration":"123000"}))
    }

    async fn mock(scenario: Scenario) -> (Drive, Fixture, tokio::task::JoinHandle<()>) {
        let fixture = Arc::new(Mutex::new(File {
            scenario,
            version: 1,
            bytes: b"original".to_vec(),
            writes: 0,
        }));
        let router = Router::new()
            .route("/files/the-file", get(read))
            .route("/files/the-file/watch", post(create_watch))
            .route("/upload/the-file", put(replace))
            .with_state(fixture.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let drive = Drive {
            client: Client::new(),
            token: "offline-test".into(),
            file_id: "the-file".into(),
            shared_drive: None,
            files: format!("{base}/files"),
            upload: format!("{base}/upload"),
            limit: 1024,
        };
        (drive, fixture, server)
    }

    #[tokio::test]
    async fn watch_registers_the_exact_bound_file_with_a_channel_token() {
        let (drive, _, server) = mock(Scenario::ReadOnly).await;
        let channel = drive
            .watch(
                "test-channel",
                "test-token",
                "https://workbook.example.com/api/documents/workbook-remote/notifications",
                123_000,
            )
            .await
            .unwrap();
        assert_eq!(channel.id, "test-channel");
        assert_eq!(channel.resource_id, "provider-resource");
        assert_eq!(channel.expiration, "123000");
        server.abort();
    }
    fn hash(s: &[u8]) -> String {
        hex::encode(Sha256::digest(s))
    }
    #[tokio::test]
    async fn verifies_remote_bytes_and_reconciles_a_lost_success_without_replacing_twice() {
        for scenario in [Scenario::Success, Scenario::UncertainResponse] {
            let (drive, file, server) = mock(scenario).await;
            let intent = MemoryIntent::default();
            for _ in 0..2 {
                let saved = drive
                    .publish(
                        "\"v1\"",
                        &hash(b"original"),
                        b"reviewed",
                        &hash(b"reviewed"),
                        &intent,
                    )
                    .await
                    .unwrap();
                assert_eq!(saved.etag, "\"v2\"");
            }
            assert_eq!(file.lock().unwrap().writes, 1);
            server.abort();
        }
    }
    #[tokio::test]
    async fn another_edit_between_read_and_media_put_is_preserved() {
        let (drive, file, server) = mock(Scenario::ConcurrentEdit).await;
        let result = drive
            .publish(
                "\"v1\"",
                &hash(b"original"),
                b"reviewed",
                &hash(b"reviewed"),
                &MemoryIntent::default(),
            )
            .await;
        assert!(matches!(result, Err(ApiError::Conflict(_))));
        assert_eq!(file.lock().unwrap().bytes, b"another editor");
        assert_eq!(file.lock().unwrap().writes, 0);
        server.abort();
    }
    #[tokio::test]
    async fn permission_and_digest_checks_precede_the_write() {
        let (drive, file, server) = mock(Scenario::ReadOnly).await;
        assert!(drive.snapshot(false).await.is_ok());
        let denied = drive
            .publish(
                "\"v1\"",
                &hash(b"original"),
                b"reviewed",
                &hash(b"reviewed"),
                &MemoryIntent::default(),
            )
            .await;
        assert!(matches!(denied, Err(ApiError::Forbidden(_))));
        assert_eq!(file.lock().unwrap().writes, 0);
        server.abort();
        let (drive, file, server) = mock(Scenario::Success).await;
        for (etag, source, output) in [
            ("\"v0\"", hash(b"original"), hash(b"reviewed")),
            ("\"v1\"", hash(b"other"), hash(b"reviewed")),
            ("\"v1\"", hash(b"original"), hash(b"different")),
        ] {
            assert!(matches!(
                drive
                    .publish(
                        etag,
                        &source,
                        b"reviewed",
                        &output,
                        &MemoryIntent::default()
                    )
                    .await,
                Err(ApiError::Conflict(_))
            ));
        }
        assert_eq!(file.lock().unwrap().writes, 0);
        server.abort();
    }
    #[tokio::test]
    async fn a_connector_scoped_to_a_shared_drive_rejects_an_item_outside_it() {
        let (mut drive, file, server) = mock(Scenario::Success).await;
        drive.shared_drive = Some("allowed-library".into());
        assert!(matches!(
            drive.snapshot(false).await,
            Err(ApiError::Forbidden(_))
        ));
        assert_eq!(file.lock().unwrap().writes, 0);
        server.abort();
    }

    #[tokio::test]
    async fn fresh_review_cannot_claim_matching_bytes_written_by_another_editor() {
        let (drive, file, server) = mock(Scenario::Success).await;
        {
            let mut file = file.lock().unwrap();
            file.version = 2;
            file.bytes = b"reviewed".to_vec();
        }
        let intent = MemoryIntent::default();
        let result = drive
            .publish(
                "\"v1\"",
                &hash(b"original"),
                b"reviewed",
                &hash(b"reviewed"),
                &intent,
            )
            .await;
        assert!(matches!(result, Err(ApiError::Conflict(_))));
        assert!(!intent.pending().await.unwrap());
        assert_eq!(file.lock().unwrap().writes, 0);
        server.abort();
    }
}
