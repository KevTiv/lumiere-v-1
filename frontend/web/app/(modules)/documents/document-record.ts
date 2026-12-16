import { recordPageHref } from '@/lib/record-page-href';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';

export { formatFileSize } from '@lumiere/ui/lib/file-kind';

type Row = Record<string, unknown>;

/** The recycle bin projection may omit isDeleted. Keep mutations blocked while the two lists refresh. */
export function documentPageRecord(active: readonly Row[], deleted: readonly Row[], id: string): Row | undefined {
  const recycled = deleted.find((row) => String(row.id) === id);
  return recycled ? { ...recycled, isDeleted: true } : active.find((row) => String(row.id) === id);
}

/** Where a document's page lives. */
export function documentRecordHref(document: Row): string | undefined {
  return document.id == null ? undefined : `/documents/${String(document.id)}`;
}

/** The page of the record a document is attached to, when that record has one. */
export function linkedRecordHref(document: Row): string | undefined {
  return recordPageHref(document.resModel ?? document.res_model, document.resId ?? document.res_id);
}

/** `move_document` uses an explicit null destination for root; missing choices are refused. */
export function moveDocumentParams(folderValue: unknown): { folderId: string | null } | null {
  if (folderValue === '__root__') return { folderId: null };
  const folderId = String(folderValue ?? '').trim();
  return parseStrictU64(folderId) ? { folderId } : null;
}

/** Trimmed legal-hold reason, or null when blank (the reducer requires one). */
export function legalHoldReason(value: unknown): string | null {
  const reason = String(value ?? '').trim();
  return reason || null;
}

/** The legal hold query rejects ambiguous active holds before they reach this selector. */
export function activeLegalHold(holds: readonly Row[], documentId: unknown): Row | undefined {
  const wanted = String(documentId ?? '');
  return holds.find((hold) => (hold.isActive ?? hold.is_active) === true && String(hold.documentId ?? hold.document_id ?? '') === wanted);
}

/** Rows (signature requests, external refs, ...) belonging to one document, newest id first. */
export function rowsForDocument(rows: readonly Row[], documentId: unknown): Row[] {
  const wanted = String(documentId ?? '');
  return rows
    .filter((row) => String(row.documentId ?? row.document_id ?? '') === wanted)
    .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0));
}

/** Number of signers in a `signers_json` payload; never exposes who they are. 0 when absent or unparsable. */
export function signerCount(signersJson: unknown): number {
  if (typeof signersJson !== 'string' || !signersJson.trim()) return 0;
  try {
    const parsed: unknown = JSON.parse(signersJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

/** Signature request rows reduced to the non-personal columns shown on the document page. */
export function signatureRequestRows(rows: readonly Row[]): Row[] {
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    provider: row.provider,
    requestedAt: row.requestedAt ?? row.requested_at,
    completedAt: row.completedAt ?? row.completed_at,
    signerCount: signerCount(row.signersJson ?? row.signers_json),
  }));
}

/** External reference rows reduced to the columns the row actually carries. */
export function externalRefRows(rows: readonly Row[]): Row[] {
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    externalId: row.externalId ?? row.external_id,
    lastDirection: row.lastDirection ?? row.last_direction,
    lastSyncAt: row.lastSyncAt ?? row.last_sync_at,
  }));
}

/** Only link a recorded pair when both exact revisions are presently visible on this file. */
export function documentHistoryComparison(
  documentId: string,
  entry: { changedResource: string; changedRecordId: string },
  change: { field: string; before: string | null; after: string | null },
  versions: readonly Row[],
) {
  if (!['document', 'documents'].includes(entry.changedResource) || entry.changedRecordId !== documentId ||
      change.field !== 'current_version_id' || !change.before || !change.after || change.before === change.after) return null;
  const visible = (id: string) => !!parseStrictU64(id) && versions.filter((row) =>
    String(row.documentId ?? row.document_id) === documentId && String(row.id) === id).length === 1;
  if (!visible(change.before) || !visible(change.after)) return null;
  return { beforeVersionId: change.before, afterVersionId: change.after };
}
