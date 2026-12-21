//! Offline, local-volume cleanup after the retention owner has committed.
//! Inputs are trusted administrative exports, never browser request bodies.

use std::{collections::BTreeSet, path::PathBuf};

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use tokio::fs;

use super::{archive, checksum, local_keys, read_object, storage, DocumentBlobStoreConfig};
use crate::wire_format::sha256_hex;

// JSON through database export tools may represent u64 identifiers as strings.
#[derive(Deserialize)]
#[serde(untagged)]
enum Id {
    Number(u64),
    Text(String),
}

impl Id {
    fn get(&self) -> Result<u64> {
        let id = match self {
            Self::Number(id) => *id,
            Self::Text(raw) => {
                let parsed = raw.parse::<u64>()?;
                ensure!(parsed.to_string() == *raw, "invalid identifier");
                parsed
            }
        };
        ensure!(id > 0, "missing identifier");
        Ok(id)
    }
}

/// One private retention journal entry, captured before version row deletion.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Intent {
    organization_id: Id,
    company_id: Option<Id>,
    document_id: Id,
    version_id: Id,
    url: String,
    sha256: String,
    created_by: String,
    purge_after_micros: i64,
    purged_at_micros: i64,
    legal_hold: bool,
}

/// A fresh, independently exported reference inventory under the same writer fence.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CurrentScope {
    organization_id: Id,
    exported_at_micros: i64,
    expires_at_micros: i64,
    references_complete: bool,
    retained_document_ids: Vec<Id>,
    active_hold_document_ids: Vec<Id>,
    retained_object_keys: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    document_id: String,
    version_id: String,
    key: String,
    sha256: String,
    binary_present: bool,
    metadata_sha256: Option<String>,
    archive: Option<archive::Removal>,
}

/// Reviewable plan. Only a successful apply checks final absence on this volume.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub plan_sha256: String,
    root: PathBuf,
    archive_root: Option<PathBuf>,
    organization_id: String,
    objects: Vec<Candidate>,
    pub verified_absent: bool,
}

fn creator(raw: &str) -> Result<String> {
    let identity = raw.strip_prefix("0x").unwrap_or(raw).to_ascii_lowercase();
    ensure!(
        sha256_hex(&identity) && identity.bytes().any(|b| b != b'0'),
        "invalid creator identity"
    );
    Ok(identity)
}

/// Verify the same uploader, organization and document bytes during archiving
/// and purge. Missing company scope is different from an explicit null.
#[derive(PartialEq, Eq)]
pub(super) struct Provenance {
    pub company: Option<u64>,
    pub author: String,
    pub size: u64,
}

impl Provenance {
    pub fn parse(bytes: &[u8], organization: u64, key: &str, digest: &str) -> Result<Self> {
        let meta: serde_json::Value = serde_json::from_slice(bytes)?;
        let author = meta
            .get("createdBy")
            .and_then(|v| v.as_str())
            .or_else(|| {
                (meta["generatedPdf"] == true)
                    .then(|| meta["generatedBy"].as_str())
                    .flatten()
            })
            .context("missing uploader")?;
        let company = meta["companyId"].as_u64().filter(|id| *id != 0);
        ensure!(
            meta["organizationId"] == organization
                && meta.get("companyId") == Some(&serde_json::json!(company))
                && meta["objectKey"] == key
                && meta["completed"] == true
                && meta["actualChecksum"] == digest
                && meta.get("purpose").is_none_or(|p| p == "document"),
            "document provenance mismatch"
        );
        Ok(Self {
            company,
            author: creator(author)?,
            size: meta["actualSize"].as_u64().context("missing size")?,
        })
    }
}

fn object_key(organization: u64, url: &str) -> Result<String> {
    let suffix = url
        .strip_prefix(&format!("/api/documents/blobs/object/{organization}/"))
        .context("non-managed or foreign document URL")?;
    let key = format!("org-{organization}/{suffix}");
    storage::validate_key(&format!("{key}.bin"))?;
    ensure!(
        !matches!(
            suffix.split('/').next(),
            Some(
                "upload-receipts"
                    | "import-admissions"
                    | "import-preparations"
                    | "import-review-bindings"
            )
        ),
        "reserved storage namespace"
    );
    Ok(key)
}

/// Preflight the complete batch before the first unlink. The pin covers the
/// exact reviewed exports, canonical source path, binary and metadata digests.
/// Partial runs require a new preview and pin. Missing pairs are reported as such.
pub async fn review_or_apply(
    source: PathBuf,
    intents_json: &[u8],
    scope_json: &[u8],
    confirmation: Option<&str>,
    archives: Option<archive::Location>,
) -> Result<Report> {
    let intents: Vec<Intent> = serde_json::from_slice(intents_json)?;
    let scope: CurrentScope = serde_json::from_slice(scope_json)?;
    let organization = scope.organization_id.get()?;
    let now = chrono::Utc::now().timestamp_micros();
    ensure!(
        !intents.is_empty()
            && scope.references_complete
            && scope.exported_at_micros <= now
            && now < scope.expires_at_micros,
        "missing, stale or incomplete purge evidence"
    );
    let protected = scope
        .retained_document_ids
        .iter()
        .chain(&scope.active_hold_document_ids)
        .map(Id::get)
        .collect::<Result<BTreeSet<_>>>()?;
    let mut retained = BTreeSet::new();
    for key in &scope.retained_object_keys {
        storage::validate_key(key)?;
        ensure!(
            key.starts_with(&format!("org-{organization}/")),
            "foreign retained key"
        );
        retained.insert(key.as_str());
    }

    let root = fs::canonicalize(source).await?;
    if let Some(parent) = root.parent() {
        ensure!(
            !fs::try_exists(parent.join("manifest.json")).await?,
            "refusing to purge a backup object directory"
        );
    }
    let archives = if let Some(location) = archives {
        let archive = archive::Store::open(location, organization).await?;
        archive.check_binding(false).await?;
        ensure!(
            !archive.root.starts_with(&root) && !root.starts_with(&archive.root),
            "archive and document storage overlap"
        );
        Some(archive)
    } else {
        None
    };
    let archive_root = archives.as_ref().map(|store| store.root.clone());
    let store = DocumentBlobStoreConfig::Local { root: root.clone() };
    let files: BTreeSet<_> = local_keys(&root).await?.into_iter().collect();
    let mut versions = BTreeSet::new();
    let mut keys = BTreeSet::new();
    let mut objects = Vec::with_capacity(intents.len());
    for intent in intents {
        let document = intent.document_id.get()?;
        let version = intent.version_id.get()?;
        ensure!(
            intent.organization_id.get()? == organization && versions.insert(version),
            "foreign or duplicate version"
        );
        ensure!(
            !intent.legal_hold && !protected.contains(&document),
            "document retained or held"
        );
        ensure!(
            intent.purge_after_micros > 0
                && intent.purge_after_micros <= intent.purged_at_micros
                && intent.purged_at_micros <= scope.exported_at_micros,
            "invalid retention interval"
        );
        ensure!(
            sha256_hex(&intent.sha256),
            "missing trusted version checksum"
        );
        let actor = creator(&intent.created_by)?;
        let company = intent.company_id.as_ref().map(Id::get).transpose()?;
        let key = object_key(organization, &intent.url)?;
        let binary = format!("{key}.bin");
        let metadata = format!("{key}.meta.json");
        ensure!(
            keys.insert(key.clone())
                && !retained.contains(binary.as_str())
                && !retained.contains(metadata.as_str()),
            "duplicate or shared object"
        );
        let binary_present = files.contains(&binary);
        ensure!(
            !binary_present || files.contains(&metadata),
            "binary lacks trusted metadata"
        );
        #[cfg(unix)]
        for path in [&binary, &metadata] {
            use std::os::unix::fs::MetadataExt;
            if files.contains(path) {
                ensure!(
                    fs::symlink_metadata(root.join(path)).await?.nlink() == 1,
                    "refusing to purge a hard-linked object"
                );
            }
        }
        let metadata_sha256 = if files.contains(&metadata) {
            let bytes = read_object(&store, &metadata).await?;
            let origin = Provenance::parse(&bytes, organization, &key, &intent.sha256)?;
            ensure!(
                origin.company == company && origin.author == actor,
                "owner mismatch"
            );
            if binary_present {
                let bytes = read_object(&store, &binary).await?;
                ensure!(
                    checksum(&bytes) == intent.sha256 && origin.size == bytes.len() as u64,
                    "binary mismatch"
                );
            }
            Some(checksum(&bytes))
        } else {
            None
        };
        let archive = match &archives {
            Some(store) => Some(
                store
                    .preview_removal(version, &binary, &intent.sha256, company, &actor)
                    .await?,
            ),
            None => None,
        };
        objects.push(Candidate {
            archive,
            document_id: document.to_string(),
            version_id: version.to_string(),
            key,
            sha256: intent.sha256,
            binary_present,
            metadata_sha256,
        });
    }
    let plan_sha256 = checksum(&serde_json::to_vec(&(
        "local-document-purge-v2",
        &root,
        &archive_root,
        checksum(intents_json),
        checksum(scope_json),
        &objects,
    ))?);
    if let Some(pin) = confirmation {
        ensure!(
            pin == plan_sha256 && chrono::Utc::now().timestamp_micros() < scope.expires_at_micros,
            "purge preview changed or expired"
        );
        for candidate in &objects {
            ensure!(
                chrono::Utc::now().timestamp_micros() < scope.expires_at_micros,
                "maintenance window ended, preview again before resuming"
            );
            if let (Some(store), Some(plan)) = (&archives, &candidate.archive) {
                store.remove(candidate.version_id.parse()?, plan).await?;
            }
            // Keep the sidecar until the binary is gone so retries can verify provenance.
            for (suffix, present) in [
                (".bin", candidate.binary_present),
                (".meta.json", candidate.metadata_sha256.is_some()),
            ] {
                let path = root.join(format!("{}{suffix}", candidate.key));
                if present {
                    fs::remove_file(&path).await?;
                }
                ensure!(
                    !fs::try_exists(path).await?,
                    "could not verify object removal"
                );
            }
        }
    }
    Ok(Report {
        plan_sha256,
        root,
        archive_root,
        organization_id: organization.to_string(),
        objects,
        verified_absent: confirmation.is_some(),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    struct Fixture {
        root: PathBuf,
        key: String,
        intents: Value,
        scope: Value,
    }

    impl Fixture {
        async fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("document-purge-{}", rand::random::<u128>()));
            let object_id = "1".repeat(32);
            let key = format!("org-7/eu/{object_id}");
            let digest = checksum(b"saved");
            let creator = "1".repeat(64);
            let now = chrono::Utc::now().timestamp_micros();
            let metadata = json!({
                "organizationId":7, "companyId":9, "createdBy":creator, "completed":true,
                "objectKey":key, "purpose":"document", "actualSize":5, "actualChecksum":digest,
            });
            fs::create_dir_all(root.join("org-7/eu")).await.unwrap();
            fs::write(root.join(format!("{key}.bin")), b"saved")
                .await
                .unwrap();
            fs::write(
                root.join(format!("{key}.meta.json")),
                serde_json::to_vec(&metadata).unwrap(),
            )
            .await
            .unwrap();
            let intents = json!([{
                "organizationId":7, "companyId":"9", "documentId":122, "versionId":"18446744073709551615",
                "url":format!("/api/documents/blobs/object/7/eu/{object_id}"),
                "sha256":digest, "createdBy":format!("0x{creator}"),
                "purgeAfterMicros":now-10000, "purgedAtMicros":now-5000, "legalHold":false,
            }]);
            let scope = json!({
                "organizationId":"7", "exportedAtMicros":now, "expiresAtMicros":now+60_000_000,
                "referencesComplete":true, "retainedDocumentIds":[], "activeHoldDocumentIds":[], "retainedObjectKeys":[],
            });
            Self {
                root,
                key,
                intents,
                scope,
            }
        }

        fn binary(&self) -> PathBuf {
            self.root.join(format!("{}.bin", self.key))
        }
        fn metadata(&self) -> PathBuf {
            self.root.join(format!("{}.meta.json", self.key))
        }

        async fn run(&self, pin: Option<&str>) -> Result<Report> {
            review_or_apply(
                self.root.clone(),
                &serde_json::to_vec(&self.intents)?,
                &serde_json::to_vec(&self.scope)?,
                pin,
                None,
            )
            .await
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[tokio::test]
    async fn preview_pins_exact_scope_and_local_objects_before_removal() {
        let f = Fixture::new().await;
        let preview = f.run(None).await.unwrap();
        assert!(!preview.verified_absent);
        assert!(f.binary().is_file() && f.metadata().is_file());
        assert!(f.run(Some("wrong")).await.is_err());
        let mut metadata = fs::read(f.metadata()).await.unwrap();
        metadata.push(b' ');
        fs::write(f.metadata(), metadata).await.unwrap();
        assert!(f.run(Some(&preview.plan_sha256)).await.is_err());
        assert!(f.binary().is_file() && f.metadata().is_file());
        let preview = f.run(None).await.unwrap();
        let applied = f.run(Some(&preview.plan_sha256)).await.unwrap();
        assert!(applied.verified_absent);
        assert!(!f.binary().exists() && !f.metadata().exists());
        assert!(f.run(Some(&preview.plan_sha256)).await.is_err());
        let repeat = f.run(None).await.unwrap();
        assert!(
            f.run(Some(&repeat.plan_sha256))
                .await
                .unwrap()
                .verified_absent
        );
    }

    #[tokio::test]
    async fn preflight_blocks_retained_held_foreign_unverified_or_expired_inputs() {
        let mut f = Fixture::new().await;
        let original_scope = f.scope.clone();
        let original_intents = f.intents.clone();
        for (field, invalid) in [
            ("referencesComplete", json!(false)),
            ("organizationId", json!(8)),
            ("retainedDocumentIds", json!(["122"])),
            ("activeHoldDocumentIds", json!([122])),
            ("retainedObjectKeys", json!([format!("{}.bin", f.key)])),
            ("expiresAtMicros", json!(1)),
        ] {
            f.scope[field] = invalid;
            assert!(f.run(None).await.is_err(), "{field}");
            f.scope = original_scope.clone();
        }
        for (field, invalid) in [
            ("companyId", json!(10)),
            ("versionId", json!(0)),
            ("legalHold", json!(true)),
            ("createdBy", json!("2".repeat(64))),
            ("url", json!("/api/documents/blobs/object/7/../file")),
            ("sha256", json!("f".repeat(64))),
            ("purgeAfterMicros", json!(i64::MAX)),
        ] {
            f.intents[0][field] = invalid;
            assert!(f.run(None).await.is_err(), "{field}");
            f.intents = original_intents.clone();
        }
        f.intents = json!([original_intents[0], original_intents[0]]);
        assert!(f.run(None).await.is_err());
        assert!(f.binary().is_file() && f.metadata().is_file());
    }

    #[tokio::test]
    async fn rechecks_orphaned_metadata_after_an_interruption() {
        let f = Fixture::new().await;
        fs::remove_file(f.binary()).await.unwrap();
        let preview = f.run(None).await.unwrap();
        assert!(!preview.objects[0].binary_present);
        assert!(
            f.run(Some(&preview.plan_sha256))
                .await
                .unwrap()
                .verified_absent
        );
        assert!(!f.metadata().exists());
    }

    #[tokio::test]
    async fn stale_scope_or_unexpected_references_block_even_a_previously_valid_pin() {
        let mut f = Fixture::new().await;
        let pin = f.run(None).await.unwrap().plan_sha256;
        f.scope["activeHoldDocumentIds"] = json!([122]);
        assert!(f.run(Some(&pin)).await.is_err());
        f.scope["activeHoldDocumentIds"] = json!([]);
        f.scope["retainedObjectKeys"] = json!([format!("{}.bin", f.key)]);
        assert!(f.run(Some(&pin)).await.is_err());
        f.scope["retainedObjectKeys"] = json!([]);
        let link = f.root.join("org-7/eu/00000000000000000000000000000002.bin");
        fs::hard_link(f.binary(), link).await.unwrap();
        #[cfg(unix)]
        assert!(f.run(Some(&pin)).await.is_err());
        assert!(f.binary().is_file() && f.metadata().is_file());
    }
}
