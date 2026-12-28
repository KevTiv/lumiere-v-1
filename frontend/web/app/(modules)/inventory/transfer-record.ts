import { validRecordListRoute } from '../../../lib/record-list-route';
import { moduleTabHref, stockTransferRecordPageHref } from '@lumiere/erp-shared/record-links';

/** Return to the transfer list the record was opened from, else to all transfers. */
export function transferListHref(returnTo: string | null = null) {
  const transfersHref = moduleTabHref('inventory', 'transfers');
  return validRecordListRoute(returnTo, transfersHref) ?? transfersHref;
}

/** Where a stock transfer's page lives. */
export function transferRecordHref(transfer: Record<string, unknown>): string | undefined {
  return transfer.id == null ? undefined : stockTransferRecordPageHref(String(transfer.id));
}

/**
 * The backorders a transfer spawned when it was validated in part: pickings that point back at it
 * through `backorderId`, plus any ids the transfer lists in `backorderIds`.
 */
export function transferBackorders(
  transfer: Record<string, unknown>,
  pickings: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const id = transfer.id == null ? undefined : String(transfer.id);
  if (id === undefined) return [];
  const listed = new Set(
    (Array.isArray(transfer.backorderIds ?? transfer.backorder_ids) ? ((transfer.backorderIds ?? transfer.backorder_ids) as unknown[]) : []).map(
      (value) => String(value),
    ),
  );
  return pickings.filter((picking) => {
    const pickingId = String(picking.id);
    if (pickingId === id) return false;
    const parent = picking.backorderId ?? picking.backorder_id;
    return (parent != null && String(parent) === id) || listed.has(pickingId);
  });
}
