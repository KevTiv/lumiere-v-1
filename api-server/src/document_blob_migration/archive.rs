//! Offline, per-tenant ZIP archives selected from a pinned, completed backup.
//! Archives are additional recovery copies. Live versions remain available.
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use tokio::{fs, io::AsyncWriteExt};

use super::{
    backup, checksum, purge::Provenance, read_object, storage, verify, DocumentBlobStoreConfig,
    MigrationManifest,
};
use crate::wire_format::{positive_decimal_id, sha256_hex};
use codec::Bundle;

mod codec;
#[cfg(test)]
mod tests;

/// Supply a private, pre-provisioned storage directory and an independent
/// per-organization key file. The report never includes the key or key path.
#[derive(Debug, PartialEq, Eq)]
pub struct Location {
    pub root: PathBuf,
    pub key_file: PathBuf,
}

pub(super) struct Store {
    pub root: PathBuf,
    organization: u64,
    key: [u8; 32],
    // One writer or reader at a time, including reviewed retention runs.
    _lock: std::fs::File,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub version_id: String,
    pub archive_sha256: String,
    pub encrypted_bytes: u64,
    pub object_key: String,
    pub sha256: String,
    pub source_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub recovery_id: String,
    pub snapshot_sha256: String,
    pub organization_id: String,
    pub root: PathBuf,
    pub skipped_current: usize,
    pub skipped_expired: usize,
    pub versions: Vec<Receipt>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Removal {
    archive_sha256: Option<String>,
    already_expired: bool,
}

const EXPIRED: &[u8] = br#"{"expired":true}"#;

impl Store {
    pub async fn open(location: Location, organization: u64) -> Result<Self> {
        ensure!(organization > 0, "missing archive organization");
        let root = fs::canonicalize(location.root).await?;
        let directory = fs::metadata(&root).await?;
        let file = fs::symlink_metadata(&location.key_file).await?;
        ensure!(
            directory.is_dir()
                && file.is_file()
                && file.len() <= 66
                && !fs::canonicalize(&location.key_file)
                    .await?
                    .starts_with(&root),
            "require separate archive directory and key file"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                file.mode() & 0o077 == 0 && directory.mode() & 0o077 == 0,
                "archive directory and key must be owner-only"
            );
        }
        let lock = fs::File::open(&root).await?.into_std().await;
        lock.try_lock()
            .context("archive directory locked or locking unavailable")?;
        let mut entries = fs::read_dir(&root).await?;
        while let Some(entry) = entries.next_entry().await? {
            let kind = entry.file_type().await?;
            ensure!(
                (entry.file_name() == "encrypted-zip-v1" && kind.is_dir())
                    || (entry.file_name() == "archive.identity" && kind.is_file()),
                "expected a dedicated archive directory"
            );
        }
        let secret = fs::read_to_string(location.key_file).await?;
        let mut key = [0u8; 32];
        hex::decode_to_slice(secret.trim(), &mut key)
            .context("expected a 256-bit hex archive key")?;
        ensure!(key != [0; 32], "missing archive key");
        Ok(Self {
            root,
            organization,
            key,
            _lock: lock,
        })
    }

    // Bind this provisioned directory before the first write. A subsequent
    // job cannot mix encryption keys, cross tenants, or certify an empty
    // replacement directory during retention cleanup.
    pub async fn check_binding(&self, initialize: bool) -> Result<()> {
        let path = self.root.join("archive.identity");
        let mut identity = b"lumiere:archive:v1".to_vec();
        identity.extend_from_slice(&self.organization.to_be_bytes());
        identity.extend_from_slice(&self.key);
        let fingerprint = checksum(&identity);
        if initialize && !fs::try_exists(&path).await? {
            ensure!(
                !fs::try_exists(self.directory()).await?,
                "missing identity for populated archive"
            );
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .await?;
            file.write_all(fingerprint.as_bytes()).await?;
            file.sync_all().await?;
            fs::File::open(&self.root).await?.sync_all().await?;
        }
        let info = fs::symlink_metadata(&path)
            .await
            .context("missing archive identity")?;
        ensure!(
            info.is_file() && info.len() == 64 && fs::read(&path).await? == fingerprint.as_bytes(),
            "archive organization or encryption key changed"
        );
        Ok(())
    }

    fn key(&self, version: u64, marker: bool) -> String {
        if marker {
            format!("org-{}/expired/{version:032x}.meta.json", self.organization)
        } else {
            format!("org-{}/versions/{version:032x}.bin", self.organization)
        }
    }

    fn directory(&self) -> PathBuf {
        self.root.join("encrypted-zip-v1")
    }

    // Reject links even when the file is absent. Otherwise a create-only
    // write below a symlink could publish content outside the archive.
    async fn read(&self, version: u64, marker: bool) -> Result<Option<Vec<u8>>> {
        ensure!(version > 0, "missing version ID");
        let relative = self.key(version, marker);
        let mut path = self.root.clone();
        let mut parts = std::iter::once("encrypted-zip-v1")
            .chain(relative.split('/'))
            .peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            let meta = match fs::symlink_metadata(&path).await {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                result => result?,
            };
            if parts.peek().is_some() {
                ensure!(meta.is_dir(), "unexpected archive path");
            } else {
                let max = if marker {
                    EXPIRED.len() as u64
                } else {
                    codec::MAX_ARCHIVE
                };
                ensure!(
                    meta.is_file() && meta.len() <= max,
                    "unexpected archive file"
                );
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    ensure!(meta.nlink() == 1, "unexpected archive link");
                }
            }
        }
        Ok(Some(fs::read(path).await?))
    }

    async fn put(&self, version: u64, marker: bool, bytes: &[u8]) -> Result<()> {
        storage::put_immutable(
            &DocumentBlobStoreConfig::Local {
                root: self.directory(),
            },
            &self.key(version, marker),
            bytes,
            "application/octet-stream",
        )
        .await?;
        // A crash cannot lose the new expiry directory and make a removed
        // revision eligible for a subsequent scheduled archive.
        let path = self.directory().join(self.key(version, marker));
        for parent in path.ancestors().skip(1) {
            fs::File::open(parent).await?.sync_all().await?;
            if parent == self.root {
                break;
            }
        }
        Ok(())
    }

    async fn expired(&self, version: u64) -> Result<bool> {
        let marker = self.read(version, true).await?;
        ensure!(
            marker.as_deref().is_none_or(|value| value == EXPIRED),
            "invalid expiry marker"
        );
        Ok(marker.is_some())
    }

    async fn decode(&self, version: u64, bytes: Vec<u8>) -> Result<(Bundle, Provenance)> {
        let key = self.key;
        let organization = self.organization;
        tokio::task::spawn_blocking(move || {
            let bundle = codec::open(bytes, key, organization, version)?;
            let origin = bundle.validate(organization, version)?;
            Ok((bundle, origin))
        })
        .await?
    }

    async fn verify_version(
        &self,
        version: u64,
        pin: Option<&str>,
    ) -> Result<(Receipt, Bundle, Provenance)> {
        ensure!(!self.expired(version).await?, "version archive expired");
        let bytes = self
            .read(version, false)
            .await?
            .context("missing archive")?;
        let digest = checksum(&bytes);
        ensure!(pin.is_none_or(|p| p == digest), "archive digest mismatch");
        let encrypted_bytes = bytes.len() as u64;
        let (bundle, origin) = self.decode(version, bytes).await?;
        let binary = &bundle.manifest.objects[0];
        let receipt = Receipt {
            version_id: version.to_string(),
            archive_sha256: digest,
            encrypted_bytes,
            object_key: binary.key.clone(),
            sha256: binary.sha256.clone(),
            source_bytes: binary.bytes,
        };
        Ok((receipt, bundle, origin))
    }

    pub async fn preview_removal(
        &self,
        version: u64,
        object: &str,
        digest: &str,
        company: Option<u64>,
        actor: &str,
    ) -> Result<Removal> {
        let already_expired = self.expired(version).await?;
        let archive_sha256 = if let Some(bytes) = self.read(version, false).await? {
            let pin = checksum(&bytes);
            let (bundle, origin) = self.decode(version, bytes).await?;
            let binary = &bundle.manifest.objects[0];
            ensure!(
                origin.company == company
                    && origin.author == actor
                    && binary.key == object
                    && binary.sha256 == digest,
                "purge does not match archive"
            );
            Some(pin)
        } else {
            None
        };
        Ok(Removal {
            archive_sha256,
            already_expired,
        })
    }

    pub async fn remove(&self, version: u64, plan: &Removal) -> Result<()> {
        let actual = self
            .read(version, false)
            .await?
            .map(|bytes| checksum(&bytes));
        ensure!(
            actual == plan.archive_sha256,
            "archive changed after review"
        );
        // Persist expiry before unlink. A failed unlink is retryable and
        // earlier backups cannot regenerate an expired version on replay.
        self.put(version, true, EXPIRED).await?;
        if actual.is_some() {
            let file = self.directory().join(self.key(version, false));
            fs::remove_file(&file).await?;
            fs::File::open(file.parent().context("missing archive directory")?)
                .await?
                .sync_all()
                .await?;
        }
        ensure!(
            self.expired(version).await? && self.read(version, false).await?.is_none(),
            "archive removal was not verified"
        );
        Ok(())
    }
}

/// Process only this tenant's non-current and discarded versions. An
/// independently protected backup report authenticates the selection.
pub async fn capture(
    backup_store: &DocumentBlobStoreConfig,
    recovery_id: &str,
    snapshot_sha256: &str,
    organization: u64,
    location: Location,
) -> Result<Report> {
    let store = Store::open(location, organization).await?;
    if let DocumentBlobStoreConfig::Local { root } = backup_store {
        let source = fs::canonicalize(root).await?;
        ensure!(
            !source.starts_with(&store.root) && !store.root.starts_with(source),
            "backup and archive directories overlap"
        );
    }
    let (source, inventory) = backup::inventory(backup_store, recovery_id, snapshot_sha256).await?;
    let tenant = format!("org-{organization}/");
    let references: Vec<_> = inventory
        .references
        .iter()
        .filter(|reference| reference.key.starts_with(&tenant))
        .collect();
    ensure!(
        references
            .iter()
            .any(|r| matches!(r.kind.as_str(), "document" | "discarded_document")),
        "missing current or discarded document inventory for organization"
    );
    store.check_binding(true).await?;
    let live: BTreeSet<_> = references
        .iter()
        .filter(|r| r.kind == "document")
        .map(|r| r.key.as_str())
        .collect();
    let objects: BTreeMap<_, _> = inventory
        .objects
        .iter()
        .map(|o| (o.key.as_str(), o))
        .collect();
    let mut report = Report {
        recovery_id: recovery_id.into(),
        snapshot_sha256: snapshot_sha256.into(),
        organization_id: organization.to_string(),
        root: store.root.clone(),
        skipped_current: 0,
        skipped_expired: 0,
        versions: Vec::new(),
    };
    for reference in references
        .into_iter()
        .filter(|r| r.kind == "document_version")
    {
        if live.contains(reference.key.as_str()) {
            report.skipped_current += 1;
            continue;
        }
        let version = positive_decimal_id(&reference.record_id).context("invalid version ID")?;
        if store.expired(version).await? {
            ensure!(
                store.read(version, false).await?.is_none(),
                "purge incomplete, retry cleanup"
            );
            report.skipped_expired += 1;
            continue;
        }
        let metadata_key = reference.key.replace(".bin", ".meta.json");
        let bundle = Bundle {
            binary: read_object(&source, &reference.key).await?,
            metadata: read_object(&source, &metadata_key).await?,
            manifest: MigrationManifest {
                version: inventory.version,
                references: vec![reference.clone()],
                objects: vec![
                    (*objects
                        .get(reference.key.as_str())
                        .context("missing backup binary")?)
                    .clone(),
                    (*objects
                        .get(metadata_key.as_str())
                        .context("missing backup sidecar")?)
                    .clone(),
                ],
            },
        };
        let expected = bundle.validate(organization, version)?;
        if store.read(version, false).await?.is_none() {
            let key = store.key;
            let bytes = tokio::task::spawn_blocking(move || {
                codec::seal(bundle, key, organization, version)
            })
            .await??;
            store.put(version, false, &bytes).await?;
        }
        let (receipt, _, origin) = store.verify_version(version, None).await?;
        // A later inspection may refresh a sidecar. Retain the original
        // snapshot while requiring identical bytes and uploader provenance.
        ensure!(
            receipt.object_key == reference.key
                && receipt.sha256 == reference.sha256
                && origin == expected,
            "conflicting archive version"
        );
        report.versions.push(receipt);
    }
    Ok(report)
}

/// Authenticate one ZIP independently of the backup. Any extracted object
/// pair goes into a newly created, isolated destination, never the live store.
pub async fn check_or_restore(
    location: Location,
    organization: u64,
    version: u64,
    pin: &str,
    target: Option<PathBuf>,
) -> Result<Receipt> {
    ensure!(sha256_hex(pin), "a pinned archive SHA-256 is required");
    let store = Store::open(location, organization).await?;
    store.check_binding(false).await?;
    let (receipt, bundle, _) = store.verify_version(version, Some(pin)).await?;
    if let Some(target) = target {
        let parent = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let root = fs::canonicalize(parent)
            .await?
            .join(target.file_name().context("missing restore directory")?);
        if root.starts_with(&store.root) {
            bail!("archive and restore directories overlap");
        }
        backup::private_dir(&root).await?;
        let destination = DocumentBlobStoreConfig::Local { root };
        for (object, bytes) in bundle
            .manifest
            .objects
            .iter()
            .zip([bundle.binary, bundle.metadata])
        {
            storage::put_immutable(
                &destination,
                &object.key,
                &bytes,
                "application/octet-stream",
            )
            .await?;
        }
        verify(&bundle.manifest, &destination).await?;
    }
    Ok(receipt)
}
