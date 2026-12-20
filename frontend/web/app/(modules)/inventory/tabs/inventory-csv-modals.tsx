'use client';

import type { TFunction } from 'i18next';
import {
  CsvImportModal,
  ImportAssistantWizard,
  type FormConfig,
} from '@lumiere/ui';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import { numericFormId } from '@lumiere/erp-shared/u64';
import {
  INVENTORY_CSV_TABLE_NAMES,
  type InventoryCsvImportKind,
} from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';

export interface InventoryCsvModalsProps {
  t: TFunction;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  csvKind: InventoryCsvImportKind | null;
  setCsvKind: (kind: InventoryCsvImportKind | null) => void;
  csvFormConfig: FormConfig | null;
  csvSourceState: ModuleDataState | undefined;
  isFormMutationPending: boolean;
  pricelists: InventoryQueriesResult['pricelists'];
  csvImports: InventoryMutationsResult['csvImports'];
}

export function InventoryCsvModals({
  t,
  organizationId,
  orgId,
  operatingCompanyId,
  csvKind,
  setCsvKind,
  csvFormConfig,
  csvSourceState,
  isFormMutationPending,
  pricelists,
  csvImports,
}: InventoryCsvModalsProps) {
  return (
    <>
      {csvKind === 'product' ? (
        <ImportAssistantWizard
          sourceState={csvSourceState}
          key="product-assistant"
          open
          organizationId={organizationId}
          onOpenChange={(open) => !open && setCsvKind(null)}
          targetEntity="product"
          title={t('inventory.csvImport.productsTitle')}
          isImportPending={csvImports.importProduct.isPending}
          onImport={async (csvData) => {
            const pl = pricelists.find(
              (p) => p.currencyId != null && String(p.currencyId).trim() !== '',
            );
            if (pl == null || pl.currencyId == null) {
              throw new Error(t('inventory.csvImport.noPricelistCurrency'));
            }
            await csvImports.importProduct.mutateAsync({
              csvData,
              currencyId: numericFormId(pl.currencyId),
            });
          }}
        />
      ) : null}
      {csvKind && csvKind !== 'product' && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={INVENTORY_CSV_TABLE_NAMES[csvKind]}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === 'uomCategory')
              await csvImports.importUomCategory.mutateAsync(text);
            else if (csvKind === 'uom')
              await csvImports.importUom.mutateAsync(text);
            else if (csvKind === 'productCategory')
              await csvImports.importProductCategory.mutateAsync(text);
            else if (csvKind === 'productVariant')
              await csvImports.importProductVariant.mutateAsync(text);
            else if (csvKind === 'warehouse')
              await csvImports.importWarehouse.mutateAsync(text);
            else if (csvKind === 'stockLocation')
              await csvImports.importStockLocation.mutateAsync(text);
            else if (csvKind === 'stockQuant')
              await csvImports.importStockQuant.mutateAsync(text);
            else if (csvKind === 'lot')
              await csvImports.importLot.mutateAsync(text);
          }}
        />
      ) : null}
    </>
  );
}
