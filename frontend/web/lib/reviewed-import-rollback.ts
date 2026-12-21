import { parseRecordId } from "@lumiere/erp-shared/u64"
import { canRollbackImportJob, type ImportJobRow } from "@lumiere/query-hooks/hooks/import-jobs"

function sameJob(before: ImportJobRow, after: ImportJobRow | undefined) {
  return after && String(after.id) === String(before.id) &&
    (after.tableName ?? after.table_name) === (before.tableName ?? before.table_name) &&
    (after.fileName ?? after.file_name) === (before.fileName ?? before.file_name) &&
    (after.totalRows ?? after.total_rows) === (before.totalRows ?? before.total_rows) &&
    (after.importedRows ?? after.imported_rows) === (before.importedRows ?? before.imported_rows) &&
    (after.errorRows ?? after.error_rows) === (before.errorRows ?? before.error_rows) &&
    after.metadata === before.metadata
}

/** Re-read the exact scoped job on both sides of the native compensation.
 * A lost response is resolved by readback, never by repeating the mutation. */
export async function rollbackReviewedImport(
  reviewed: ImportJobRow,
  refresh: () => Promise<{ data?: ImportJobRow[]; isError: boolean }>,
  rollback: (id: bigint) => Promise<void>,
  current: () => boolean,
) {
  const id = parseRecordId(reviewed.id)
  const read = async () => {
    const snapshot = await refresh()
    if (!current() || snapshot.isError || snapshot.data?.length !== 1) return
    return snapshot.data[0]
  }
  const before = await read()
  if (!id || !sameJob(reviewed, before) || before?.status !== reviewed.status || !canRollbackImportJob(before)) {
    throw new Error("The import changed or is no longer eligible. Review its current status before requesting rollback again.")
  }
  let failure: unknown
  try { await rollback(id) } catch (error) { failure = error }
  const after = await read()
  if (!sameJob(reviewed, after) || after?.status !== "rolled_back") {
    throw failure ?? new Error("Rollback could not be verified. Check this import job before trying again.")
  }
}
