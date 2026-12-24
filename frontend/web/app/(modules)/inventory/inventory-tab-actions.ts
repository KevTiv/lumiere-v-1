import type { ModuleConfig } from '@lumiere/ui';
import { variantTag } from '@lumiere/erp-workflows';
import { parseRecordId } from '@lumiere/erp-shared/u64';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';

export type InventoryTab = ModuleConfig['tabs'][number];
export type ScalarId = bigint | number | string;

/** Preserve the inventory action gates for wire enums and plain state strings. */
export function rowState(
  row: { state?: unknown; status?: unknown },
  key: 'state' | 'status' = 'state',
): string {
  return variantTag(row[key]).toLowerCase();
}

/** The process command accepts one adjustment, even when the table supports bulk selection. */
export function adjustmentToProcess(rows: readonly EntityRow[]): bigint | undefined {
  const row = rows[0];
  return rows.length === 1 && row && rowState(row) === 'draft' ? parseRecordId(row.id) : undefined;
}
