//! Durable checkpoint written before dispatching an expense operation.

use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::PathBuf,
};

use lumiere_desktop_client::{SessionSnapshot, expenses::ExpenseCheckpoint};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

const MAX_CHECKPOINT_BYTES: u64 = 32 * 1024;

#[derive(Clone)]
pub(super) struct ExpenseDraftStore {
    path: PathBuf,
}

impl ExpenseDraftStore {
    pub(super) fn for_company(
        environment: &str,
        session: &SessionSnapshot,
    ) -> Result<Self, String> {
        let directory = dirs::data_local_dir()
            .ok_or("The local application data directory is unavailable.")?
            .join("lumiere")
            .join("expense-checkpoints-v1");
        let company = session
            .active_company_id
            .ok_or("Choose a company to continue.")?;
        let key = format!(
            "{environment}|{}|{}|{company}",
            session.identity_hex, session.organization_id
        );
        let name = format!("{:x}.json", Sha256::digest(key.as_bytes()));
        Ok(Self {
            path: directory.join(name),
        })
    }

    pub(super) fn load(&self) -> Result<Option<ExpenseCheckpoint>, String> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("The saved expense could not be opened.".into()),
        };
        let mut bytes = Vec::new();
        file.take(MAX_CHECKPOINT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "The saved expense could not be read.")?;
        if bytes.len() as u64 > MAX_CHECKPOINT_BYTES {
            return Err("The saved expense could not be read.".into());
        }
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "The saved expense checkpoint is invalid.".into())
    }

    pub(super) fn begin(&self, checkpoint: &ExpenseCheckpoint) -> Result<(), String> {
        self.write_new(checkpoint).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                "An expense for this company already needs a status check.".into()
            } else {
                "The expense could not be saved locally. Submit again once local storage is available."
                    .into()
            }
        })
    }

    fn write_new(&self, checkpoint: &ExpenseCheckpoint) -> io::Result<()> {
        let directory = self
            .path
            .parent()
            .ok_or_else(|| io::Error::other("missing checkpoint directory"))?;
        let _lock = self.lock(directory)?;
        let mut file = NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut file, checkpoint)?;
        file.flush()?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&self.path)?;
        #[cfg(unix)]
        File::open(directory)?.sync_all()?;
        Ok(())
    }

    fn lock(&self, directory: &std::path::Path) -> io::Result<File> {
        fs::create_dir_all(directory)?;
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))?;
        file.lock()?;
        Ok(file)
    }

    pub(super) fn clear(&self, expected: &ExpenseCheckpoint) -> Result<(), String> {
        let directory = self
            .path
            .parent()
            .ok_or("The expense checkpoint has no storage directory.")?;
        let _lock = self
            .lock(directory)
            .map_err(|_| "The local expense checkpoint is in use.")?;
        let Some(saved) = self.load()? else {
            return Ok(());
        };
        let encode = |checkpoint| {
            serde_json::to_value(checkpoint).map_err(|_| "The saved expense could not be read.")
        };
        if encode(&saved)? != encode(expected)? {
            return Ok(());
        }
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("The local expense checkpoint could not be removed.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn checkpoint(request_id: &str) -> ExpenseCheckpoint {
        serde_json::from_value(json!({
            "input": {
                "request_id": request_id, "employee_id": 1, "pricelist_id": 2,
                "name": "Sample expense", "date": "2026-12-06",
                "unit_amount": "27.50", "quantity": "1"
            },
            "actor_identity": "0123456789abcdef".repeat(4),
            "organization_id": 3, "company_id": 4, "currency_id": 5
        }))
        .unwrap()
    }

    #[test]
    fn a_restart_recovers_the_original_checkpoint_without_replacing_it() {
        let directory = tempfile::tempdir().unwrap();
        let store = ExpenseDraftStore {
            path: directory.path().join("checkpoint.json"),
        };
        let original = checkpoint("original");
        let later = checkpoint("later");

        store.begin(&original).unwrap();
        let reopened = ExpenseDraftStore {
            path: store.path.clone(),
        };
        assert!(reopened.begin(&later).is_err());
        assert_eq!(
            serde_json::to_value(reopened.load().unwrap().unwrap()).unwrap(),
            serde_json::to_value(&original).unwrap(),
        );
        reopened.clear(&original).unwrap();
        reopened.begin(&later).unwrap();
        store.clear(&original).unwrap();
        assert_eq!(
            serde_json::to_value(store.load().unwrap().unwrap()).unwrap(),
            serde_json::to_value(later).unwrap(),
        );
    }
}
