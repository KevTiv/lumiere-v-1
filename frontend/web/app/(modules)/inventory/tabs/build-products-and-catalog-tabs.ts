import type { MutableRefObject } from 'react';
import type { TFunction } from 'i18next';
import {
  FolderTree,
  ListChecks,
  MessageSquare,
  PackageOpen,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  formNumber,
  formText,
  type EntityTableConfig,
  type ModuleConfig,
  type useFormDialog,
} from '@lumiere/ui';
import type { EntityPermissionChecker, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { recordIdFromForm, requiredFormId } from '@lumiere/erp-shared/u64';
import { buildEntitySelection } from '@lumiere/query-hooks/ai-ui-context';
import { recordOptions as linkedRecordOptions } from '@/lib/linked-options';
import { savedImportIntakeHref } from '@/lib/saved-import-intake-navigation';
import type { useOpenErpAiChat } from '@/lib/erp-ai-context';
import { catalogQualityProductId } from '../catalog-quality-review';
import { packagingOptionLabel, vendorPriceOptionLabel } from '../product-record-tabs';
import type { ScalarId } from '../inventory-tab-actions';
import {
  recordPickerFields,
  type InventoryCsvImportKind,
  type InventoryWorkspace,
} from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';
import type { InventoryFormConfigsResult } from '../hooks/use-inventory-form-configs';

type ModuleTab = ModuleConfig['tabs'][number];

export interface ProductsAndCatalogTabDeps {
  t: TFunction;
  workspace: InventoryWorkspace;
  operatingCompanyId: bigint;
  canStartSavedImport: boolean;
  permissionsReady: boolean | undefined;
  checkPermission: EntityPermissionChecker;
  pushRoute: (href: string) => void;
  openCatalogReview: (rows: EntityRow[]) => void;
  openOfflineCategoryReader: () => void;
  openErpAiChat: ReturnType<typeof useOpenErpAiChat>;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  productSelection: ((value: unknown) => void) | undefined;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  formConfigs: InventoryFormConfigsResult;
  setCsvKind: (kind: InventoryCsvImportKind | null) => void;
  setEditProductRow: (row: EntityRow | null) => void;
  setVariantProductId: (id: ScalarId | null) => void;
  setSupplierLineProductId: (id: ScalarId | null) => void;
  setPackagingProductId: (id: ScalarId | null) => void;
  renameCategoryEpoch: MutableRefObject<number>;
  setRenameCategoryRow: (row: { id: ScalarId; name: string } | null) => void;
}

export function configureProductsTab(
  tab: ModuleTab,
  v: EntityTableConfig,
  importMenu: { id: string; label: string },
  deps: ProductsAndCatalogTabDeps,
): ModuleTab {
  const {
    t,
    workspace,
    canStartSavedImport,
    pushRoute,
    openCatalogReview,
    openErpAiChat,
    askForm,
    productSelection,
    queries,
    mutations,
    formConfigs,
    setCsvKind,
    setEditProductRow,
    setVariantProductId,
    setSupplierLineProductId,
    setPackagingProductId,
  } = deps;
  const { uoms, productSupplierInfos, productPackagings } = queries;
  const {
    deleteProduct,
    updateProductPricing,
    updateProductInventoryData,
    updateProductVariant,
    createUomCategory,
    createUom,
    createUomConversion,
    updateProductSupplierInfo,
    updateProductPackaging,
  } = mutations;
  const {
    productFormConfig,
    uomCategoryOptions,
    uomFieldOptions,
    lbl,
    vendorNameById,
    productLabelById,
  } = formConfigs;

  return {
    ...tab,
    createForm: productFormConfig,
    entityConfig: {
      ...tab.entityConfig!,
      view: {
        ...v,
        onSingleSelectionChange: productSelection,
        actions: [
          ...(workspace === 'products' || workspace === 'inventory'
            ? [
                {
                  id: 'review-catalog-quality',
                  label: t('inventory.catalogReview.title', {
                    defaultValue: 'Review data quality',
                  }),
                  icon: ListChecks,
                  permission: { resource: 'product', action: 'read' as const },
                  onClick: openCatalogReview,
                },
              ]
            : []),
          {
            id: 'csv-uom-category',
            toolbarGroup: importMenu,
            label: t('inventory.csvImport.toolbarUomCategories'),
            onClick: () => setCsvKind('uomCategory'),
          },
          {
            id: 'csv-uom',
            toolbarGroup: importMenu,
            label: t('inventory.csvImport.toolbarUoms'),
            onClick: () => setCsvKind('uom'),
          },
          {
            id: 'csv-product-category',
            toolbarGroup: importMenu,
            label: t('inventory.csvImport.toolbarProductCategories'),
            onClick: () => setCsvKind('productCategory'),
          },
          ...(canStartSavedImport
            ? [
                {
                  id: 'saved-import-products',
                  toolbarGroup: importMenu,
                  label: t('settings.importTask.start'),
                  onClick: () => pushRoute(savedImportIntakeHref('product')),
                },
              ]
            : []),
          {
            id: 'csv-product',
            toolbarGroup: importMenu,
            label: t('inventory.csvImport.toolbarProducts'),
            onClick: () => setCsvKind('product'),
          },
          {
            id: 'csv-product-variant',
            toolbarGroup: importMenu,
            label: t('inventory.csvImport.toolbarVariants'),
            onClick: () => setCsvKind('productVariant'),
          },
          {
            id: 'edit-product',
            label: t('common.edit'),
            icon: Pencil,
            requiresSelection: true,
            onClick: (rows) => {
              const row = rows[0] as EntityRow | undefined;
              if (row) setEditProductRow(row);
            },
          },
          {
            id: 'delete-product',
            label: t('common.delete'),
            icon: Trash2,
            variant: 'destructive',
            requiresSelection: true,
            successMessage: t('common.actionCompleted', { action: t('common.delete') }),
            confirm: {
              title: t('common.delete'),
              description: t('inventory.productActions.confirmDelete'),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              const id = rows[0]?.id as ScalarId | undefined;
              if (id == null) return;
              await deleteProduct.mutateAsync(id);
            },
          },
          {
            id: 'add-variant',
            label: t('inventory.productActions.addVariant'),
            icon: Plus,
            requiresSelection: true,
            onClick: (rows) => {
              const id = rows[0]?.id as ScalarId | undefined;
              if (id != null) setVariantProductId(id);
            },
          },
          {
            id: 'add-supplier-line',
            label: t('inventory.productActions.addSupplierLine'),
            icon: PackageOpen,
            requiresSelection: true,
            onClick: (rows) => {
              const id = rows[0]?.id as ScalarId | undefined;
              if (id != null) setSupplierLineProductId(id);
            },
          },
          {
            id: 'add-packaging',
            label: t('inventory.productActions.addPackaging'),
            icon: FolderTree,
            requiresSelection: true,
            onClick: (rows) => {
              const id = rows[0]?.id as ScalarId | undefined;
              if (id != null) setPackagingProductId(id);
            },
          },
          {
            id: 'ask-ai',
            label: 'Ask AI',
            icon: MessageSquare,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0] as EntityRow | undefined;
              if (!first?.id) return;
              openErpAiChat({
                selection: buildEntitySelection({
                  activeTab: 'products',
                  entityType: 'product',
                  row: first,
                }),
              });
            },
          },
          {
            id: 'update-product-pricing',
            label: t('inventory.productActions.updatePricing'),
            icon: Pencil,
            requiresSelection: true,
            onClick: async (rows) => {
              const row = rows[0] as EntityRow | undefined;
              const productId = row?.id as ScalarId | undefined;
              if (productId == null) return;
              const values = await askForm({
                title: t('inventory.productActions.updatePricing'),
                fields: [
                  {
                    id: 'standardPrice',
                    name: 'standardPrice',
                    label: t('inventory.productActions.standardPricePrompt'),
                    type: 'number',
                    min: 0,
                    step: 0.01,
                    defaultValue: formNumber(row?.standardPrice),
                  },
                  {
                    id: 'listPrice',
                    name: 'listPrice',
                    label: t('inventory.productActions.listPricePrompt'),
                    type: 'number',
                    min: 0,
                    step: 0.01,
                    defaultValue: formNumber(row?.listPrice),
                  },
                ],
              });
              if (!values) return;
              const standardPrice = formNumber(values.standardPrice);
              const listPrice = formNumber(values.listPrice);
              if (standardPrice == null && listPrice == null) return;
              await updateProductPricing.mutateAsync({
                productId,
                params: { standardPrice, listPrice },
              });
            },
          },
          {
            id: 'update-product-inventory-data',
            label: t('inventory.productActions.updateInventoryData'),
            icon: PackageOpen,
            requiresSelection: true,
            onClick: async (rows) => {
              const row = rows[0] as EntityRow | undefined;
              const productId = row?.id as ScalarId | undefined;
              if (productId == null) return;
              const values = await askForm({
                title: t('inventory.productActions.updateInventoryData'),
                fields: [
                  {
                    id: 'qtyAvailable',
                    name: 'qtyAvailable',
                    label: t('inventory.productActions.qtyAvailablePrompt'),
                    type: 'number',
                    defaultValue: formNumber(row?.qtyAvailable),
                  },
                  {
                    id: 'virtualAvailable',
                    name: 'virtualAvailable',
                    label: t('inventory.productActions.virtualAvailablePrompt'),
                    type: 'number',
                    defaultValue: formNumber(row?.virtualAvailable),
                  },
                ],
              });
              if (!values) return;
              const qtyAvailable = formNumber(values.qtyAvailable);
              const virtualAvailable = formNumber(values.virtualAvailable);
              if (qtyAvailable == null && virtualAvailable == null) return;
              await updateProductInventoryData.mutateAsync({
                productId,
                params: { qtyAvailable, virtualAvailable },
              });
            },
          },
          {
            id: 'update-product-variant',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.productActions.updateVariantById'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.productActions.updateVariantById'),
                fields: [
                  {
                    id: 'recordId',
                    name: 'recordId',
                    label: t('inventory.byRecord.variantId', { defaultValue: 'Variant ID' }),
                    type: 'text',
                    required: true,
                  },
                  {
                    id: 'name',
                    name: 'name',
                    label: t('inventory.byRecord.name', { defaultValue: 'Name' }),
                    type: 'text',
                  },
                  {
                    id: 'defaultCode',
                    name: 'defaultCode',
                    label: t('inventory.forms.newProductVariant.fields.defaultCode'),
                    type: 'text',
                  },
                  {
                    id: 'standardPrice',
                    name: 'standardPrice',
                    label: t('inventory.byRecord.standardPrice', { defaultValue: 'Standard price' }),
                    type: 'number',
                    min: 0,
                    step: 0.01,
                  },
                ],
              });
              if (!values) return;
              const recordId = formText(values.recordId);
              const variantId =
                recordId && /^[1-9]\d*$/.test(recordId)
                  ? catalogQualityProductId(recordId)
                  : undefined;
              if (!variantId) {
                throw new Error(
                  t('inventory.byRecord.invalidVariantId', {
                    defaultValue: 'Enter a valid variant ID.',
                  }),
                );
              }
              const name = formText(values.name);
              const defaultCode = formText(values.defaultCode);
              const standardPrice = formNumber(values.standardPrice);
              if (name == null && defaultCode == null && standardPrice == null) return;
              await updateProductVariant.mutateAsync({
                variantId,
                params: { name, defaultCode, standardPrice },
              });
            },
          },
          {
            id: 'create-uom-category',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.uomActions.createCategory'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.uomActions.createCategory'),
                fields: [
                  {
                    id: 'name',
                    name: 'name',
                    label: t('inventory.uomActions.categoryNamePrompt'),
                    type: 'text',
                    required: true,
                  },
                ],
              });
              const name = formText(values?.name);
              if (name == null) return;
              await createUomCategory.mutateAsync({
                name,
                description: null,
                sequence: 10,
                metadata: null,
              });
            },
          },
          {
            id: 'create-uom',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.uomActions.createUom'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.uomActions.createUom'),
                fields: [
                  uomCategoryOptions.length > 0
                    ? {
                        id: 'categoryId',
                        name: 'categoryId',
                        label: lbl.category,
                        type: 'select',
                        required: true,
                        options: uomCategoryOptions,
                      }
                    : {
                        // No units exist yet, so there is nothing to pick from.
                        id: 'categoryId',
                        name: 'categoryId',
                        label: t('inventory.uomActions.categoryIdPrompt'),
                        type: 'number',
                        required: true,
                        min: 1,
                      },
                  {
                    id: 'name',
                    name: 'name',
                    label: t('inventory.uomActions.uomNamePrompt'),
                    type: 'text',
                    required: true,
                  },
                  {
                    id: 'symbol',
                    name: 'symbol',
                    label: t('inventory.uomActions.symbolPrompt'),
                    type: 'text',
                    required: true,
                  },
                ],
              });
              if (!values) return;
              const categoryId = recordIdFromForm(values.categoryId);
              const name = formText(values.name);
              const symbol = formText(values.symbol);
              if (categoryId == null || name == null || symbol == null) return;
              await createUom.mutateAsync({
                category_id: categoryId,
                name,
                symbol,
                factor: 1,
                rounding: 0.01,
                times_bigger: 1,
                is_reference_unit: false,
                is_active: true,
                metadata: null,
              });
            },
          },
          {
            id: 'create-uom-conversion',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.uomActions.createConversion'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.uomActions.createConversion'),
                description: t('inventory.byRecord.uomConversionHint', {
                  defaultValue: 'Both units must be in the same category.',
                }),
                fields: [
                  {
                    id: 'fromUomId',
                    name: 'fromUomId',
                    label: lbl.fromUom,
                    type: 'select',
                    required: true,
                    options: uomFieldOptions,
                  },
                  {
                    id: 'toUomId',
                    name: 'toUomId',
                    label: lbl.toUom,
                    type: 'select',
                    required: true,
                    options: uomFieldOptions,
                  },
                  {
                    id: 'factor',
                    name: 'factor',
                    label: t('inventory.uomActions.factorPrompt'),
                    type: 'number',
                    required: true,
                    defaultValue: 1,
                    step: 0.000001,
                  },
                ],
              });
              if (!values) return;
              const fromUom = (uoms as unknown as EntityRow[]).find(
                (u) => String(u.id) === String(values.fromUomId),
              );
              const categoryId = fromUom?.categoryId ?? fromUom?.category_id;
              const factor = formNumber(values.factor);
              if (categoryId == null || factor == null) return;
              await createUomConversion.mutateAsync({
                categoryId: categoryId as ScalarId,
                params: {
                  from_uom_id: requiredFormId(values.fromUomId),
                  to_uom_id: requiredFormId(values.toUomId),
                  factor,
                  product_id: null,
                  is_active: true,
                  metadata: null,
                },
              });
            },
          },
          {
            id: 'update-supplier-line',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.productActions.updateSupplierLineById'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.productActions.updateSupplierLineById'),
                fields: recordPickerFields(
                  [
                    {
                      id: 'recordId',
                      name: 'recordId',
                      label: t('inventory.byRecord.supplierLineId', { defaultValue: 'Supplier line ID' }),
                      type: 'number',
                      required: true,
                      min: 1,
                    },
                    {
                      id: 'price',
                      name: 'price',
                      label: t('inventory.byRecord.price', { defaultValue: 'Price' }),
                      type: 'number',
                      min: 0,
                      step: 0.01,
                    },
                    {
                      id: 'minQty',
                      name: 'minQty',
                      label: t('inventory.byRecord.minQty', { defaultValue: 'Minimum quantity' }),
                      type: 'number',
                      min: 0,
                    },
                  ],
                  {
                    recordId: linkedRecordOptions(
                      productSupplierInfos as unknown as EntityRow[],
                      (row) => vendorPriceOptionLabel(row, vendorNameById, productLabelById),
                    ),
                  },
                ),
              });
              if (!values) return;
              await updateProductSupplierInfo.mutateAsync({
                supplierInfoId: requiredFormId(values.recordId),
                params: { price: formNumber(values.price), minQty: formNumber(values.minQty) },
              });
            },
          },
          {
            id: 'update-packaging-row',
            toolbarGroup: {
              id: 'manage',
              label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }),
            },
            label: t('inventory.productActions.updatePackagingById'),
            requiresSelection: false,
            onClick: async () => {
              const values = await askForm({
                title: t('inventory.productActions.updatePackagingById'),
                fields: recordPickerFields(
                  [
                    {
                      id: 'recordId',
                      name: 'recordId',
                      label: t('inventory.byRecord.packagingId', { defaultValue: 'Packaging ID' }),
                      type: 'number',
                      required: true,
                      min: 1,
                    },
                    {
                      id: 'name',
                      name: 'name',
                      label: t('inventory.byRecord.name', { defaultValue: 'Name' }),
                      type: 'text',
                      required: true,
                    },
                  ],
                  {
                    recordId: linkedRecordOptions(
                      productPackagings as unknown as EntityRow[],
                      (row) => packagingOptionLabel(row, productLabelById),
                    ),
                  },
                ),
              });
              if (!values) return;
              await updateProductPackaging.mutateAsync({
                packagingId: requiredFormId(values.recordId),
                params: { name: formText(values.name) },
              });
            },
          },
        ],
      },
    },
  };
}

export { configureProductCategoriesTab } from './build-product-categories-tab';
