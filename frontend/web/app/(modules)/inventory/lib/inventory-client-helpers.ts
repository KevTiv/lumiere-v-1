import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { FormConfig, FormField } from '@lumiere/ui';
import type { Product, Uom } from '@lumiere/stdb/types';
import type { ProductPricelist } from '@lumiere/query-hooks/hooks/sales';
import {
  recordOptions as linkedRecordOptions,
  withLinkedPickers,
} from '@/lib/linked-options';
import type { StockDraft } from '../whatsapp-stock';

export type InventoryWorkspace = 'inventory' | 'products' | 'warehouse';

export type InventoryCsvImportKind =
  | 'uomCategory'
  | 'uom'
  | 'productCategory'
  | 'product'
  | 'productVariant'
  | 'warehouse'
  | 'stockLocation'
  | 'stockQuant'
  | 'lot';

export interface QuickActionFormState {
  form: FormConfig;
  action: string;
  history?: StockDraft;
}

export interface InventoryClientProps {
  /** Bounded workspaces reuse Inventory's existing commands, forms and dialogs. */
  workspace?: InventoryWorkspace;
  initialProducts?: Product[];
  initialPricelists?: ProductPricelist[];
  initialUoms?: Uom[];
  organizationId?: number;
}

export type InventoryClientLoadedProps = Omit<
  InventoryClientProps,
  'organizationId'
> & {
  organizationId: number;
  operatingCompanyId: bigint;
};

export const INVENTORY_OPERATIONAL_LISTS = new Set([
  'stock',
  'transfers',
  'stock-moves',
  'lots',
  'serials',
  'cycle-counts',
  'quality',
  'replenishment',
]);

export const NO_REFERENCE_ROWS: readonly EntityRow[] = [];

export const INVENTORY_ACTION_TABS = {
  createProduct: 'products',
  createTransfer: 'transfers',
  createStockPicking: 'transfers',
  createStockLocation: 'locations',
  createWarehouse: 'warehouses',
  createQualityCheck: 'quality',
  createAdjustment: 'adjustments',
  createInventoryAdjustment: 'adjustments',
  createQualityAlert: 'quality-alerts',
  createReplenishmentRule: 'replenishment',
  createPickingWave: 'picking-waves',
  createProductCategory: 'product-categories',
  createBarcodeRule: 'barcode-rules',
  createAdjustmentReason: 'adjustment-reasons',
  createTraceabilityRecord: 'traceability-records',
  createTraceabilityReport: 'traceability-reports',
  createStockQuant: 'stock',
  createWarehouse3dZone: '3d-view',
} as const;

export const INVENTORY_CSV_TABS = {
  productCategory: 'product-categories',
  product: 'products',
  productVariant: 'products',
  warehouse: 'warehouses',
  stockLocation: 'locations',
  stockQuant: 'stock',
  lot: 'lots',
} as const;

export const INVENTORY_CSV_TABLE_NAMES: Record<InventoryCsvImportKind, string> = {
  uomCategory: 'uom_category',
  uom: 'uom',
  productCategory: 'product_category',
  product: 'product',
  productVariant: 'product_variant',
  warehouse: 'warehouse',
  stockLocation: 'stock_location',
  stockQuant: 'stock_quant',
  lot: 'stock_production_lot',
};

/** Swaps number fields that ask for a record id for searchable pickers (via `withLinkedPickers`). */
export function recordPickerFields(
  fields: FormField[],
  options: Record<string, ReturnType<typeof linkedRecordOptions>>,
): FormField[] {
  const picked = withLinkedPickers(
    { id: 'record-picker', title: '', sections: [{ id: 'main', fields }] } as FormConfig,
    options,
  );
  return picked.sections[0].fields;
}

export function runPickingWorkflowActionForRows(
  action: {
    execute(
      recordId: string,
      context?: { navigateToNext?: boolean },
    ): Promise<unknown>;
  },
  rows: ReadonlyArray<{ id?: unknown }>,
): void {
  const navigateToNext = rows.length === 1;
  for (const row of rows) {
    if (row.id == null) continue;
    action
      .execute(String(row.id), { navigateToNext })
      .catch(() => undefined);
  }
}
