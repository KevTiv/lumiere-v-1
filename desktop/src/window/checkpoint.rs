//! Scope-bound, atomic storage for commands whose effects require readback.

use std::{
    fs::{self, File},
    io::{self, Read, Write},
    marker::PhantomData,
    path::PathBuf,
};

use lumiere_desktop_client::SessionSnapshot;
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 32 * 1024;

#[derive(Clone)]
pub(super) struct CheckpointStore<T> {
    path: PathBuf,
    value: PhantomData<fn() -> T>,
}

impl<T: Serialize + DeserializeOwned> CheckpointStore<T> {
    pub(super) fn for_company(
        collection: &'static str,
        environment: &str,
        session: &SessionSnapshot,
    ) -> Result<Self, String> {
        let directory = dirs::data_local_dir()
            .ok_or("The local application data directory is unavailable.")?
            .join("lumiere")
            .join(collection);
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
            value: PhantomData,
        })
    }

    pub(super) fn load(&self) -> Result<Option<T>, String> {
        self.read()
            .map_err(|_| "The saved action could not be opened.".into())
    }

    pub(super) fn begin(&self, value: &T) -> Result<(), String> {
        let result = (|| {
            let _lock = self.lock()?;
            self.write(value, false)
        })();
        result.map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                "A saved action for this company already needs a status check.".into()
            } else {
                "The pending action could not be saved locally.".into()
            }
        })
    }

    pub(super) fn replace(&self, expected: &T, value: &T) -> Result<(), String> {
        let _lock = self.lock().map_err(|_| "The saved action is in use.")?;
        if !self.matches(expected)? {
            return Err(
                "The saved action changed before the new checkpoint could be recorded.".into(),
            );
        }
        self.write(value, true)
            .map_err(|_| "The saved action could not be updated.".into())
    }

    pub(super) fn clear(&self, expected: &T) -> Result<(), String> {
        let _lock = self.lock().map_err(|_| "The saved action is in use.")?;
        if self.matches(expected)? {
            fs::remove_file(&self.path)
                .and_then(|_| self.sync_directory())
                .map_err(|_| "The saved action could not be removed.")?;
        }
        Ok(())
    }

    fn matches(&self, expected: &T) -> Result<bool, String> {
        let Some(actual) = self.load()? else {
            return Ok(false);
        };
        let encode =
            |value| serde_json::to_value(value).map_err(|_| "The saved action could not be read.");
        Ok(encode(&actual)? == encode(expected)?)
    }

    fn read(&self) -> io::Result<Option<T>> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(io::Error::other("saved action exceeds storage limit"));
        }
        Ok(Some(serde_json::from_slice(&bytes)?))
    }

    fn directory(&self) -> io::Result<&std::path::Path> {
        self.path
            .parent()
            .ok_or_else(|| io::Error::other("missing checkpoint directory"))
    }

    fn lock(&self) -> io::Result<File> {
        fs::create_dir_all(self.directory()?)?;
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))?;
        file.lock()?;
        Ok(file)
    }

    fn write(&self, value: &T, replace: bool) -> io::Result<()> {
        let bytes = serde_json::to_vec(value)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(io::Error::other("saved action exceeds storage limit"));
        }
        let directory = self.directory()?;
        let mut file = NamedTempFile::new_in(directory)?;
        file.write_all(&bytes)?;
        file.as_file().sync_all()?;
        if replace {
            file.persist(&self.path)?;
        } else {
            file.persist_noclobber(&self.path)?;
        }
        self.sync_directory()
    }

    fn sync_directory(&self) -> io::Result<()> {
        #[cfg(unix)]
        File::open(self.directory()?)?.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_checkpoint_and_updates_only_the_matching_action() {
        let dir = tempfile::tempdir().unwrap();
        let store = CheckpointStore {
            path: dir.path().join("checkpoint.json"),
            value: PhantomData::<fn() -> String>,
        };
        let first = "first".to_owned();
        let completed = "completed".to_owned();

        store.begin(&first).unwrap();
        assert!(store.begin(&completed).is_err());
        assert!(store.replace(&completed, &first).is_err());
        store.replace(&first, &completed).unwrap();
        store.clear(&first).unwrap();
        assert_eq!(store.load().unwrap(), Some(completed.clone()));
        store.clear(&completed).unwrap();
        assert_eq!(store.load().unwrap(), None);
    }
}
