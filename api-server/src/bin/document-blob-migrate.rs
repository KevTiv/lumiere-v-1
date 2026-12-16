//! Back up, verify, restore and migrate managed documents without activating a backend.

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use api_server::document_blob_migration::{
    archive, backup, copy_verified, plan_local, purge, verify, MigrationManifest,
    MigrationReference,
};
use api_server::document_blob_store::DocumentBlobStoreConfig;
use tokio::io::AsyncWriteExt;

const USAGE: &str = "document-blob-migrate plan SOURCE_DIR REFERENCES_JSON MANIFEST_JSON\n\
document-blob-migrate copy SOURCE_DIR MANIFEST_JSON --writers-fenced [--local-target DIR]\n\
document-blob-migrate verify SOURCE_DIR MANIFEST_JSON [--local-target DIR]\n\
document-blob-migrate recover TARGET_DIR MANIFEST_JSON --writers-fenced\n\n\
document-blob-migrate backup SOURCE_DIR REFERENCES_JSON RECOVERY_ID --writers-fenced [--local-backup ROOT]\n\
document-blob-migrate check-backup RECOVERY_ID SNAPSHOT_SHA256 [--local-backup ROOT]\n\
document-blob-migrate restore-backup NEW_DIR RECOVERY_ID SNAPSHOT_SHA256 [--local-backup ROOT]\n\n\
document-blob-migrate archive-versions ORG_ID ARCHIVE_DIR KEY_FILE RECOVERY_ID SNAPSHOT_SHA256 [--local-backup ROOT]\n\
document-blob-migrate check-archive ORG_ID ARCHIVE_DIR KEY_FILE VERSION_ID ARCHIVE_SHA256\n\
document-blob-migrate restore-archive NEW_DIR ORG_ID ARCHIVE_DIR KEY_FILE VERSION_ID ARCHIVE_SHA256\n\n\
document-blob-migrate preview-purge SOURCE_DIR INTENTS_JSON CURRENT_SCOPE_JSON [--archives ARCHIVE_DIR KEY_FILE]\n\
document-blob-migrate apply-purge SOURCE_DIR INTENTS_JSON CURRENT_SCOPE_JSON PLAN_SHA256 --writers-fenced --confirm-delete [--archives ARCHIVE_DIR KEY_FILE]\n\n\
S3 uses LUMIERE_DOCUMENT_S3_* settings; credentials are never stored in the manifest.\n\
Backup, copy and recover require an operator-established fence over every blob writer.\n\
Use the database snapshot ID as RECOVERY_ID. Save the backup report independently.\n\
Recover copies only reviewed manifest entries. Reconcile post-cutover writes first.\n\
Only apply-purge removes local objects. Fence all writers before exporting its inputs.";

#[derive(Debug, PartialEq, Eq)]
enum Mode {
    Plan {
        source: PathBuf,
        references: PathBuf,
        manifest: PathBuf,
    },
    Transfer {
        source: PathBuf,
        manifest: PathBuf,
        target: Option<PathBuf>,
        write: bool,
    },
    Recover {
        target: PathBuf,
        manifest: PathBuf,
    },
    Backup {
        source: PathBuf,
        references: PathBuf,
        id: String,
        local: Option<PathBuf>,
    },
    InspectBackup {
        target: Option<PathBuf>,
        id: String,
        digest: String,
        local: Option<PathBuf>,
    },
    Archive {
        organization: u64,
        location: archive::Location,
        id: String,
        digest: String,
        local: Option<PathBuf>,
    },
    InspectArchive {
        organization: u64,
        location: archive::Location,
        version: u64,
        digest: String,
        target: Option<PathBuf>,
    },
    Purge {
        archives: Option<archive::Location>,
        source: PathBuf,
        intents: PathBuf,
        scope: PathBuf,
        confirmation: Option<String>,
    },
    Help,
}

fn backup_options(args: &[String]) -> Result<Option<PathBuf>> {
    match args {
        [] => Ok(None),
        [flag, path] if flag == "--local-backup" => Ok(Some(path.into())),
        _ => bail!("unknown backup arguments; use --help"),
    }
}

fn backup_store(local: Option<PathBuf>) -> Result<DocumentBlobStoreConfig> {
    match local {
        Some(root) => Ok(DocumentBlobStoreConfig::Local { root }),
        None => api_server::config::document_migration_s3_from_env(),
    }
}

fn archive_location(root: &str, key: &str) -> archive::Location {
    archive::Location {
        root: root.into(),
        key_file: key.into(),
    }
}

fn mode(args: &[String]) -> Result<Mode> {
    match args {
        [] => Ok(Mode::Help),
        [help] if matches!(help.as_str(), "--help" | "-h") => Ok(Mode::Help),
        [command, org, root, key, id, digest, rest @ ..] if command == "archive-versions" => {
            Ok(Mode::Archive {
                organization: org.parse()?,
                location: archive_location(root, key),
                id: id.clone(),
                digest: digest.clone(),
                local: backup_options(rest)?,
            })
        }
        [command, args @ ..] if matches!(command.as_str(), "check-archive" | "restore-archive") => {
            let (target, args) = match (command.as_str(), args) {
                ("restore-archive", [path, rest @ ..]) => (Some(path.into()), rest),
                _ => (None, args),
            };
            let [org, root, key, version, digest] = args else {
                bail!("invalid archive arguments; use --help");
            };
            Ok(Mode::InspectArchive {
                organization: org.parse()?,
                location: archive_location(root, key),
                version: version.parse()?,
                digest: digest.clone(),
                target,
            })
        }
        [command, source, intents, scope, rest @ ..]
            if matches!(command.as_str(), "preview-purge" | "apply-purge") =>
        {
            let (rest, archives) = match rest {
                [args @ .., flag, root, key] if flag == "--archives" => {
                    (args, Some(archive_location(root, key)))
                }
                _ => (rest, None),
            };
            let confirmation = match (command.as_str(), rest) {
                ("preview-purge", []) => None,
                ("apply-purge", [pin, fence, confirm])
                    if fence == "--writers-fenced" && confirm == "--confirm-delete" =>
                {
                    Some(pin.clone())
                }
                _ => bail!("invalid local purge arguments; use --help"),
            };
            Ok(Mode::Purge {
                archives,
                source: source.into(),
                intents: intents.into(),
                scope: scope.into(),
                confirmation,
            })
        }
        [command, source, references, id, fence, rest @ ..]
            if command == "backup" && fence == "--writers-fenced" =>
        {
            Ok(Mode::Backup {
                source: source.into(),
                references: references.into(),
                id: id.clone(),
                local: backup_options(rest)?,
            })
        }
        [command, id, digest, rest @ ..] if command == "check-backup" => Ok(Mode::InspectBackup {
            target: None,
            id: id.clone(),
            digest: digest.clone(),
            local: backup_options(rest)?,
        }),
        [command, target, id, digest, rest @ ..] if command == "restore-backup" => {
            Ok(Mode::InspectBackup {
                target: Some(target.into()),
                id: id.clone(),
                digest: digest.clone(),
                local: backup_options(rest)?,
            })
        }
        [command, source, references, manifest] if command == "plan" => Ok(Mode::Plan {
            source: source.into(),
            references: references.into(),
            manifest: manifest.into(),
        }),
        [command, target, manifest, fence]
            if command == "recover" && fence == "--writers-fenced" =>
        {
            Ok(Mode::Recover {
                target: target.into(),
                manifest: manifest.into(),
            })
        }
        [command, source, manifest, rest @ ..] if matches!(command.as_str(), "copy" | "verify") => {
            let write = command == "copy";
            let rest = if write {
                match rest.split_first() {
                    Some((fence, remaining)) if fence == "--writers-fenced" => remaining,
                    _ => bail!("copy requires --writers-fenced after fencing all writers"),
                }
            } else {
                rest
            };
            let target = match rest {
                [] => None,
                [flag, target] if flag == "--local-target" => Some(target.into()),
                _ => bail!("unknown migration arguments; use --help"),
            };
            Ok(Mode::Transfer {
                source: source.into(),
                manifest: manifest.into(),
                target,
                write,
            })
        }
        _ => bail!("unknown migration arguments; use --help"),
    }
}

async fn read_inventory(path: &PathBuf) -> Result<Vec<u8>> {
    if tokio::fs::metadata(path).await?.len() > 64 * 1024 * 1024 {
        bail!("migration inventory exceeds the 64 MiB limit");
    }
    Ok(tokio::fs::read(path).await?)
}

async fn read_json<T: serde::de::DeserializeOwned>(path: &PathBuf) -> Result<T> {
    serde_json::from_slice(&read_inventory(path).await?).context("invalid migration inventory")
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    match mode(&std::env::args().skip(1).collect::<Vec<_>>())? {
        Mode::Help => println!("{USAGE}"),
        Mode::Archive {
            organization,
            location,
            id,
            digest,
            local,
        } => {
            let report =
                archive::capture(&backup_store(local)?, &id, &digest, organization, location)
                    .await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::InspectArchive {
            organization,
            location,
            version,
            digest,
            target,
        } => {
            let report =
                archive::check_or_restore(location, organization, version, &digest, target).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::Purge {
            archives,
            source,
            intents,
            scope,
            confirmation,
        } => {
            let report = purge::review_or_apply(
                source,
                &read_inventory(&intents).await?,
                &read_inventory(&scope).await?,
                confirmation.as_deref(),
                archives,
            )
            .await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::Backup {
            source,
            references,
            id,
            local,
        } => {
            let report = backup::capture(
                source,
                read_json(&references).await?,
                &backup_store(local)?,
                &id,
            )
            .await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::InspectBackup {
            id,
            digest,
            target,
            local,
        } => {
            let report =
                backup::check_or_restore(&backup_store(local)?, &id, &digest, target).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::Plan {
            source,
            references,
            manifest,
        } => {
            let source = tokio::fs::canonicalize(source).await?;
            let parent = manifest
                .parent()
                .filter(|path| !path.as_os_str().is_empty())
                .unwrap_or_else(|| std::path::Path::new("."));
            let manifest = tokio::fs::canonicalize(parent).await?.join(
                manifest
                    .file_name()
                    .context("manifest must name a new file")?,
            );
            if manifest.starts_with(&source) {
                bail!("save the migration manifest outside the source object directory");
            }
            let references: Vec<MigrationReference> = read_json(&references).await?;
            let planned = plan_local(source, references).await?;
            let mut file = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(manifest)
                .await?;
            file.write_all(&serde_json::to_vec_pretty(&planned)?)
                .await?;
            file.sync_all().await?;
            println!(
                "Prepared {} objects and {} source references for review.",
                planned.objects.len(),
                planned.references.len()
            );
        }
        Mode::Transfer {
            source,
            manifest,
            target,
            write,
        } => {
            let manifest: MigrationManifest = read_json(&manifest).await?;
            let source = tokio::fs::canonicalize(source).await?;
            let destination = match target {
                Some(root) => {
                    if write {
                        tokio::fs::create_dir_all(&root).await?;
                    }
                    let root = tokio::fs::canonicalize(root).await?;
                    if root.starts_with(&source) || source.starts_with(&root) {
                        bail!("source and destination directories must not overlap");
                    }
                    DocumentBlobStoreConfig::Local { root }
                }
                None => api_server::config::document_migration_s3_from_env()?,
            };
            let source = DocumentBlobStoreConfig::Local { root: source };
            let report = if write {
                copy_verified(&manifest, &source, &destination).await?
            } else {
                verify(&manifest, &source).await?;
                verify(&manifest, &destination).await?
            };
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Mode::Recover { target, manifest } => {
            let manifest: MigrationManifest = read_json(&manifest).await?;
            let source = api_server::config::document_migration_s3_from_env()?;
            tokio::fs::create_dir_all(&target).await?;
            let destination = DocumentBlobStoreConfig::Local {
                root: tokio::fs::canonicalize(target).await?,
            };
            let report = copy_verified(&manifest, &source, &destination).await?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_flags_cannot_enable_copy_or_recovery() {
        let parse = |args: &[&str]| mode(&args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>());
        assert!(parse(&["archive-versions", "7", "archive", "key", "id"]).is_err());
        assert!(parse(&["check-archive", "target", "7", "archive", "key", "1", "pin"]).is_err());
        assert!(parse(&["restore-archive", "7", "archive", "key", "1", "pin"]).is_err());
        assert!(matches!(
            parse(&["restore-archive", "new", "7", "archive", "key", "1", "pin"]).unwrap(),
            Mode::InspectArchive {
                target: Some(_),
                version: 1,
                ..
            }
        ));
        assert!(matches!(
            parse(&[
                "archive-versions",
                "7",
                "archive",
                "key",
                "id",
                "pin",
                "--local-backup",
                "backup"
            ])
            .unwrap(),
            Mode::Archive { local: Some(_), .. }
        ));
        assert!(parse(&[
            "apply-purge",
            "source",
            "intents",
            "scope",
            "pin",
            "--archives",
            "archive",
            "key"
        ])
        .is_err());
        assert!(matches!(
            parse(&[
                "preview-purge",
                "source",
                "intents",
                "scope",
                "--archives",
                "archive",
                "key"
            ])
            .unwrap(),
            Mode::Purge {
                confirmation: None,
                archives: Some(_),
                ..
            }
        ));
        assert!(matches!(
            parse(&[
                "apply-purge",
                "source",
                "intents",
                "scope",
                "pin",
                "--writers-fenced",
                "--confirm-delete",
                "--archives",
                "archive",
                "key"
            ])
            .unwrap(),
            Mode::Purge {
                confirmation: Some(_),
                archives: Some(_),
                ..
            }
        ));
        assert!(parse(&["copy", "source", "manifest"]).is_err());
        assert!(parse(&["recover", "target", "manifest"]).is_err());
        assert!(parse(&[
            "apply-purge",
            "source",
            "intents",
            "scope",
            "pin",
            "--writers-fenced"
        ])
        .is_err());
        assert!(parse(&[
            "apply-purge",
            "source",
            "intents",
            "scope",
            "pin",
            "--confirm-delete"
        ])
        .is_err());
        assert!(parse(&[
            "preview-purge",
            "source",
            "intents",
            "scope",
            "pin",
            "--writers-fenced",
            "--confirm-delete"
        ])
        .is_err());
        assert!(matches!(
            parse(&["preview-purge", "source", "intents", "scope"]).unwrap(),
            Mode::Purge {
                confirmation: None,
                ..
            }
        ));
        assert!(parse(&["backup", "source", "references", "db-1"]).is_err());
        assert!(parse(&[
            "backup",
            "source",
            "references",
            "db-1",
            "--local-backup",
            "target"
        ])
        .is_err());
        assert!(parse(&["restore-backup", "target", "db-1"]).is_err());
        assert!(parse(&["check-backup", "db-1", "hash", "--local-target", "target"]).is_err());
        assert!(matches!(
            parse(&[
                "backup",
                "source",
                "references",
                "db-1",
                "--writers-fenced",
                "--local-backup",
                "target"
            ])
            .unwrap(),
            Mode::Backup { local: Some(_), .. }
        ));
        assert!(matches!(
            parse(&["check-backup", "db-1", "hash"]).unwrap(),
            Mode::InspectBackup {
                local: None,
                target: None,
                ..
            }
        ));
        assert!(matches!(
            parse(&["restore-backup", "target", "db-1", "hash"]).unwrap(),
            Mode::InspectBackup {
                target: Some(_),
                ..
            }
        ));
        assert!(parse(&["verify", "source", "manifest", "--writers-fenced"]).is_err());
        assert!(matches!(
            parse(&["verify", "source", "manifest"]).unwrap(),
            Mode::Transfer { write: false, .. }
        ));
        assert!(matches!(
            parse(&["copy", "source", "manifest", "--writers-fenced"]).unwrap(),
            Mode::Transfer { write: true, .. }
        ));
    }
}
