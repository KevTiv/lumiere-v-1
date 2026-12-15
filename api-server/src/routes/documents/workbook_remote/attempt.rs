//! The database transaction can roll back after Drive has committed the media PUT.
//! Keep a private conditional-write intent so a retry can identify its own output.
use super::{changed, drive::WriteIntent, Book};
use crate::{
    document_blob_store::{self as blobs, DocumentBlobStoreConfig},
    error::ApiError,
};

pub(super) struct Attempt<'a> {
    store: &'a DocumentBlobStoreConfig,
    prefix: String,
    proof: Vec<u8>,
}
impl<'a> Attempt<'a> {
    pub fn for_review(
        store: &'a DocumentBlobStoreConfig,
        book: &Book,
        id: &str,
        actor: &str,
        etag: &str,
        source: &str,
        output: &str,
    ) -> Result<Self, ApiError> {
        let prefix = format!("org-{}/workbook-drive-intents/{id}", book.org);
        let proof = serde_json::to_vec(&(
            book.org.as_str(),
            book.company.as_str(),
            book.id.as_str(),
            id,
            actor,
            etag,
            source,
            output,
        ))
        .map_err(ApiError::internal)?;
        Ok(Self {
            store,
            prefix,
            proof,
        })
    }
}
impl WriteIntent for Attempt<'_> {
    async fn pending(&self) -> Result<bool, ApiError> {
        if blobs::read(self.store, &format!("{}.bin", self.prefix), 4096)
            .await?
            .is_some()
        {
            return Err(changed());
        }
        let prior = blobs::read(self.store, &format!("{}.meta.json", self.prefix), 4096).await?;
        match prior {
            None => Ok(false),
            Some(value) if value == self.proof => Ok(true),
            Some(_) => Err(changed()),
        }
    }
    async fn start(&self) -> Result<(), ApiError> {
        blobs::put_immutable(
            self.store,
            &format!("{}.meta.json", self.prefix),
            &self.proof,
            "application/json",
        )
        .await
    }
    async fn reject(&self) -> Result<(), ApiError> {
        blobs::put_immutable(
            self.store,
            &format!("{}.bin", self.prefix),
            b"rejected",
            "application/octet-stream",
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[tokio::test]
    async fn private_marker_requires_exact_scope_and_preserves_a_known_rejection() {
        let root =
            std::env::temp_dir().join(format!("drive-intent-test-{:032x}", rand::random::<u128>()));
        let store = DocumentBlobStoreConfig::Local { root: root.clone() };
        let book = Book {
            org: "42".into(),
            company: "11".into(),
            id: "a".repeat(32),
            revision: 1,
            value: Value::Null,
        };
        let id = "b".repeat(32);
        let attempt =
            Attempt::for_review(&store, &book, &id, "operator", "etag-1", "source", "output")
                .unwrap();
        assert!(!attempt.pending().await.unwrap());
        attempt.start().await.unwrap();
        assert!(attempt.pending().await.unwrap());
        let other = Attempt::for_review(
            &store,
            &book,
            &id,
            "other operator",
            "etag-1",
            "source",
            "output",
        )
        .unwrap();
        assert!(other.pending().await.is_err());
        attempt.reject().await.unwrap();
        assert!(attempt.pending().await.is_err());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
}
