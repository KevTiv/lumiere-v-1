//! Durable expense and receipt operation metadata. The picked file stays in memory.

use lumiere_desktop_client::{SessionSnapshot, expenses::ExpenseCheckpoint};

use super::checkpoint::CheckpointStore;

pub(super) type ExpenseDraftStore = CheckpointStore<ExpenseCheckpoint>;

pub(super) fn expense_draft_store(
    environment: &str,
    session: &SessionSnapshot,
) -> Result<ExpenseDraftStore, String> {
    CheckpointStore::for_company("expense-checkpoints-v1", environment, session)
}
