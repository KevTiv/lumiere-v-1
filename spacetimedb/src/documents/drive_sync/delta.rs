//! Preconditions for a single staged file. Provider cursors and credentials stay
//! outside document metadata. The caller must resolve and authorize the link first.

use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Delta {
    Bind {},
    Replace {
        document_id: String,
        version_id: String,
        base_etag: String,
        base_name: String,
    },
}

pub(super) struct Current<'a> {
    pub document_id: u64,
    pub version_id: Option<u64>,
    pub name: &'a str,
    pub etag: Option<&'a str>,
    pub metadata: Option<&'a str>,
}

fn delta(metadata: Option<&str>) -> Result<Option<Delta>, String> {
    let Some(raw) = metadata else { return Ok(None) };
    // Older unversioned imports may carry a free-text note.
    if !raw.trim_start().starts_with('{') {
        return Ok(None);
    }
    let mut object: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "Invalid drive metadata")?;
    object
        .get_mut("driveDelta")
        .map(|value| serde_json::from_value(value.take()).map_err(|_| "Invalid drive delta".into()))
        .transpose()
}

fn graph_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'!' | b'-' | b'_'))
}

/// A guarded update cannot create a missing binding or overwrite another pull.
/// A retry of an accepted ETag may arrive after the local version advanced.
/// The reducer separately checks that the bytes still match on this path.
pub(super) fn check(
    provider: &str,
    external_id: &str,
    company_id: Option<u64>,
    etag: Option<&str>,
    metadata: Option<&str>,
    current: Option<Current<'_>>,
) -> Result<(), String> {
    let Some(change) = delta(metadata)? else {
        if provider == "onedrive" || delta(current.and_then(|row| row.metadata))?.is_some() {
            return Err("This file requires a drive delta".into());
        }
        return Ok(());
    };
    if company_id.is_none() || etag.is_none() {
        return Err("A drive delta requires a company and remote revision".into());
    }
    if matches!(provider, "onedrive" | "sharepoint")
        && !external_id
            .split_once('/')
            .is_some_and(|(drive, item)| graph_id(drive) && graph_id(item))
    {
        return Err("Microsoft files require a drive ID and item ID".into());
    }
    if let Some(row) = &current {
        if row.etag == etag {
            return if delta(row.metadata)?.as_ref() == Some(&change) {
                Ok(())
            } else {
                Err("Drive revision already accepted with different preconditions".into())
            };
        }
    }
    match (change, current) {
        (Delta::Bind {}, None) => Ok(()),
        (
            Delta::Replace {
                document_id,
                version_id,
                base_etag,
                base_name,
            },
            Some(row),
        ) if document_id == row.document_id.to_string()
            && row.etag == Some(base_etag.as_str())
            && row
                .version_id
                .is_some_and(|id| version_id == id.to_string())
            && base_name == row.name =>
        {
            Ok(())
        }
        _ => Err("Drive binding or document changed. Refresh before applying the delta".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BIND: &str = r#"{"driveDelta":{"op":"bind"}}"#;
    const UPDATE: &str = r#"{"driveDelta":{"op":"replace","documentId":"7","versionId":"9","baseEtag":"v1","baseName":"Sales"}}"#;

    fn current() -> Current<'static> {
        Current {
            document_id: 7,
            version_id: Some(9),
            name: "Sales",
            etag: Some("v1"),
            metadata: Some(BIND),
        }
    }

    #[test]
    fn accepts_only_the_observed_local_and_remote_revision_or_an_exact_retry() {
        for provider in ["google_drive", "onedrive", "sharepoint"] {
            let apply = |row| {
                check(
                    provider,
                    "b!drive/item",
                    Some(3),
                    Some("v2"),
                    Some(UPDATE),
                    row,
                )
            };
            assert!(apply(Some(current())).is_ok());
            assert!(apply(None).is_err());
            for stale in [
                Current {
                    document_id: 6,
                    ..current()
                },
                Current {
                    version_id: Some(10),
                    ..current()
                },
                Current {
                    name: "Local edit",
                    ..current()
                },
                Current {
                    etag: Some("v3"),
                    ..current()
                },
                Current {
                    etag: Some("v2"),
                    ..current()
                },
            ] {
                assert!(apply(Some(stale)).is_err());
            }
            assert!(apply(Some(Current {
                etag: Some("v2"),
                version_id: Some(10),
                metadata: Some(UPDATE),
                ..current()
            }))
            .is_ok());
        }
    }

    #[test]
    fn cannot_bind_an_unscoped_item_or_bypass_an_existing_guard() {
        for provider in ["onedrive", "sharepoint"] {
            for id in ["item", "drive/", "/item", "../item", "a/b/c"] {
                assert!(check(provider, id, Some(3), Some("v1"), Some(BIND), None).is_err());
            }
        }
        for metadata in [None, Some("{}"), Some(BIND), Some(r#"{"driveDelta":null}"#)] {
            assert!(check(
                "google_drive",
                "file",
                Some(3),
                Some("v2"),
                metadata,
                Some(current())
            )
            .is_err());
        }
        assert!(check("onedrive", "a/b", Some(3), Some("v1"), None, None).is_err());
        assert!(check("onedrive", "a/b", None, Some("v1"), Some(BIND), None).is_err());
        assert!(check("onedrive", "a/b", Some(3), None, Some(BIND), None).is_err());
    }
}
