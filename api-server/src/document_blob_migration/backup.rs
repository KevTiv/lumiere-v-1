//! Isolated, immutable recovery points for the managed document volume.
//!
//! The last write is a manifest, pinned by SHA-256 in an independent audit log.
//! The operator chooses the same recovery ID for the consistent database export
//! and this backup. Neither readback nor restore requires the original volume.

use std::path::{Path, PathBuf};

use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use tokio::{fs, io::AsyncWriteExt};

use super::{
    checksum, copy_verified, plan_local, storage, verify, DocumentBlobStoreConfig,
    MigrationManifest, MigrationReference, MigrationVerification,
};
use crate::wire_format::sha256_hex;

const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
const FORMAT: &str = "lumiere-document-backup-v1";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Snapshot {
    format: String,
    recovery_id: String,
    captured_at: String,
    inventory: MigrationManifest,
}

/// Store the snapshot digest off-volume and use it to authenticate future restores.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    pub recovery_id: String,
    pub captured_at: String,
    pub snapshot_sha256: String,
    pub verification: MigrationVerification,
}

impl Snapshot {
    fn report(self, snapshot_sha256: String, verification: MigrationVerification) -> BackupReport {
        BackupReport {
            recovery_id: self.recovery_id,
            captured_at: self.captured_at,
            snapshot_sha256,
            verification,
        }
    }
}

fn validate_references(references: &[MigrationReference]) -> Result<()> {
    ensure!(
        !references.is_empty(),
        "a nonempty database reference export is required"
    );
    for reference in references {
        let namespace = reference.key.split('/').nth(1);
        let valid = match reference.kind.as_str() {
            "document" | "discarded_document" | "document_version" => {
                reference.key.ends_with(".bin")
                    && !matches!(
                        namespace,
                        Some(
                            "import-admissions"
                                | "upload-receipts"
                                | "import-preparations"
                                | "import-review-bindings"
                        )
                    )
            }
            "import_original" => {
                namespace == Some("import-admissions") && reference.key.ends_with(".bin")
            }
            "import_preparation" => {
                namespace == Some("import-preparations") && reference.key.ends_with(".meta.json")
            }
            "import_review_binding" => {
                namespace == Some("import-review-bindings") && reference.key.ends_with(".meta.json")
            }
            _ => false,
        };
        ensure!(valid, "reference kind does not match stored object type");
    }
    Ok(())
}

pub(super) async fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .create(path)
        .await
        .context("expected a new, private directory with an existing parent")
}

// A recovery point always owns its own subtree. The published manifest sits
// outside objects/ so the complete local inventory comparison stays exact.
struct Location {
    root: DocumentBlobStoreConfig,
    objects: DocumentBlobStoreConfig,
}

impl Location {
    async fn new(store: &DocumentBlobStoreConfig, id: &str) -> Result<Self> {
        ensure!(
            id.len() <= 80
                && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
            "invalid recovery ID"
        );
        let root = match store {
            DocumentBlobStoreConfig::Local { root } => DocumentBlobStoreConfig::Local {
                root: fs::canonicalize(root).await?.join(id),
            },
            DocumentBlobStoreConfig::S3(config) => {
                let mut config = config.clone();
                config.prefix = format!("{}/backups/{id}", config.prefix);
                DocumentBlobStoreConfig::S3(config)
            }
        };
        let mut objects = root.clone();
        match &mut objects {
            DocumentBlobStoreConfig::Local { root } => root.push("objects"),
            DocumentBlobStoreConfig::S3(config) => config.prefix.push_str("/objects"),
        }
        Ok(Self { root, objects })
    }

    async fn reserve(&self, source: &Path) -> Result<()> {
        match &self.root {
            DocumentBlobStoreConfig::Local { root } => {
                ensure!(
                    !root.starts_with(source) && !source.starts_with(root),
                    "backup and source directories overlap"
                );
                private_dir(root).await?;
            }
            DocumentBlobStoreConfig::S3(config) => {
                let (_, status) = storage::bucket(config)?
                    .head_object(format!("{}/manifest.json", config.prefix))
                    .await
                    .map_err(|_| anyhow::anyhow!("could not inspect the S3 backup manifest"))?;
                ensure!(
                    status == 404,
                    "recovery ID already used or unavailable (HTTP {status})"
                );
            }
        }
        Ok(())
    }

    async fn publish(&self, bytes: &[u8]) -> Result<()> {
        match &self.root {
            DocumentBlobStoreConfig::Local { root } => {
                let mut file = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(root.join("manifest.json"))
                    .await?;
                file.write_all(bytes).await?;
                file.sync_all().await?;
            }
            DocumentBlobStoreConfig::S3(config) => {
                let mut bucket = storage::bucket(config)?;
                bucket.add_header("If-None-Match", "*");
                let response = bucket
                    .put_object_with_content_type(
                        format!("{}/manifest.json", config.prefix),
                        bytes,
                        "application/json",
                    )
                    .await
                    .map_err(|_| anyhow::anyhow!("could not publish the S3 backup manifest"))?;
                ensure!(
                    (200..300).contains(&response.status_code()),
                    "backup manifest creation failed (HTTP {})",
                    response.status_code()
                );
            }
        }
        Ok(())
    }

    async fn read(&self, id: &str, digest: &str) -> Result<Snapshot> {
        ensure!(sha256_hex(digest), "a pinned snapshot SHA-256 is required");
        let bytes = match &self.root {
            DocumentBlobStoreConfig::Local { root } => {
                ensure!(
                    fs::symlink_metadata(root).await?.is_dir(),
                    "invalid backup directory"
                );
                let path = root.join("manifest.json");
                let metadata = fs::symlink_metadata(&path).await?;
                ensure!(
                    metadata.is_file() && metadata.len() <= MAX_MANIFEST_BYTES,
                    "invalid backup manifest"
                );
                fs::read(path).await?
            }
            DocumentBlobStoreConfig::S3(config) => {
                let bucket = storage::bucket(config)?;
                let key = format!("{}/manifest.json", config.prefix);
                let (head, status) = bucket
                    .head_object(&key)
                    .await
                    .map_err(|_| anyhow::anyhow!("could not inspect the S3 backup manifest"))?;
                ensure!(
                    status == 200
                        && head
                            .content_length
                            .is_some_and(|size| (1..=MAX_MANIFEST_BYTES as i64).contains(&size)),
                    "missing or invalid backup manifest"
                );
                let response = bucket
                    .get_object(&key)
                    .await
                    .map_err(|_| anyhow::anyhow!("could not read the S3 backup manifest"))?;
                ensure!(response.status_code() == 200, "backup manifest read failed");
                response.to_vec()
            }
        };
        ensure!(
            bytes.len() as u64 <= MAX_MANIFEST_BYTES && checksum(&bytes) == digest,
            "backup manifest digest mismatch"
        );
        let snapshot: Snapshot = serde_json::from_slice(&bytes)?;
        ensure!(
            snapshot.format == FORMAT && snapshot.recovery_id == id,
            "wrong backup format or recovery ID"
        );
        validate_references(&snapshot.inventory.references)?;
        Ok(snapshot)
    }
}

/// Open only a published inventory authenticated by an independent audit pin.
/// The archive reader verifies the selected objects against this inventory.
pub(super) async fn inventory(
    store: &DocumentBlobStoreConfig,
    id: &str,
    digest: &str,
) -> Result<(DocumentBlobStoreConfig, MigrationManifest)> {
    let location = Location::new(store, id).await?;
    let snapshot = location.read(id, digest).await?;
    super::validate_manifest(&snapshot.inventory)?;
    if let DocumentBlobStoreConfig::Local { root } = &location.objects {
        ensure!(
            fs::symlink_metadata(root).await?.is_dir(),
            "invalid backup objects directory"
        );
    }
    Ok((location.objects, snapshot.inventory))
}

/// Back up a fenced local volume to a dedicated store and publish a final manifest.
/// Keep a copy of the report separately from both the backup and live data.
pub async fn capture(
    source: PathBuf,
    references: Vec<MigrationReference>,
    store: &DocumentBlobStoreConfig,
    id: &str,
) -> Result<BackupReport> {
    validate_references(&references)?;
    let source = fs::canonicalize(source).await?;
    let location = Location::new(store, id).await?;
    let snapshot = Snapshot {
        format: FORMAT.into(),
        recovery_id: id.to_owned(),
        captured_at: chrono::Utc::now().to_rfc3339(),
        inventory: plan_local(source.clone(), references).await?,
    };
    let bytes = serde_json::to_vec(&snapshot)?;
    ensure!(
        bytes.len() as u64 <= MAX_MANIFEST_BYTES,
        "snapshot inventory exceeds 64 MiB"
    );
    location.reserve(&source).await?;
    let verification = copy_verified(
        &snapshot.inventory,
        &DocumentBlobStoreConfig::Local { root: source },
        &location.objects,
    )
    .await?;
    location.publish(&bytes).await?;
    let digest = checksum(&bytes);
    Ok(location
        .read(id, &digest)
        .await?
        .report(digest, verification))
}

/// Validate a backup independently of the source. When a target is specified,
/// restore only into a new directory, then verify every restored file.
pub async fn check_or_restore(
    store: &DocumentBlobStoreConfig,
    id: &str,
    digest: &str,
    target: Option<PathBuf>,
) -> Result<BackupReport> {
    let location = Location::new(store, id).await?;
    let snapshot = location.read(id, digest).await?;
    let verification = if let Some(target) = target {
        let parent = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let target = fs::canonicalize(parent).await?.join(
            target
                .file_name()
                .context("missing recovery directory name")?,
        );
        if let DocumentBlobStoreConfig::Local { root } = &location.root {
            if target.starts_with(root) {
                bail!("restore target overlaps backup");
            }
        }
        private_dir(&target).await?;
        copy_verified(
            &snapshot.inventory,
            &location.objects,
            &DocumentBlobStoreConfig::Local { root: target },
        )
        .await?
    } else {
        verify(&snapshot.inventory, &location.objects).await?
    };
    Ok(snapshot.report(digest.to_owned(), verification))
}
