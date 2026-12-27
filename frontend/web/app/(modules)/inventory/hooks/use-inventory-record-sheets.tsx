'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { Route } from 'lucide-react';
import {
  Button,
  EntityView,
  lotDetailForm,
  productDetailConfig,
  productsTableConfig,
  productStatusBadges,
  serialDetailForm,
  stockLocationDetailConfig,
  stockMovesTableConfig,
  stockQuantDetailConfig,
  stockQuantsTableConfig,
  transferDetailConfig,
  transfersTableConfig,
  transferStatusBadges,
  type EntityRecordSheetConfig,
  type EntityTableConfig,
  type EntityViewConfig,
} from '@lumiere/ui';
import { createPageContentSection } from '@lumiere/ui/lib/page-composition';
import { withInlineEdits } from '@lumiere/ui/lib/with-inline-edits';
import { getRowField, unwrapEntityValue } from '@lumiere/ui/lib/entity-row-values';
import type { EntityPermissionChecker, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { inventoryProductPrimaryLabel } from '@lumiere/stdb/read-models';
import type { StockQuant } from '@lumiere/stdb/types';
import { inlineNumberAtLeast, requiredInlineText } from '@/lib/inline-edit-params';
import { comparisonProductIds } from '@/lib/product-discount-comparison';
import { moduleBackfillEmptyHref } from '@/lib/module-backfill-navigation';
import { AskAboutRecordButton } from '../../../../components/ask-about-record-button';
import { FloorPlanAction } from '../floor-plan-action';
import {
  ProductPackagingTab,
  ProductVariantsTab,
  ProductVendorPricesTab,
} from '../product-record-read-tabs';
import { productCatalogDetail, productCatalogTable } from '../product-catalog';
import { warehouseStockDetail } from '../warehouse-workspace';
import { SerialBlockRecordAction, trackingDetailConfig } from '../tracking-record-sheet';
import type { StockFocus } from '../stock-availability-selection';
import type { transferRecordHref } from '../transfer-record';
import {
  ProductPerformancePanel,
  StockAvailabilityPanel,
} from '../lib/inventory-dynamic-panels';
import type { InventoryWorkspace } from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from './use-inventory-queries';
import type { InventoryMutationsResult } from './use-inventory-mutations';
import type { InventoryFormConfigsResult } from './use-inventory-form-configs';

export interface UseInventoryRecordSheetsOptions {
  t: TFunction;
  workspace: InventoryWorkspace;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  catalogScope: string;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  navigateToTab: (tab: string, filter?: { key: string; value: string }) => void;
  permissionsReady: boolean | undefined;
  checkPermission: EntityPermissionChecker;
  canReadBackfill: boolean;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  formConfigs: InventoryFormConfigsResult;
  openCreateProduct: () => void;
  openCreateStockQuant: () => void;
  openCreateTransfer: () => void;
  openTransferHref: (transfer: Parameters<typeof transferRecordHref>[0]) => string | undefined;
  requestDiscountComparison: ((ids: string[], companyId: string) => void) | undefined;
  setMoveQuantRow: (row: StockQuant | null) => void;
  setMoveQuantError: (error: string | null) => void;
  setWarehouseSelection: (selection: { warehouseId: string; locationId?: string } | undefined) => void;
}

export function useInventoryRecordSheets({
  t,
  workspace,
  organizationId,
  orgId,
  operatingCompanyId,
  catalogScope,
  activeTab,
  setActiveTab,
  navigateToTab,
  permissionsReady,
  checkPermission,
  canReadBackfill,
  queries,
  mutations,
  formConfigs,
  openCreateProduct,
  openCreateStockQuant,
  openCreateTransfer,
  openTransferHref,
  requestDiscountComparison,
  setMoveQuantRow,
  setMoveQuantError,
  setWarehouseSelection,
}: UseInventoryRecordSheetsOptions) {
  const {
    referenceCategories,
    stockQuantsRead,
    stockQuants,
    warehousesRead,
    locationsRead,
    locations,
    activeWarehouses,
    stockScope,
    stockMoves,
  } = queries;
  const { updateProduct, blockSerial } = mutations;
  const { vendorNameById, locationLabelById } = formConfigs;

  const canBlockSerial =
    permissionsReady !== false &&
    checkPermission('stock_production_serial', 'write').allowed;

  const serialRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    statusKey: 'state',
    detailConfig: trackingDetailConfig(serialDetailForm(t), t),
    auditTableName: 'stock_production_serial',
    actions: (record, closeRecord) => {
      const locked = unwrapEntityValue(getRowField(record, 'isLocked'));
      const serialId = parseStrictU64(getRowField(record, 'id'));
      if (!canBlockSerial || locked === true || serialId == null || serialId === 0n) return null;
      return (
        <SerialBlockRecordAction
          key={String(serialId)}
          serialId={String(serialId)}
          pending={blockSerial.isPending}
          block={blockSerial.block}
          closeRecord={closeRecord}
        />
      );
    },
  }), [t, canBlockSerial, blockSerial.block, blockSerial.isPending]);

  const lotRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    detailConfig: trackingDetailConfig(lotDetailForm(t), t),
    auditTableName: 'stock_production_lot',
  }), [t]);

  const canReadLotTrace =
    permissionsReady !== false &&
    checkPermission('serial_lot_traceability', 'read').allowed;

  const warehouseLotRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    ...lotRecordSheet,
    actions: canReadLotTrace
      ? (record, close) => {
          const lotId = parseStrictU64(getRowField(record, 'id'));
          if (!lotId) return null;
          return (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                close();
                navigateToTab('traceability-records', {
                  key: 'lotId',
                  value: String(lotId),
                });
              }}
            >
              {t('ui.stock3d.details.openLotHistory')}
            </Button>
          );
        }
      : undefined,
  }), [lotRecordSheet, canReadLotTrace, navigateToTab, t]);

  const productsEntityConfig = useMemo((): EntityViewConfig => {
    const table = productsTableConfig(t, {
      formatProductDisplayName: workspace === 'products' ? undefined : inventoryProductPrimaryLabel,
      onEmptyAction: openCreateProduct,
    });
    const base = workspace === 'warehouse' ? table : productCatalogTable(table, referenceCategories, t);
    const view = base.view as EntityTableConfig;
    return withInlineEdits(
      {
        ...base,
        view: {
          ...view,
          actions:
            (workspace === 'products' || workspace === 'inventory') && requestDiscountComparison
              ? [
                  ...(view.actions ?? []),
                  {
                    id: 'compare-discount-room',
                    label: t('aiChat.discountComparison.title', { defaultValue: 'Discount room' }),
                    requiresSelection: true,
                    selection: 'multiple',
                    permission: { resource: 'product', action: 'read' },
                    isApplicable: (rows) => comparisonProductIds(rows) !== null,
                    onClick: (rows) => {
                      const ids = comparisonProductIds(rows);
                      if (ids) requestDiscountComparison(ids, String(operatingCompanyId));
                    },
                  },
                ]
              : view.actions,
          emptyState: {
            ...view.emptyState,
            onAction: openCreateProduct,
          },
        },
      },
      {
        name: {
          kind: 'text',
          canEdit:
            workspace === 'products'
              ? () => permissionsReady !== false && checkPermission('product', 'write').allowed
              : undefined,
          save: async (row, value) => {
            const name = requiredInlineText(
              value,
              t('inventory.inlineEdit.nameRequired', { defaultValue: 'A product needs a name' }),
            );
            await updateProduct.mutateAsync({ productId: row.id as string | number, params: { name } });
          },
        },
        standardPrice: {
          kind: 'number',
          canEdit:
            workspace === 'products'
              ? () => permissionsReady !== false && checkPermission('product', 'write').allowed
              : undefined,
          save: async (row, value) => {
            const standardPrice = inlineNumberAtLeast(
              value,
              0,
              t('inventory.inlineEdit.priceInvalid', { defaultValue: 'Enter a price of 0 or more' }),
            );
            await updateProduct.mutateAsync({ productId: row.id as string | number, params: { standardPrice } });
          },
        },
        listPrice: {
          kind: 'number',
          canEdit:
            workspace === 'products'
              ? () => permissionsReady !== false && checkPermission('product', 'write').allowed
              : undefined,
          save: async (row, value) => {
            const listPrice = inlineNumberAtLeast(
              value,
              0,
              t('inventory.inlineEdit.priceInvalid', { defaultValue: 'Enter a price of 0 or more' }),
            );
            await updateProduct.mutateAsync({ productId: row.id as string | number, params: { listPrice } });
          },
        },
      },
    );
  }, [
    t,
    openCreateProduct,
    updateProduct,
    workspace,
    referenceCategories,
    checkPermission,
    permissionsReady,
    requestDiscountComparison,
    operatingCompanyId,
  ]);

  const recordedCountsHref = moduleBackfillEmptyHref('warehouse', {
    canRead: (workspace === 'warehouse' || workspace === 'inventory') && canReadBackfill,
    status: stockQuantsRead.state.status,
    nativeRowCount: stockQuants.length,
  });

  const stockEntityConfig = useMemo((): EntityViewConfig => {
    const base = stockQuantsTableConfig(t, {
      onEmptyAction: openCreateStockQuant,
    });
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        emptyState: {
          ...view.emptyState,
          onAction: openCreateStockQuant,
          relatedLink: recordedCountsHref
            ? {
                href: recordedCountsHref,
                label: t('moduleRecords.browseRecordedCounts'),
                description: t('moduleRecords.recordedCountsEmptyStockHint'),
              }
            : undefined,
        },
        actions: [
          ...(view.actions ?? []),
          {
            id: 'move-stock-quant',
            label: t('inventory.forms.newTransfer.title'),
            icon: Route,
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 &&
              Number(
                rows[0]?.availableQuantity ??
                  rows[0]?.available_quantity ??
                  rows[0]?.quantity ??
                  0,
              ) > 0,
            onClick: (rows) => {
              const selectedId = rows[0]?.id;
              const quant = stockQuants.find(
                (row) => String(row.id) === String(selectedId),
              );
              if (!quant) return;
              setMoveQuantError(null);
              setMoveQuantRow(quant);
            },
          },
        ],
      },
    };
  }, [t, openCreateStockQuant, recordedCountsHref, stockQuants, setMoveQuantError, setMoveQuantRow]);

  const transfersEntityConfig = useMemo((): EntityViewConfig => {
    const base = transfersTableConfig(t, { onEmptyAction: openCreateTransfer });
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        listViewKey: `list-filters:${workspace}:transfers:${organizationId}:${operatingCompanyId}`,
        emptyState: {
          ...view.emptyState,
          onAction: openCreateTransfer,
        },
      },
    };
  }, [t, openCreateTransfer, workspace, organizationId, operatingCompanyId]);

  // Capture a checked row only when the operator opens a shortcut. Checking
  // another row must not discard a scenario in an existing page placement.
  const checkedProduct = useRef<string | undefined>(undefined);
  const checkedStock = useRef<string | undefined>(undefined);
  const [stockFocus, setStockFocus] = useState<StockFocus>();
  const [historyProduct, setHistoryProduct] = useState<string>();

  const availability = useMemo(() => {
    const canRead = (...resources: string[]) =>
      permissionsReady === true &&
      ['product', 'uom', ...resources].every((resource) => checkPermission(resource, 'read').allowed);
    const allowed = canRead('stock_quant', 'stock_move', 'stock_picking', 'stock_location', 'warehouse');
    const salesAllowed = canRead('module:sales', 'sale_order', 'sale_order_line');
    const salesLabel = t('operationalWorkspaces.availability.salesTitle', { defaultValue: 'Sales history' });
    const label = t('operationalWorkspaces.availability.title', { defaultValue: 'Stock availability' });
    const scope = { organizationId: orgId, companyId: operatingCompanyId };
    const kind = activeTab === 'products' ? 'product' : activeTab === 'stock' ? 'stock' : undefined;
    const focus = stockFocus?.kind === kind ? stockFocus : undefined;
    const tabs = (tabKind: 'product' | 'stock') =>
      allowed
        ? [
            {
              id: 'stock-availability',
              label,
              content: (record: EntityRow) => (
                <StockAvailabilityPanel
                  key={`${catalogScope}/${record.id}`}
                  scope={scope}
                  focus={{ kind: tabKind, id: record.id }}
                />
              ),
            },
          ]
        : [];
    return {
      productSelection:
        allowed || salesAllowed
          ? (value: unknown) => {
              checkedProduct.current = (parseStrictU64(value) || undefined)?.toString();
            }
          : undefined,
      stockSelection: allowed
        ? (value: unknown) => {
            checkedStock.current = (parseStrictU64(value) || undefined)?.toString();
          }
        : undefined,
      tabs,
      sections: allowed
        ? [
            createPageContentSection({
              id: 'stock-availability',
              title: label,
              shortcut: t('operationalWorkspaces.availability.checkStock', { defaultValue: 'Check stock' }),
              onShortcut: () => {
                const id = kind === 'product' ? checkedProduct.current : checkedStock.current;
                setStockFocus(kind && id ? { kind, id } : undefined);
              },
              content: (
                <StockAvailabilityPanel
                  key={`${catalogScope}/${focus?.kind}/${focus?.id}`}
                  scope={scope}
                  focus={focus}
                />
              ),
            }),
          ]
        : [],
      salesTabs: salesAllowed
        ? [
            {
              id: 'product-sales-history',
              label: salesLabel,
              content: (record: EntityRow) => (
                <ProductPerformancePanel
                  key={`${catalogScope}/${record.id}`}
                  scope={scope}
                  productId={String(record.id)}
                />
              ),
            },
          ]
        : [],
      salesSections: salesAllowed
        ? [
            createPageContentSection({
              id: 'product-sales-history',
              title: salesLabel,
              shortcut: salesLabel,
              onShortcut: () => setHistoryProduct(checkedProduct.current),
              content: (
                <ProductPerformancePanel
                  key={`${catalogScope}/${historyProduct}`}
                  scope={scope}
                  productId={historyProduct}
                />
              ),
            }),
          ]
        : [],
    };
  }, [
    permissionsReady,
    checkPermission,
    t,
    orgId,
    operatingCompanyId,
    catalogScope,
    activeTab,
    stockFocus,
    historyProduct,
  ]);

  const productRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = productStatusBadges(t);
    return {
      titleKey: 'sheetTitle',
      wide: true,
      statusKey: 'type',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig:
        workspace === 'products' || workspace === 'inventory'
          ? productCatalogDetail(productDetailConfig(t), t)
          : productDetailConfig(t),
      auditTableName: 'product',
      actions: (record, close) => (
        <AskAboutRecordButton
          entityType="product"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="products"
          closeRecord={close}
        />
      ),
      discussion: {},
      customTabs: [
        ...availability.tabs('product'),
        ...availability.salesTabs,
        {
          id: 'variants',
          label: t('inventory.productTabs.variants.title', { defaultValue: 'Variants' }),
          content: (record) => <ProductVariantsTab orgId={orgId} record={record} />,
        },
        {
          id: 'vendor-prices',
          label: t('inventory.productTabs.vendors.title', { defaultValue: 'Vendor prices' }),
          content: (record) => (
            <ProductVendorPricesTab orgId={orgId} record={record} vendorNameById={vendorNameById} />
          ),
        },
        {
          id: 'packaging',
          label: t('inventory.productTabs.packaging.title', { defaultValue: 'Packaging' }),
          content: (record) => <ProductPackagingTab orgId={orgId} record={record} />,
        },
      ],
    };
  }, [t, orgId, vendorNameById, workspace, availability]);

  const floorPlanAction = useCallback(
    (locationId: unknown, close: () => void) => {
      if (
        workspace !== 'inventory' ||
        !permissionsReady ||
        warehousesRead.state.status !== 'ready' ||
        locationsRead.state.status !== 'ready' ||
        !['module:inventory', 'warehouse', 'stock_location', 'stock_quant'].every(
          (resource) => checkPermission(resource, 'read').allowed,
        )
      ) {
        return null;
      }
      return (
        <FloorPlanAction
          scope={stockScope}
          locationId={locationId}
          locations={locations}
          warehouses={activeWarehouses}
          onOpen={(target) => {
            close();
            setWarehouseSelection(target);
            setActiveTab('3d-view');
          }}
        />
      );
    },
    [
      workspace,
      permissionsReady,
      checkPermission,
      warehousesRead.state.status,
      locationsRead.state.status,
      stockScope,
      locations,
      activeWarehouses,
      setActiveTab,
      setWarehouseSelection,
    ],
  );

  const stockQuantRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'sheetTitle',
    detailConfig: warehouseStockDetail(stockQuantDetailConfig(t), t),
    auditTableName: 'stock_quant',
    customTabs: availability.tabs('stock'),
    actions: (record, close) => (
      <>
        {floorPlanAction(getRowField(record, 'locationId'), close)}
        <AskAboutRecordButton
          entityType="stock_quant"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="stock"
          closeRecord={close}
        />
      </>
    ),
  }), [t, availability, floorPlanAction]);

  const locationRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    detailConfig: stockLocationDetailConfig(t),
    auditTableName: 'stock_location',
    actions: (record, close) => (
      <>
        {floorPlanAction(record.id, close)}
        <AskAboutRecordButton
          entityType="stock_location"
          recordId={record.id}
          label={String(record.name ?? '')}
          activeTab="locations"
          closeRecord={close}
        />
      </>
    ),
  }), [t, floorPlanAction]);

  const transferRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = transferStatusBadges(t);
    const movesConfig = stockMovesTableConfig(t);
    const baseDetail = transferDetailConfig(t);
    const detailConfig = {
      ...baseDetail,
      sections: baseDetail.sections.map((section) =>
        section.id === 'locations'
          ? {
              ...section,
              fields: section.fields.map((field) => {
                if (field.key === 'locationId') {
                  return {
                    ...field,
                    render: (_value: unknown, record: EntityRow) => {
                      const locationId = record.locationId ?? record.location_id;
                      if (locationId == null) return '—';
                      const cached = locationLabelById.get(String(locationId));
                      if (cached != null) return cached;
                      const embedded = record.locationIdName ?? record.location_id_name;
                      return embedded != null ? String(embedded) : '(deleted)';
                    },
                  };
                }
                if (field.key === 'locationDestId') {
                  return {
                    ...field,
                    render: (_value: unknown, record: EntityRow) => {
                      const locationId = record.locationDestId ?? record.location_dest_id;
                      if (locationId == null) return '—';
                      const cached = locationLabelById.get(String(locationId));
                      if (cached != null) return cached;
                      const embedded =
                        record.locationDestIdName ?? record.location_dest_id_name;
                      return embedded != null ? String(embedded) : '(deleted)';
                    },
                  };
                }
                return field;
              }),
            }
          : section,
      ),
    };
    return {
      titleKey: 'sheetTitle',
      statusKey: 'state',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: 'stock_picking',
      actions: (record, close) => (
        <AskAboutRecordButton
          entityType="stock_picking"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="transfers"
          closeRecord={close}
        />
      ),
      discussion: {},
      openHref: openTransferHref,
      customTabs: [
        {
          id: 'moves',
          label: t('inventory.stockMoves.title'),
          content: (record) => {
            const pickingId = String(record.id ?? '');
            const moves = (stockMoves as unknown as EntityRow[]).filter(
              (move) => String(move.pickingId ?? move.picking_id) === pickingId,
            );
            return (
              <EntityView
                config={{
                  ...movesConfig,
                  title: '',
                  description: undefined,
                }}
                data={moves}
                useCard={false}
              />
            );
          },
        },
      ],
    };
  }, [t, stockMoves, locationLabelById, openTransferHref]);

  return {
    serialRecordSheet,
    lotRecordSheet,
    warehouseLotRecordSheet,
    productsEntityConfig,
    stockEntityConfig,
    transfersEntityConfig,
    availability,
    productRecordSheet,
    stockQuantRecordSheet,
    locationRecordSheet,
    transferRecordSheet,
  };
}

export type InventoryRecordSheetsResult = ReturnType<typeof useInventoryRecordSheets>;
