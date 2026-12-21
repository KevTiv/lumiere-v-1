//! Each encrypted ZIP represents exactly one immutable revision. The ciphertext
//! is authenticated before opening the ZIP. Entry names never become paths.
use std::io::{Cursor, Read, Write};

use aes_gcm::{
    aead::{AeadInPlace, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, ensure, Context, Result};
use rand::RngCore;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use super::super::{
    purge::Provenance, validate_manifest, verify_identity, MigrationManifest, MAX_METADATA_BYTES,
    MAX_OBJECT_BYTES,
};

pub(super) const MAX_ARCHIVE: u64 = MAX_OBJECT_BYTES + MAX_METADATA_BYTES + 1024 * 1024;

pub(super) struct Bundle {
    pub manifest: MigrationManifest,
    pub binary: Vec<u8>,
    pub metadata: Vec<u8>,
}

impl Bundle {
    pub fn validate(&self, organization: u64, version: u64) -> Result<Provenance> {
        validate_manifest(&self.manifest)?;
        let [reference] = self.manifest.references.as_slice() else {
            return Err(anyhow!("expected one version reference"));
        };
        let [binary, metadata] = self.manifest.objects.as_slice() else {
            return Err(anyhow!("expected an archived binary and sidecar"));
        };
        let key = binary
            .key
            .strip_suffix(".bin")
            .context("missing archive binary")?;
        ensure!(
            reference.kind == "document_version"
                && reference.record_id == version.to_string()
                && reference.key == binary.key
                && key.starts_with(&format!("org-{organization}/"))
                && metadata.key == format!("{key}.meta.json"),
            "archived version, path or tenant mismatch"
        );
        verify_identity(binary, &self.binary)?;
        verify_identity(metadata, &self.metadata)?;
        let origin = Provenance::parse(&self.metadata, organization, key, &reference.sha256)?;
        ensure!(origin.size == binary.bytes, "incorrect archive file size");
        Ok(origin)
    }
}

fn cipher(key: &[u8; 32]) -> Result<Aes256Gcm> {
    Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("invalid archive key"))
}

fn aad(organization: u64, version: u64) -> String {
    format!("lumiere:document-zip:v1:{organization}:{version}")
}

pub(super) fn seal(
    bundle: Bundle,
    key: [u8; 32],
    organization: u64,
    version: u64,
) -> Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600);
    zip.start_file("manifest.json", options)?;
    serde_json::to_writer(&mut zip, &bundle.manifest)?;
    zip.start_file("object.bin", options)?;
    zip.write_all(&bundle.binary)?;
    zip.start_file("object.meta.json", options)?;
    zip.write_all(&bundle.metadata)?;
    let mut bytes = zip.finish()?.into_inner();
    let mut nonce = [0u8; 12];
    rand::rngs::OsRng
        .try_fill_bytes(&mut nonce)
        .context("archive randomness unavailable")?;
    cipher(&key)?
        .encrypt_in_place(
            Nonce::from_slice(&nonce),
            aad(organization, version).as_bytes(),
            &mut bytes,
        )
        .map_err(|_| anyhow!("archive encryption failed"))?;
    bytes.extend_from_slice(&nonce);
    ensure!(
        bytes.len() as u64 <= MAX_ARCHIVE,
        "archive exceeds size limit"
    );
    Ok(bytes)
}

pub(super) fn open(
    mut bytes: Vec<u8>,
    key: [u8; 32],
    organization: u64,
    version: u64,
) -> Result<Bundle> {
    ensure!(
        bytes.len() >= 28 && bytes.len() as u64 <= MAX_ARCHIVE,
        "invalid archive size"
    );
    let nonce = bytes.split_off(bytes.len() - 12);
    cipher(&key)?
        .decrypt_in_place(
            Nonce::from_slice(&nonce),
            aad(organization, version).as_bytes(),
            &mut bytes,
        )
        .map_err(|_| anyhow!("archive authentication failed"))?;
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() == 3, "unexpected ZIP entry count");
    let mut read = |name: &str, limit: u64| -> Result<Vec<u8>> {
        let entry = zip.by_name(name)?;
        ensure!(
            entry.is_file() && entry.size() <= limit,
            "invalid ZIP entry"
        );
        let mut bytes = Vec::new();
        entry.take(limit + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 <= limit, "oversized ZIP entry");
        Ok(bytes)
    };
    Ok(Bundle {
        manifest: serde_json::from_slice(&read("manifest.json", 16 * 1024)?)?,
        binary: read("object.bin", MAX_OBJECT_BYTES)?,
        metadata: read("object.meta.json", MAX_METADATA_BYTES)?,
    })
}
