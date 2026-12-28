'use client';

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { recordOptions } from '@lumiere/ui';
import { inventoryProductPrimaryLabel } from '@lumiere/stdb/read-models';
import {
  pricelistRowsToSelectOptions,
  currencyOptionsFromRows,
  pickingTypeOptionsFromTransfers,
  locationOptionsFromQuantsAndTransfers,
  productRowsToSelectOptions,
  productCategoryRowsToSelectOptions,
  productTemplateRowsToSelectOptions,
  uomRowsToSelectOptions,
  contactRowsToVendorSelectOptions,
  documentRowsToSelectOptions,
  stockSerialRowsToSelectOptions,
  stockLotRowsToSelectOptions,
  stockMoveRowsToSelectOptions,
} from '@/lib/form-lookup';
import type { InventoryQueriesResult } from './use-inventory-queries';

export function useInventoryLookupOptions(
  t: TFunction,
  queries: InventoryQueriesResult,
) {
  const {
    products,
    productCategories,
    uoms,
    stockInventories,
    iotDevices,
    stockQuants,
    transfers,
    warehouses,
    locations,
    lots,
    serials,
    qualityTeams,
    stockMoves,
    barcodeRules,
    orgUsers,
    pricelists,
    currencyRows,
    contacts,
    erpDocuments,
    setup,
  } = queries;

  const pricelistFieldOptions = useMemo(() => {
    const fromApi = pricelistRowsToSelectOptions(pricelists);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noPricelists'), disabled: true }];
  }, [pricelists, t]);

  const categoryFieldOptions = useMemo(() => {
    const fromApi = productCategoryRowsToSelectOptions(productCategories);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noCategories'), disabled: true }];
  }, [productCategories, t]);

  const uomFieldOptions = useMemo(() => {
    const fromApi = uomRowsToSelectOptions(uoms);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t]);

  const uomPoFieldOptions = useMemo(() => {
    const base = uomRowsToSelectOptions(uoms);
    if (base.length === 0) {
      return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
    }
    return [
      { value: '', label: t('inventory.forms.newProduct.fields.uomPoSameAsSales') },
      ...base,
    ];
  }, [uoms, t]);

  const productSelectOptions = useMemo(() => {
    const fromApi = productRowsToSelectOptions(products);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noProducts'), disabled: true }];
  }, [products, t]);

  const productTemplateSelectOptions = useMemo(
    () => productTemplateRowsToSelectOptions(products as unknown as EntityRow[]),
    [products],
  );

  const vendorSelectOptions = useMemo(() => {
    const fromApi = contactRowsToVendorSelectOptions(contacts as unknown as EntityRow[]);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noVendors'), disabled: true }];
  }, [contacts, t]);

  const vendorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts as unknown as EntityRow[]) {
      const name = String(contact.displayName ?? contact.name ?? '').trim();
      if (contact.id != null && name) map.set(String(contact.id), name);
    }
    return map;
  }, [contacts]);

  const documentSelectOptions = useMemo(
    () => documentRowsToSelectOptions(erpDocuments as unknown as EntityRow[]),
    [erpDocuments],
  );

  const serialSelectOptions = useMemo(
    () => stockSerialRowsToSelectOptions(serials as unknown as EntityRow[]),
    [serials],
  );

  const lotSelectOptions = useMemo(
    () => stockLotRowsToSelectOptions(lots as unknown as EntityRow[]),
    [lots],
  );

  const stockMoveSelectOptions = useMemo(
    () => stockMoveRowsToSelectOptions(stockMoves as unknown as EntityRow[]),
    [stockMoves],
  );

  const transferFieldOptions = useMemo(() => {
    const picking = pickingTypeOptionsFromTransfers(transfers, warehouses);
    const locs = locationOptionsFromQuantsAndTransfers(stockQuants, transfers, locations);
    const emptyPicking =
      picking.length > 0
        ? picking
        : [{ value: '', label: t('common.lookup.noStockMoves'), disabled: true }];
    const emptyLocs =
      locs.length > 0
        ? locs
        : [
            {
              value: '',
              label: t('inventory.forms.newTransfer.fields.noLocations', {
                defaultValue: 'No locations yet — create a location first',
              }),
              disabled: true,
            },
          ];
    return { picking, locs, emptyPicking, emptyLocs };
  }, [transfers, warehouses, stockQuants, locations, t]);

  const adjustmentFieldOptions = useMemo(() => {
    const prod = productRowsToSelectOptions(products);
    const locs = locationOptionsFromQuantsAndTransfers(stockQuants, transfers, locations);
    return {
      product:
        prod.length > 0
          ? prod
          : [{ value: '', label: t('common.lookup.noProducts'), disabled: true }],
      location:
        locs.length > 0
          ? locs
          : [
              {
                value: '',
                label: t('inventory.forms.newTransfer.fields.noLocations', {
                  defaultValue: 'No locations yet — create a location first',
                }),
                disabled: true,
              },
            ],
    };
  }, [products, stockQuants, transfers, locations, t]);

  const locationParentOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return [
      { value: '', label: t('inventory.forms.newStockLocation.fields.parentNone') },
      ...opts,
    ];
  }, [locations, t]);

  const warehouseTemplateOptions = useMemo(() => {
    if (setup.templates.length === 0) {
      return [{ value: '', label: t('common.lookup.noWarehouses'), disabled: true }];
    }
    return setup.templates.map((w) => ({
      value: String(w.id),
      label: `${String(w.name ?? '')} (${String(w.code ?? w.id)})`,
    }));
  }, [setup.templates, t]);

  const assignUserFieldOptions = useMemo(() => {
    const rows = orgUsers as unknown as EntityRow[];
    const opts = rows
      .map((u) => {
        const id = String(u.identity ?? u.userIdentity ?? '');
        if (!id) return null;
        return {
          value: id,
          label: String(u.name ?? u.email ?? u.username ?? id).slice(0, 80),
        };
      })
      .filter((x): x is { value: string; label: string } => x != null);
    return [{ value: '', label: '—' }, ...opts];
  }, [orgUsers]);

  const qualityTeamOptions = useMemo(
    () =>
      qualityTeams.map((team) => ({
        value: String(team.id ?? ''),
        label: String(team.name ?? team.id ?? ''),
      })),
    [qualityTeams],
  );

  const qcLocationOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return [
      { value: '', label: t('inventory.forms.editWarehouse.fields.qcStockLocNone') },
      ...opts,
    ];
  }, [locations, t]);

  // Field labels for the action dialogs below.
  const lbl = useMemo(
    () => ({
      product: t('inventory.byRecord.product', { defaultValue: 'Product' }),
      uom: t('inventory.byRecord.uom', { defaultValue: 'Unit of measure' }),
      fromUom: t('inventory.byRecord.fromUom', { defaultValue: 'From unit' }),
      toUom: t('inventory.byRecord.toUom', { defaultValue: 'To unit' }),
      category: t('inventory.byRecord.uomCategory', { defaultValue: 'Category' }),
      sourceLocation: t('inventory.byRecord.sourceLocation', { defaultValue: 'Source location' }),
      destLocation: t('inventory.byRecord.destLocation', { defaultValue: 'Destination location' }),
      location: t('inventory.byRecord.location', { defaultValue: 'Location' }),
      quarantineLocation: t('inventory.byRecord.quarantineLocation', { defaultValue: 'Quarantine location' }),
      inventory: t('inventory.byRecord.inventoryCount', { defaultValue: 'Inventory count' }),
      device: t('inventory.byRecord.device', { defaultValue: 'IoT device' }),
      rule: t('inventory.byRecord.barcodeRule', { defaultValue: 'Barcode rule' }),
      status: t('inventory.byRecord.status', { defaultValue: 'Status' }),
      failReason: t('inventory.byRecord.failReason', { defaultValue: 'Reason for failure' }),
      whatsappAccount: t('inventory.byRecord.whatsappAccountId', { defaultValue: 'WhatsApp account ID' }),
      qualityRating: t('inventory.byRecord.qualityRating', { defaultValue: 'Quality rating' }),
    }),
    [t],
  );

  // UoM categories have no list query yet, so offer the categories of the
  // units that already exist, named after their first few units.
  const uomCategoryOptions = useMemo(() => {
    const unitsByCategory = new Map<string, string[]>();
    for (const uom of uoms as unknown as EntityRow[]) {
      const categoryId = String(uom.categoryId ?? uom.category_id ?? '');
      if (categoryId === '') continue;
      unitsByCategory.set(categoryId, [
        ...(unitsByCategory.get(categoryId) ?? []),
        String(uom.name ?? uom.id),
      ]);
    }
    return [...unitsByCategory].map(([value, names]) => ({
      value,
      label: names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : ''),
    }));
  }, [uoms]);

  const stockInventoryOptions = useMemo(
    () =>
      recordOptions(stockInventories as unknown as EntityRow[], (inv) =>
        inv.state
          ? `${String(inv.name ?? `#${inv.id}`)} (${String(inv.state)})`
          : String(inv.name ?? `#${inv.id}`),
      ),
    [stockInventories],
  );

  const iotDeviceOptions = useMemo(
    () =>
      recordOptions(iotDevices as unknown as EntityRow[], (device) =>
        String(device.name ?? `#${device.id}`),
      ),
    [iotDevices],
  );

  const barcodeRuleOptions = useMemo(
    () =>
      recordOptions(barcodeRules as unknown as EntityRow[], (rule) =>
        String(rule.name ?? `#${rule.id}`),
      ),
    [barcodeRules],
  );

  const stockInventoryStateOptions = useMemo(
    () =>
      (['draft', 'confirm', 'validate', 'cancel'] as const).map((state) => ({
        value: state,
        label: t(`inventory.inventoryAdjustments.states.${state}`),
      })),
    [t],
  );

  const warehouseTaskStatusOptions = useMemo(
    () => [
      { value: 'pending', label: t('inventory.byRecord.taskPending', { defaultValue: 'Pending' }) },
      { value: 'in_progress', label: t('inventory.byRecord.taskInProgress', { defaultValue: 'In progress' }) },
      { value: 'done', label: t('inventory.byRecord.taskDone', { defaultValue: 'Done' }) },
      { value: 'cancelled', label: t('inventory.byRecord.taskCancelled', { defaultValue: 'Cancelled' }) },
    ],
    [t],
  );

  const stockOnHandLocationOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return opts.length > 0
      ? opts
      : [
          {
            value: '',
            label: t('inventory.forms.newTransfer.fields.noLocations', {
              defaultValue: 'No locations yet — create a location first',
            }),
            disabled: true,
          },
        ];
  }, [locations, t]);

  const productLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const product of products) {
      const row = product as unknown as EntityRow;
      map.set(
        String(row.id),
        inventoryProductPrimaryLabel(row) || String(row.name ?? row.id),
      );
    }
    return map;
  }, [products]);

  const locationLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const location of locations) {
      map.set(
        String(location.id),
        String(location.completeName ?? location.name ?? location.id),
      );
    }
    return map;
  }, [locations]);

  const supplierCurrencyOptions = useMemo(
    () => currencyOptionsFromRows(currencyRows),
    [currencyRows],
  );

  return {
    pricelistFieldOptions,
    categoryFieldOptions,
    uomFieldOptions,
    uomPoFieldOptions,
    productSelectOptions,
    productTemplateSelectOptions,
    vendorSelectOptions,
    vendorNameById,
    documentSelectOptions,
    serialSelectOptions,
    lotSelectOptions,
    stockMoveSelectOptions,
    transferFieldOptions,
    adjustmentFieldOptions,
    locationParentOptions,
    warehouseTemplateOptions,
    assignUserFieldOptions,
    qualityTeamOptions,
    qcLocationOptions,
    lbl,
    uomCategoryOptions,
    stockInventoryOptions,
    iotDeviceOptions,
    barcodeRuleOptions,
    stockInventoryStateOptions,
    warehouseTaskStatusOptions,
    stockOnHandLocationOptions,
    productLabelById,
    locationLabelById,
    supplierCurrencyOptions,
  };
}
