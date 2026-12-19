//! Persistence and lookup helpers for immutable owner-report artifacts.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use lumiere_policy_core::symbolic::RENDERER;
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::{
    config::{ReportArtifactS3Config, ReportArtifactStoreConfig},
    error::ApiError,
    reports::{
        common::{GeneratedOwnerReportArtifactRow, ReportKey},
        service::ReportPreview,
    },
    state::AppState,
};

#[derive(Debug, serde::Deserialize)]
pub(crate) struct RecordedOwnerReport {
    pub id: u64,
    #[serde(alias = "documentId")]
    pub document_id: u64,
    #[serde(alias = "outputHash")]
    pub output_hash: String,
}

const STANDARD_RENDERER: &str = "chromium-worker-v1";
const SYMBOLIC_OBJECT_PREFIX: &str = "expense-review-";
const SYMBOLIC_SIDECAR_SUFFIX: &str = ".private.json";

mod symbolic;
#[allow(unused_imports)]
pub(crate) use symbolic::{
    is_symbolic_report, program_layout, read_work_program, record_work_program,
    symbolic_rerun_request, verify_symbolic_artifact_pair, VerifiedSymbolicPair,
};
use symbolic::{symbolic_scope, SymbolicSave};

pub(crate) async fn record_generated_report(
    state: &AppState,
    client: &stdb_client::StdbClient,
    organization_id: u64,
    preview: &ReportPreview,
    pdf: &[u8],
    correlation_suffix: Option<&str>,
) -> Result<RecordedOwnerReport, ApiError> {
    record_report(
        state,
        client,
        organization_id,
        preview,
        pdf,
        correlation_suffix,
        None,
    )
    .await
}

pub(crate) async fn record_symbolic_report(
    state: &AppState,
    client: &stdb_client::StdbClient,
    organization_id: u64,
    preview: &ReportPreview,
    pdf: &[u8],
    correlation_suffix: &str,
    parent_report_id: Option<u64>,
) -> Result<RecordedOwnerReport, ApiError> {
    record_report(
        state,
        client,
        organization_id,
        preview,
        pdf,
        Some(correlation_suffix),
        Some(SymbolicSave::prepare(
            preview,
            organization_id,
            parent_report_id,
        )?),
    )
    .await
}

async fn record_report(
    state: &AppState,
    client: &stdb_client::StdbClient,
    organization_id: u64,
    preview: &ReportPreview,
    pdf: &[u8],
    correlation_suffix: Option<&str>,
    layout: Option<SymbolicSave>,
) -> Result<RecordedOwnerReport, ApiError> {
    let value = serde_json::to_value(preview)
        .map_err(|error| ApiError::Internal(format!("serialize generated report: {error}")))?;
    let report_key = value["reportKey"]
        .as_str()
        .ok_or_else(|| ApiError::Internal("typed report did not include reportKey".into()))?;
    let company_id = value["scope"]["companyId"]
        .as_u64()
        .ok_or_else(|| ApiError::Internal("typed report did not include scope.companyId".into()))?;
    let output_hash = hex::encode(Sha256::digest(pdf));
    let protected = report_key == ReportKey::ExpensePostingReviewV1.as_str();
    let protected_scope = if protected {
        let actor = value["generatedBy"].as_str().ok_or_else(|| {
            ApiError::Internal("Protected report did not include its initiating actor".into())
        })?;
        Some(protected_artifact_scope(
            organization_id,
            company_id,
            actor,
        )?)
    } else {
        None
    };
    let mut report_parameters = json!({ "scope": value["scope"] });
    if let Some(scenario) = value["report"].get("scenario") {
        report_parameters["scenario"] = scenario.clone();
    }
    let renderer = if let Some(layout) = &layout {
        report_parameters = layout.parameters.clone();
        RENDERER
    } else {
        STANDARD_RENDERER
    };
    let parameters = report_parameters.to_string();
    let protected_scope = protected_scope.map(|scope| {
        if renderer == RENDERER {
            symbolic_scope(&scope, &parameters)
        } else {
            scope
        }
    });
    let artifact_key = artifact_object_key(protected_scope.as_deref(), &output_hash);
    let store = &state.config.report_artifact_store;
    if let Some(layout) = &layout {
        let key = format!("{artifact_key}.private.json");
        put_artifact(store, &key, &layout.bytes).await?;
        // Never register an unrecoverable input or accept an unrelated existing object.
        if read_artifact(store, &key).await?.as_deref() != Some(layout.bytes.as_slice()) {
            return Err(artifact_integrity_error());
        }
    }
    let put = put_artifact(store, &artifact_key, pdf).await?;
    if layout.is_some()
        && put == ArtifactPut::Existing
        && read_artifact(store, &artifact_key).await?.as_deref() != Some(pdf)
    {
        return Err(artifact_integrity_error());
    }
    let suffix = correlation_suffix.unwrap_or(&output_hash[..16]);
    let correlation_id = match &protected_scope {
        Some(scope) => format!("owner-report:{report_key}:{scope}:{suffix}"),
        None => format!("owner-report:{report_key}:{suffix}"),
    };
    let mut watermark = value["sourceWatermark"].clone();
    if layout.is_some() {
        watermark = json!({"sourceRows":[]});
    } else if protected {
        watermark["sourceRows"] = json!([]);
    }
    // Options nested inside a reducer argument use the native SATS wire
    // representation. Symbolic reports keep their context in private storage.
    let metadata = if layout.is_some() {
        json!({"none": []})
    } else {
        json!({"some": json!({"watermark": value["watermark"]}).to_string()})
    };
    let params = json!({
        "report_key": report_key,
        "schema_version": value["schemaVersion"].as_u64().unwrap_or(1),
        "parameters_json": parameters,
        "source_watermark_json": watermark.to_string(),
        "output_hash": format!("sha256:{output_hash}"),
        "renderer_version": renderer,
        "artifact_key": artifact_key,
        "artifact_size": pdf.len(),
        "correlation_id": correlation_id,
        "metadata": metadata,
    });
    client
        .call_reducer(stdb_client::reducer_call!(
            "record_generated_owner_report",
            json!([organization_id, company_id, params]),
        ))
        .await
        .map_err(|error| ApiError::Internal(format!("record generated owner report: {error}")))?;
    let correlation_sql = correlation_id.replace('\'', "''");
    let rows = client
        .query_sql(&format!(
            "SELECT id, document_id, output_hash FROM generated_owner_report WHERE organization_id = {organization_id} AND correlation_id = '{correlation_sql}' LIMIT 1"
        ))
        .await
        .map_err(|error| ApiError::Internal(format!("read generated owner report: {error}")))?;
    let row = rows
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::Internal("generated owner report was not persisted".into()))?;
    let recorded: RecordedOwnerReport = serde_json::from_value(row).map_err(|error| {
        ApiError::Internal(format!("invalid generated owner report row: {error}"))
    })?;
    let expected_output_hash = format!("sha256:{output_hash}");
    if correlation_hash_decision(&recorded.output_hash, &expected_output_hash)
        == CorrelationHashDecision::Conflict
    {
        return Err(ApiError::Conflict(
            "owner-report correlation already points to a different output".into(),
        ));
    }
    Ok(recorded)
}

fn protected_artifact_scope(
    organization: u64,
    company: u64,
    actor: &str,
) -> Result<String, ApiError> {
    let actor = stdb_auth::identity_sql_literal(actor).map_err(ApiError::Internal)?;
    Ok(hex::encode(Sha256::digest(format!(
        "expense_posting_review_v1:{organization}:{company}:{actor}"
    ))))
}

fn artifact_object_key(scope: Option<&str>, output_hash: &str) -> String {
    match scope {
        Some(scope) => format!("expense-review-{scope}-{output_hash}.pdf"),
        None => format!("{output_hash}.pdf"),
    }
}

pub(crate) fn verify_artifact_key(
    artifact: &GeneratedOwnerReportArtifactRow,
    organization: u64,
    actor: &str,
) -> Result<(), ApiError> {
    let hash = artifact
        .output_hash
        .strip_prefix("sha256:")
        .filter(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
        .ok_or_else(artifact_integrity_error)?;
    let scope = (artifact.report_key == ReportKey::ExpensePostingReviewV1.as_str())
        .then(|| protected_artifact_scope(organization, artifact.company_id, actor))
        .transpose()?;
    let scope = if is_symbolic_report(artifact)? {
        scope.map(|actor_scope| symbolic_scope(&actor_scope, &artifact.parameters_json))
    } else {
        scope
    };
    if artifact.artifact_key != artifact_object_key(scope.as_deref(), hash) {
        return Err(artifact_integrity_error());
    }
    Ok(())
}

pub(crate) fn verify_artifact_bytes(
    artifact: &GeneratedOwnerReportArtifactRow,
    bytes: &[u8],
) -> Result<(), ApiError> {
    let actual = format!("sha256:{}", hex::encode(Sha256::digest(bytes)));
    if actual != artifact.output_hash {
        return Err(artifact_integrity_error());
    }
    Ok(())
}

fn artifact_integrity_error() -> ApiError {
    ApiError::Unavailable("The integrity of this report artifact could not be verified".into())
}

#[cfg(test)]
#[test]
fn protected_expense_artifact_binds_bytes_company_tenant_and_initiating_actor() {
    let owner = "ab".repeat(32);
    let bytes = b"%PDF-1.7 reviewed fixture";
    let output_hash = hex::encode(Sha256::digest(bytes));
    let mut artifact = GeneratedOwnerReportArtifactRow {
        company_id: 2,
        report_key: ReportKey::ExpensePostingReviewV1.to_string(),
        schema_version: 1,
        renderer_version: STANDARD_RENDERER.into(),
        artifact_key: artifact_object_key(
            Some(&protected_artifact_scope(1, 2, &owner).unwrap()),
            &output_hash,
        ),
        output_hash: format!("sha256:{output_hash}"),
        parameters_json: "{}".into(),
    };
    assert!(verify_artifact_key(&artifact, 1, &owner).is_ok());
    assert!(verify_artifact_bytes(&artifact, bytes).is_ok());
    assert!(verify_artifact_bytes(&artifact, b"tampered").is_err());
    assert!(verify_artifact_key(&artifact, 3, &owner).is_err());
    assert!(verify_artifact_key(&artifact, 1, &"cd".repeat(32)).is_err());
    artifact.company_id = 3;
    assert!(verify_artifact_key(&artifact, 1, &owner).is_err());
    artifact.company_id = 2;
    artifact.report_key = ReportKey::DailyBusinessSummaryV1.to_string();
    assert!(verify_artifact_key(&artifact, 1, &owner).is_err());
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CorrelationHashDecision {
    Same,
    Conflict,
}

fn correlation_hash_decision(stored: &str, expected: &str) -> CorrelationHashDecision {
    if stored == expected {
        CorrelationHashDecision::Same
    } else {
        CorrelationHashDecision::Conflict
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArtifactPut {
    Created,
    Existing,
}

fn is_hex_64(part: &str) -> bool {
    part.len() == 64
        && part
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn is_symbolic_pdf_key(artifact_key: &str) -> bool {
    artifact_key
        .strip_prefix(SYMBOLIC_OBJECT_PREFIX)
        .and_then(|key| key.strip_suffix(".pdf"))
        .and_then(|pair| pair.split_once('-'))
        .is_some_and(|(scope, hash)| is_hex_64(scope) && is_hex_64(hash))
}

pub(crate) fn is_symbolic_sidecar_key(artifact_key: &str) -> bool {
    artifact_key
        .strip_suffix(SYMBOLIC_SIDECAR_SUFFIX)
        .is_some_and(is_symbolic_pdf_key)
}

pub(crate) fn artifact_path(root: &Path, artifact_key: &str) -> Result<PathBuf, ApiError> {
    if (!artifact_key.ends_with(".pdf") && !is_symbolic_sidecar_key(artifact_key))
        || artifact_key.contains('/')
        || artifact_key.contains('\\')
    {
        return Err(ApiError::Internal("invalid report artifact key".into()));
    }
    Ok(root.join(artifact_key))
}

async fn put_artifact(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
    bytes: &[u8],
) -> Result<ArtifactPut, ApiError> {
    match store {
        ReportArtifactStoreConfig::Disabled => Err(disabled_store_error()),
        ReportArtifactStoreConfig::Local { root } => {
            let path = artifact_path(root, artifact_key)?;
            let directory = path
                .parent()
                .ok_or_else(|| ApiError::Internal("report artifact path has no parent".into()))?;
            tokio::fs::create_dir_all(directory)
                .await
                .map_err(|error| {
                    ApiError::Internal(format!("create report artifact directory: {error}"))
                })?;
            let mut file = match tokio::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .await
            {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    return Ok(ArtifactPut::Existing)
                }
                Err(error) => {
                    return Err(ApiError::Internal(format!(
                        "create report artifact: {error}"
                    )))
                }
            };
            if let Err(error) = file.write_all(bytes).await {
                drop(file);
                let _ = tokio::fs::remove_file(&path).await;
                return Err(ApiError::Internal(format!(
                    "write report artifact: {error}"
                )));
            }
            if let Err(error) = file.flush().await {
                drop(file);
                let _ = tokio::fs::remove_file(&path).await;
                return Err(ApiError::Internal(format!(
                    "flush report artifact: {error}"
                )));
            }
            Ok(ArtifactPut::Created)
        }
        ReportArtifactStoreConfig::S3(config) => {
            if artifact_exists(store, artifact_key).await? {
                return Ok(ArtifactPut::Existing);
            }
            let object_key = s3_object_key(config, artifact_key)?;
            let bucket = s3_bucket(config)?;
            let response = bucket
                .put_object_with_content_type(
                    &object_key,
                    bytes,
                    if artifact_key.ends_with(".pdf") {
                        "application/pdf"
                    } else {
                        "application/json"
                    },
                )
                .await
                .map_err(|error| ApiError::Internal(format!("upload report artifact: {error}")))?;
            ensure_s3_success("upload report artifact", response.status_code())?;
            Ok(ArtifactPut::Created)
        }
    }
}

pub(crate) async fn read_artifact(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<Option<Vec<u8>>, ApiError> {
    match store {
        ReportArtifactStoreConfig::Disabled => Err(disabled_store_error()),
        ReportArtifactStoreConfig::Local { root } => {
            let path = artifact_path(root, artifact_key)?;
            match tokio::fs::read(path).await {
                Ok(bytes) => Ok(Some(bytes)),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(ApiError::Internal(format!("read report artifact: {error}"))),
            }
        }
        ReportArtifactStoreConfig::S3(config) => {
            let object_key = s3_object_key(config, artifact_key)?;
            let response = s3_bucket(config)?
                .get_object(&object_key)
                .await
                .map_err(|error| {
                    ApiError::Internal(format!("download report artifact: {error}"))
                })?;
            match response.status_code() {
                200 => Ok(Some(response.to_vec())),
                404 => Ok(None),
                status => Err(s3_status_error("download report artifact", status)),
            }
        }
    }
}

pub(crate) async fn artifact_exists(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<bool, ApiError> {
    match store {
        ReportArtifactStoreConfig::Disabled => Err(disabled_store_error()),
        ReportArtifactStoreConfig::Local { root } => {
            let path = artifact_path(root, artifact_key)?;
            match tokio::fs::metadata(path).await {
                Ok(metadata) => Ok(metadata.is_file()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(ApiError::Internal(format!(
                    "inspect report artifact: {error}"
                ))),
            }
        }
        ReportArtifactStoreConfig::S3(config) => {
            let object_key = s3_object_key(config, artifact_key)?;
            let (_, status) = s3_bucket(config)?
                .head_object(&object_key)
                .await
                .map_err(|error| ApiError::Internal(format!("inspect report artifact: {error}")))?;
            match status {
                200 => Ok(true),
                404 => Ok(false),
                status => Err(s3_status_error("inspect report artifact", status)),
            }
        }
    }
}

/// Delete an artifact only from an explicit retention/repair workflow.
///
/// Generation failures intentionally do not call this function: hash-named
/// objects can already be referenced by another report or process.
#[allow(dead_code)]
pub(crate) async fn cleanup_artifact(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<(), ApiError> {
    if is_symbolic_pdf_key(artifact_key) {
        delete_symbolic_artifact_pair(store, artifact_key)
            .await
            .map(|_| ())
    } else {
        remove_object(store, artifact_key).await
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PairedDeletionOutcome {
    pub pdf_deleted: bool,
    pub sidecar_deleted: bool,
}

/// Explicitly delete both `{artifact_key}` (PDF) and `{artifact_key}.private.json`
/// for retention or orphan cleanup.
///
/// Idempotent across partial interruptions in either order: if either sibling
/// was already removed before a crash or transient object-store error, retrying
/// removes the remaining sibling and succeeds. Rejects non-symbolic keys before
/// issuing any delete.
#[allow(dead_code)]
pub(crate) async fn delete_symbolic_artifact_pair(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<PairedDeletionOutcome, ApiError> {
    if !is_symbolic_pdf_key(artifact_key) {
        return Err(ApiError::Internal(
            "invalid symbolic report artifact key".into(),
        ));
    }
    let sidecar = format!("{artifact_key}{SYMBOLIC_SIDECAR_SUFFIX}");
    let sidecar_deleted = remove_object_if_present(store, &sidecar).await?;
    let pdf_deleted = remove_object_if_present(store, artifact_key).await?;
    Ok(PairedDeletionOutcome {
        pdf_deleted,
        sidecar_deleted,
    })
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SymbolicObjectEntry {
    pub key: String,
    pub modified_at_unix: Option<i64>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OrphanReconciliationMode {
    DryRun,
    Delete,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct SymbolicReconciliationPlan {
    /// Complete unreferenced pairs older than the grace cutoff (base PDF keys).
    pub unreferenced_pairs: Vec<String>,
    /// Unreferenced half-orphans older than the grace cutoff (exact object keys).
    pub unreferenced_half_orphans: Vec<String>,
    /// Persisted referenced symbolic keys whose PDF or `.private.json` sibling is
    /// missing. Never deleted automatically; surfaced for operator review.
    pub corrupted_referenced_pairs: Vec<String>,
    /// Unreferenced symbolic keys skipped because at least one sibling is within
    /// the in-flight grace window (or has an unknown modification time).
    pub skipped_within_grace: Vec<String>,
    /// Object keys actually deleted when executed in `Delete` mode.
    pub deleted_objects: Vec<String>,
}

#[derive(Default)]
struct PairPresence {
    has_pdf: bool,
    has_sidecar: bool,
    newest_modified_unix: Option<i64>,
    any_unknown_mtime: bool,
}

impl PairPresence {
    fn observe(&mut self, modified_at_unix: Option<i64>) {
        match modified_at_unix {
            Some(ts) => {
                self.newest_modified_unix = Some(
                    self.newest_modified_unix
                        .map_or(ts, |current| current.max(ts)),
                );
            }
            None => {
                self.any_unknown_mtime = true;
            }
        }
    }
}

/// List protected symbolic report objects under the `expense-review-` prefix
/// from local filesystem storage or SigV4-signed S3 `ListObjectsV2`.
#[allow(dead_code)]
pub(crate) async fn list_symbolic_objects(
    store: &ReportArtifactStoreConfig,
) -> Result<Vec<SymbolicObjectEntry>, ApiError> {
    match store {
        ReportArtifactStoreConfig::Disabled => Err(disabled_store_error()),
        ReportArtifactStoreConfig::Local { root } => {
            let mut entries = match tokio::fs::read_dir(root).await {
                Ok(dir) => dir,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(Vec::new());
                }
                Err(error) => {
                    return Err(ApiError::Internal(format!(
                        "list report artifacts: {error}"
                    )));
                }
            };
            let mut objects = Vec::new();
            while let Some(entry) = entries.next_entry().await.map_err(|error| {
                ApiError::Internal(format!("read report artifact directory entry: {error}"))
            })? {
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if !is_symbolic_pdf_key(&name) && !is_symbolic_sidecar_key(&name) {
                    continue;
                }
                let metadata = entry.metadata().await.map_err(|error| {
                    ApiError::Internal(format!("inspect report artifact metadata: {error}"))
                })?;
                if !metadata.is_file() {
                    continue;
                }
                let modified_at_unix = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .and_then(|duration| i64::try_from(duration.as_secs()).ok());
                objects.push(SymbolicObjectEntry {
                    key: name,
                    modified_at_unix,
                });
            }
            objects.sort_by(|left, right| left.key.cmp(&right.key));
            Ok(objects)
        }
        ReportArtifactStoreConfig::S3(config) => {
            let bucket = s3_bucket(config)?;
            let key_prefix = format!("{}/", config.prefix);
            let list_prefix = format!("{key_prefix}{SYMBOLIC_OBJECT_PREFIX}");
            let mut objects = Vec::new();
            let mut continuation_token: Option<String> = None;
            for _ in 0..10_000 {
                let (page, status) = bucket
                    .list_page(
                        list_prefix.clone(),
                        None,
                        continuation_token.clone(),
                        None,
                        Some(1000),
                    )
                    .await
                    .map_err(|error| {
                        ApiError::Internal(format!("list report artifacts: {error}"))
                    })?;
                ensure_s3_success("list report artifacts", status)?;
                for object in page.contents {
                    let Some(artifact_key) = object.key.strip_prefix(&key_prefix) else {
                        continue;
                    };
                    if !is_symbolic_pdf_key(artifact_key) && !is_symbolic_sidecar_key(artifact_key)
                    {
                        continue;
                    }
                    let modified_at_unix =
                        chrono::DateTime::parse_from_rfc3339(&object.last_modified)
                            .ok()
                            .map(|timestamp| timestamp.timestamp());
                    objects.push(SymbolicObjectEntry {
                        key: artifact_key.to_owned(),
                        modified_at_unix,
                    });
                }
                match page.next_continuation_token {
                    Some(next) if page.is_truncated => {
                        if continuation_token.as_deref() == Some(next.as_str()) {
                            return Err(ApiError::Internal(
                                "list report artifacts: object store repeated continuation token"
                                    .into(),
                            ));
                        }
                        continuation_token = Some(next);
                    }
                    _ => break,
                }
            }
            objects.sort_by(|left, right| left.key.cmp(&right.key));
            Ok(objects)
        }
    }
}

/// Reconcile protected symbolic artifacts against persisted referenced
/// `artifact_key`s.
///
/// - Referenced pairs are always preserved. Referenced keys missing either PDF
///   or `.private.json` are flagged in `corrupted_referenced_pairs` without
///   deletion.
/// - Unreferenced artifacts whose newest sibling is newer than `now_unix - grace_seconds`
///   (or has an unknown timestamp when `grace_seconds > 0`) are skipped so active
///   staged writes are never deleted prematurely.
/// - Stale unreferenced complete pairs and half-orphans are reported and, in
///   `OrphanReconciliationMode::Delete`, removed idempotently.
#[allow(dead_code)]
pub(crate) async fn reconcile_symbolic_orphans(
    store: &ReportArtifactStoreConfig,
    referenced_artifact_keys: &BTreeSet<String>,
    now_unix: i64,
    grace_seconds: u64,
    mode: OrphanReconciliationMode,
) -> Result<SymbolicReconciliationPlan, ApiError> {
    let entries = list_symbolic_objects(store).await?;
    let mut pairs: BTreeMap<String, PairPresence> = BTreeMap::new();
    for entry in entries {
        if let Some(base) = entry.key.strip_suffix(SYMBOLIC_SIDECAR_SUFFIX) {
            let presence = pairs.entry(base.to_owned()).or_default();
            presence.has_sidecar = true;
            presence.observe(entry.modified_at_unix);
        } else {
            let presence = pairs.entry(entry.key).or_default();
            presence.has_pdf = true;
            presence.observe(entry.modified_at_unix);
        }
    }

    let cutoff = now_unix.saturating_sub(i64::try_from(grace_seconds).unwrap_or(i64::MAX));
    let mut plan = SymbolicReconciliationPlan::default();

    for (base_key, presence) in &pairs {
        if referenced_artifact_keys.contains(base_key) {
            if !(presence.has_pdf && presence.has_sidecar) {
                plan.corrupted_referenced_pairs.push(base_key.clone());
            }
            continue;
        }
        let within_grace = grace_seconds > 0
            && (presence.any_unknown_mtime
                || presence
                    .newest_modified_unix
                    .is_none_or(|modified| modified > cutoff));
        if within_grace {
            plan.skipped_within_grace.push(base_key.clone());
            continue;
        }
        if presence.has_pdf && presence.has_sidecar {
            plan.unreferenced_pairs.push(base_key.clone());
            if mode == OrphanReconciliationMode::Delete {
                let outcome = delete_symbolic_artifact_pair(store, base_key).await?;
                if outcome.sidecar_deleted {
                    plan.deleted_objects
                        .push(format!("{base_key}{SYMBOLIC_SIDECAR_SUFFIX}"));
                }
                if outcome.pdf_deleted {
                    plan.deleted_objects.push(base_key.clone());
                }
            }
        } else {
            let orphan_key = if presence.has_pdf {
                base_key.clone()
            } else {
                format!("{base_key}{SYMBOLIC_SIDECAR_SUFFIX}")
            };
            plan.unreferenced_half_orphans.push(orphan_key.clone());
            if mode == OrphanReconciliationMode::Delete
                && remove_object_if_present(store, &orphan_key).await?
            {
                plan.deleted_objects.push(orphan_key);
            }
        }
    }

    for referenced in referenced_artifact_keys {
        if is_symbolic_pdf_key(referenced) && !pairs.contains_key(referenced) {
            plan.corrupted_referenced_pairs.push(referenced.clone());
        }
    }
    plan.corrupted_referenced_pairs.sort();
    plan.corrupted_referenced_pairs.dedup();
    Ok(plan)
}

async fn remove_object(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<(), ApiError> {
    remove_object_if_present(store, artifact_key)
        .await
        .map(|_| ())
}

async fn remove_object_if_present(
    store: &ReportArtifactStoreConfig,
    artifact_key: &str,
) -> Result<bool, ApiError> {
    match store {
        ReportArtifactStoreConfig::Disabled => Err(disabled_store_error()),
        ReportArtifactStoreConfig::Local { root } => {
            let path = artifact_path(root, artifact_key)?;
            match tokio::fs::remove_file(path).await {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(ApiError::Internal(format!(
                    "delete report artifact: {error}"
                ))),
            }
        }
        ReportArtifactStoreConfig::S3(config) => {
            let object_key = s3_object_key(config, artifact_key)?;
            let response = s3_bucket(config)?
                .delete_object(&object_key)
                .await
                .map_err(|error| ApiError::Internal(format!("delete report artifact: {error}")))?;
            match response.status_code() {
                200 | 204 => Ok(true),
                404 => Ok(false),
                status => Err(s3_status_error("delete report artifact", status)),
            }
        }
    }
}

fn s3_bucket(config: &ReportArtifactS3Config) -> Result<Box<s3::Bucket>, ApiError> {
    let credentials = s3::creds::Credentials::new(
        Some(&config.access_key_id),
        Some(&config.secret_access_key),
        None,
        None,
        None,
    )
    .map_err(|error| {
        ApiError::Internal(format!("configure report artifact credentials: {error}"))
    })?;
    let region = s3::Region::Custom {
        region: config.region.clone(),
        endpoint: config.endpoint.clone(),
    };
    s3::Bucket::new(&config.bucket, region, credentials)
        .map_err(|error| ApiError::Internal(format!("configure report artifact bucket: {error}")))
}

fn s3_object_key(config: &ReportArtifactS3Config, artifact_key: &str) -> Result<String, ApiError> {
    artifact_path(Path::new(""), artifact_key)?;
    Ok(format!("{}/{}", config.prefix, artifact_key))
}

fn ensure_s3_success(operation: &str, status: u16) -> Result<(), ApiError> {
    if (200..300).contains(&status) {
        Ok(())
    } else {
        Err(s3_status_error(operation, status))
    }
}

fn s3_status_error(operation: &str, status: u16) -> ApiError {
    ApiError::Internal(format!("{operation}: object store returned HTTP {status}"))
}

fn disabled_store_error() -> ApiError {
    ApiError::Internal("report artifact storage is disabled for this process role".into())
}

#[cfg(test)]
mod symbolic_s3_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ReportArtifactStoreConfig;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempArtifactDir {
        path: PathBuf,
    }

    impl TempArtifactDir {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock should be after unix epoch")
                .as_nanos();
            Self {
                path: std::env::temp_dir().join(format!(
                    "lumiere-owner-report-artifacts-{}-{nonce}",
                    std::process::id()
                )),
            }
        }
    }

    impl Drop for TempArtifactDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn artifact_key_rejects_invalid_paths() {
        let root = Path::new("/tmp/reports");
        for key in [
            "report",
            "report.txt",
            "report.pdf.private.json",
            "expense-review-foo-bar.pdf.private.json",
            "reports/report.pdf",
            "reports\\report.pdf",
        ] {
            assert!(
                artifact_path(root, key).is_err(),
                "key should be rejected: {key}"
            );
        }
    }

    #[test]
    fn artifact_path_accepts_pdf_key_without_rewriting_it() {
        let root = Path::new("/tmp/reports");
        assert_eq!(
            artifact_path(root, "0123456789abcdef.pdf").expect("valid artifact key"),
            root.join("0123456789abcdef.pdf")
        );
    }

    #[tokio::test]
    async fn symbolic_context_is_private_salted_scoped_and_removed_with_the_pdf() {
        let temp = TempArtifactDir::new();
        let store = ReportArtifactStoreConfig::Local {
            root: temp.path.clone(),
        };
        let preview =
            ReportPreview::ExpensePostingReviewV1(crate::reports::symbolic::fixtures::missing());
        let save = || SymbolicSave::prepare(&preview, 7, Some(u64::MAX)).unwrap();
        let context = save();
        assert_ne!(context.parameters, save().parameters);
        let private: serde_json::Value = serde_json::from_slice(&context.bytes).unwrap();
        assert_eq!(private["parentReportId"], u64::MAX.to_string());
        assert_eq!(private["scope"]["timezone"], "Europe/Paris");
        let params = context.parameters.to_string();
        for secret in [
            u64::MAX.to_string().as_str(),
            "Europe/Paris",
            "2026-03",
            "generatedBy",
            "nonce",
            "sourceRows",
            "missingPostingCount",
        ] {
            assert!(!params.contains(secret));
        }
        let owner = "a".repeat(64);
        let scope = symbolic_scope(&protected_artifact_scope(7, 42, &owner).unwrap(), &params);
        let hash = hex::encode(Sha256::digest(b"pdf"));
        let mut row = GeneratedOwnerReportArtifactRow {
            company_id: 42,
            report_key: ReportKey::ExpensePostingReviewV1.to_string(),
            schema_version: 1,
            renderer_version: RENDERER.into(),
            artifact_key: artifact_object_key(Some(&scope), &hash),
            output_hash: format!("sha256:{hash}"),
            parameters_json: params,
        };
        let sidecar = format!("{}.private.json", row.artifact_key);
        put_artifact(&store, &row.artifact_key, b"pdf")
            .await
            .unwrap();
        assert!(symbolic_rerun_request(&store, &row, 7, &owner)
            .await
            .is_err());
        put_artifact(&store, &sidecar, &context.bytes)
            .await
            .unwrap();
        let request = symbolic_rerun_request(&store, &row, 7, &owner)
            .await
            .unwrap();
        assert_eq!(request.timezone, "Europe/Paris");
        assert_eq!(request.date, "2026-03-01");
        assert!(symbolic_rerun_request(&store, &row, 7, &"b".repeat(64))
            .await
            .is_err());
        row.renderer_version = STANDARD_RENDERER.into();
        assert!(verify_artifact_key(&row, 7, &owner).is_err());
        row.renderer_version = RENDERER.into();
        fs::write(temp.path.join(&sidecar), save().bytes).unwrap();
        assert!(symbolic_rerun_request(&store, &row, 7, &owner)
            .await
            .is_err());
        cleanup_artifact(&store, &row.artifact_key).await.unwrap();
        assert!(!artifact_exists(&store, &sidecar).await.unwrap());
        assert!(!artifact_exists(&store, &row.artifact_key).await.unwrap());
    }

    #[tokio::test]
    async fn local_store_persists_and_reads_report_across_store_instances() {
        let temp = TempArtifactDir::new();
        let first_store = ReportArtifactStoreConfig::Local {
            root: temp.path.clone(),
        };
        assert_eq!(
            put_artifact(&first_store, "report.pdf", b"first PDF")
                .await
                .expect("initial artifact write"),
            ArtifactPut::Created
        );
        drop(first_store);
        let restarted_store = ReportArtifactStoreConfig::Local {
            root: temp.path.clone(),
        };
        assert_eq!(
            read_artifact(&restarted_store, "report.pdf")
                .await
                .expect("artifact read after restart"),
            Some(b"first PDF".to_vec())
        );
        assert!(artifact_exists(&restarted_store, "report.pdf")
            .await
            .expect("artifact existence check"));
    }

    #[tokio::test]
    async fn local_store_keeps_existing_content_addressed_object() {
        let temp = TempArtifactDir::new();
        let store = ReportArtifactStoreConfig::Local {
            root: temp.path.clone(),
        };
        put_artifact(&store, "report.pdf", b"first PDF")
            .await
            .expect("initial artifact write");
        assert_eq!(
            put_artifact(&store, "report.pdf", b"second PDF")
                .await
                .expect("existing artifact should be accepted"),
            ArtifactPut::Existing
        );
        assert_eq!(
            fs::read(temp.path.join("report.pdf")).expect("artifact should exist"),
            b"first PDF"
        );
    }

    #[test]
    fn correlation_hash_accepts_same_hash_and_rejects_different_hash() {
        assert_eq!(
            correlation_hash_decision("sha256:abc", "sha256:abc"),
            CorrelationHashDecision::Same
        );
        assert_eq!(
            correlation_hash_decision("sha256:abc", "sha256:def"),
            CorrelationHashDecision::Conflict
        );
    }

    #[tokio::test]
    async fn cleanup_is_idempotent_for_explicit_retention_workflows() {
        let temp = TempArtifactDir::new();
        let store = ReportArtifactStoreConfig::Local {
            root: temp.path.clone(),
        };
        put_artifact(&store, "report.pdf", b"PDF")
            .await
            .expect("artifact write");
        cleanup_artifact(&store, "report.pdf")
            .await
            .expect("artifact cleanup");
        cleanup_artifact(&store, "report.pdf")
            .await
            .expect("repeat artifact cleanup");
        assert!(!artifact_exists(&store, "report.pdf")
            .await
            .expect("artifact existence check"));
    }

    #[tokio::test]
    async fn disabled_store_fails_closed() {
        let store = ReportArtifactStoreConfig::Disabled;
        assert!(put_artifact(&store, "report.pdf", b"PDF").await.is_err());
        assert!(read_artifact(&store, "report.pdf").await.is_err());
        assert!(artifact_exists(&store, "report.pdf").await.is_err());
        assert!(cleanup_artifact(&store, "report.pdf").await.is_err());
    }
}
