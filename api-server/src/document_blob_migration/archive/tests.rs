use super::super::{purge, MigrationReference};
use super::*;
use serde_json::json;

struct Fixture {
    root: PathBuf,
    backup: DocumentBlobStoreConfig,
    snapshot: String,
}

fn payload(version: u64) -> Vec<u8> {
    format!("private revision {version}\n")
        .repeat(2048)
        .into_bytes()
}

impl Fixture {
    async fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("document-archive-{}", rand::random::<u128>()));
        backup::private_dir(&root).await.unwrap();
        for path in ["archives", "backup"] {
            backup::private_dir(&root.join(path)).await.unwrap();
        }
        let key = root.join("key");
        fs::write(&key, "c1".repeat(32)).await.unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&key, std::fs::Permissions::from_mode(0o600))
                .await
                .unwrap();
        }
        let backup = DocumentBlobStoreConfig::Local {
            root: root.join("backup"),
        };
        let source = root.join("live");
        let mut references = Vec::new();
        // One older revision, one current revision, one discarded revision
        // and a different tenant in the same backup.
        for (org, version, kind) in [
            (7, 1, None),
            (7, 2, Some("document")),
            (7, 3, Some("discarded_document")),
            (8, 4, None),
        ] {
            let key = format!("org-{org}/eu/{version:032x}");
            let bytes = payload(version);
            let digest = checksum(&bytes);
            let metadata = json!({
                "organizationId":org, "companyId":9, "createdBy":"1".repeat(64),
                "completed":true, "objectKey":key, "purpose":"document",
                "actualSize":bytes.len(), "actualChecksum":digest,
            });
            fs::create_dir_all(source.join(format!("org-{org}/eu")))
                .await
                .unwrap();
            fs::write(source.join(format!("{key}.bin")), bytes)
                .await
                .unwrap();
            fs::write(
                source.join(format!("{key}.meta.json")),
                serde_json::to_vec(&metadata).unwrap(),
            )
            .await
            .unwrap();
            let reference = MigrationReference {
                kind: "document_version".into(),
                record_id: version.to_string(),
                key: format!("{key}.bin"),
                sha256: digest,
            };
            if let Some(kind) = kind {
                references.push(MigrationReference {
                    kind: kind.into(),
                    ..reference.clone()
                });
            }
            references.push(reference);
        }
        let snapshot = backup::capture(source, references, &backup, "point")
            .await
            .unwrap()
            .snapshot_sha256;
        Self {
            root,
            backup,
            snapshot,
        }
    }

    fn location(&self) -> Location {
        Location {
            root: self.root.join("archives"),
            key_file: self.root.join("key"),
        }
    }

    fn archive(&self, version: u64) -> PathBuf {
        self.location().root.join(format!(
            "encrypted-zip-v1/org-7/versions/{version:032x}.bin"
        ))
    }

    async fn run(&self) -> Result<Report> {
        capture(&self.backup, "point", &self.snapshot, 7, self.location()).await
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[tokio::test]
async fn archives_historical_and_discarded_only_and_restores_without_source() {
    let fixture = Fixture::new().await;
    let report = fixture.run().await.unwrap();
    assert_eq!(report.skipped_current, 1);
    assert_eq!(
        report
            .versions
            .iter()
            .map(|r| r.version_id.as_str())
            .collect::<Vec<_>>(),
        ["1", "3"]
    );
    assert!(!fixture.archive(2).exists() && !fixture.archive(4).exists());
    let receipt = &report.versions[0];
    assert!(receipt.encrypted_bytes < receipt.source_bytes);
    let pin = &receipt.archive_sha256;
    assert_eq!(
        fixture.run().await.unwrap().versions[0].archive_sha256,
        *pin
    );
    fs::remove_dir_all(fixture.root.join("backup"))
        .await
        .unwrap();
    fs::remove_dir_all(fixture.root.join("live")).await.unwrap();
    let target = fixture.root.join("restored");
    check_or_restore(fixture.location(), 7, 1, pin, Some(target.clone()))
        .await
        .unwrap();
    assert_eq!(
        fs::read(target.join(&receipt.object_key)).await.unwrap(),
        payload(1)
    );
    assert!(
        check_or_restore(fixture.location(), 7, 1, pin, Some(target))
            .await
            .is_err()
    );
    assert!(check_or_restore(
        fixture.location(),
        7,
        1,
        pin,
        Some(fixture.location().root.join("nested"))
    )
    .await
    .is_err());
}

#[tokio::test]
async fn refuses_tampering_substitutions_wrong_keys_and_stale_backup_pins() {
    let fixture = Fixture::new().await;
    assert!(capture(
        &fixture.backup,
        "point",
        &"0".repeat(64),
        7,
        fixture.location()
    )
    .await
    .is_err());
    assert!(capture(
        &fixture.backup,
        "point",
        &fixture.snapshot,
        42,
        fixture.location()
    )
    .await
    .is_err());
    let report = fixture.run().await.unwrap();
    let pin = &report.versions[0].archive_sha256;
    assert!(
        check_or_restore(fixture.location(), 7, 1, &"0".repeat(64), None)
            .await
            .is_err()
    );
    fs::copy(fixture.archive(1), fixture.archive(3))
        .await
        .unwrap();
    assert!(check_or_restore(fixture.location(), 7, 3, pin, None)
        .await
        .is_err());
    assert!(fixture.run().await.is_err());
    let mut damaged = fs::read(fixture.archive(3)).await.unwrap();
    damaged[0] ^= 1;
    fs::write(fixture.archive(1), &damaged).await.unwrap();
    assert!(
        check_or_restore(fixture.location(), 7, 1, &checksum(&damaged), None)
            .await
            .is_err()
    );
    fs::copy(fixture.archive(3), fixture.archive(1))
        .await
        .unwrap();
    fs::write(fixture.location().key_file, "11".repeat(32))
        .await
        .unwrap();
    assert!(check_or_restore(fixture.location(), 7, 1, pin, None)
        .await
        .is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn rejects_unsafe_roots_links_and_concurrent_access() {
    let f = Fixture::new().await;
    let lock = Store::open(f.location(), 7).await.unwrap();
    assert!(f.run().await.is_err());
    drop(lock);
    let unsafe_root = Location {
        root: f.root.join("live"),
        key_file: f.location().key_file,
    };
    assert!(capture(&f.backup, "point", &f.snapshot, 7, unsafe_root)
        .await
        .is_err());
    let objects = f.root.join("backup/point/objects");
    let original = objects.with_file_name("original");
    fs::rename(&objects, &original).await.unwrap();
    std::os::unix::fs::symlink(&original, &objects).unwrap();
    assert!(f.run().await.is_err());
    fs::remove_file(&objects).await.unwrap();
    fs::rename(&original, &objects).await.unwrap();
    std::os::unix::fs::symlink(
        f.root.join("live"),
        f.location().root.join("encrypted-zip-v1"),
    )
    .unwrap();
    assert!(f.run().await.is_err());
}

#[tokio::test]
async fn purge_binds_archive_to_scope_and_prevents_replay() {
    let f = Fixture::new().await;
    let report = f.run().await.unwrap();
    let pin = &report.versions[1].archive_sha256;
    let now = chrono::Utc::now().timestamp_micros();
    let intents = serde_json::to_vec(&json!([{
        "organizationId":7, "companyId":9, "documentId":3, "versionId":3,
        "url":format!("/api/documents/blobs/object/7/eu/{:032x}",3),
        "sha256":checksum(&payload(3)), "createdBy":"1".repeat(64),
        "purgeAfterMicros":now-10000, "purgedAtMicros":now-5000, "legalHold":false
    }]))
    .unwrap();
    let scope = serde_json::to_vec(&json!({
        "organizationId":7,"exportedAtMicros":now,"expiresAtMicros":now+60_000_000,
        "referencesComplete":true, "retainedDocumentIds":[2], "activeHoldDocumentIds":[],
        "retainedObjectKeys":[],
    }))
    .unwrap();
    let live = f.root.join("live");
    let preview = purge::review_or_apply(live.clone(), &intents, &scope, None, Some(f.location()))
        .await
        .unwrap();
    assert!(f.archive(3).exists());
    let confirmation = Some(preview.plan_sha256.as_str());
    assert!(
        purge::review_or_apply(live.clone(), &intents, &scope, confirmation, None)
            .await
            .is_err()
    );
    let archived = fs::read(f.archive(3)).await.unwrap();
    fs::write(f.archive(3), b"changed").await.unwrap();
    assert!(purge::review_or_apply(
        live.clone(),
        &intents,
        &scope,
        confirmation,
        Some(f.location())
    )
    .await
    .is_err());
    assert!(live.join(&report.versions[1].object_key).exists());
    fs::write(f.archive(3), archived).await.unwrap();
    let result = purge::review_or_apply(
        live.clone(),
        &intents,
        &scope,
        confirmation,
        Some(f.location()),
    )
    .await
    .unwrap();
    assert!(result.verified_absent);
    assert!(!live.join(&report.versions[1].object_key).exists());
    assert!(check_or_restore(f.location(), 7, 3, pin, None)
        .await
        .is_err());
    let replay = f.run().await.unwrap();
    assert_eq!(replay.skipped_expired, 1);
    assert!(!f.archive(3).exists() && f.archive(1).exists());
}
