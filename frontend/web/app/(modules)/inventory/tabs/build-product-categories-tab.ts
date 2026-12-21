import { Trash2 } from 'lucide-react';
import {
  mergeSelectOptionsForFields,
  newProductCategoryForm,
  recordOptions,
  type EntityTableConfig,
  type ModuleConfig,
} from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { requiredFormId } from '@lumiere/erp-shared/u64';
import { productCategoryRowsToSelectOptions } from '@/lib/form-lookup';
import type { ScalarId } from '../inventory-tab-actions';
import type { ProductsAndCatalogTabDeps } from './build-products-and-catalog-tabs';

type ModuleTab = ModuleConfig['tabs'][number];

export function configureProductCategoriesTab(
  tab: ModuleTab,
  v: EntityTableConfig,
  deps: ProductsAndCatalogTabDeps,
): ModuleTab {
  const {
    t,
    operatingCompanyId,
    permissionsReady,
    checkPermission,
    openOfflineCategoryReader,
    askForm,
    queries,
    mutations,
    setCsvKind,
    renameCategoryEpoch,
    setRenameCategoryRow,
  } = deps;
  const { productCategories } = queries;
  const { deleteProductCategory, restoreProductCategory } = mutations;

  return {
    ...tab,
    createForm: mergeSelectOptionsForFields(newProductCategoryForm(t), {
      parentId: productCategoryRowsToSelectOptions(productCategories).map(
        (o) => ({ ...o, value: String(o.value) }),
      ),
    }),
    entityConfig: {
      ...tab.entityConfig!,
      view: {
        ...v,
        actions: [
          ...(operatingCompanyId > 0n
            ? [
                {
                  id: 'offline-category-reader',
                  label: t('inventory.categoryActions.openSavedReader'),
                  permission: { resource: 'product_category', action: 'read' as const },
                  onClick: openOfflineCategoryReader,
                },
              ]
            : []),
          {
            id: 'csv-product-category-tab',
            label: t('inventory.csvImport.toolbarProductCategories'),
            onClick: () => setCsvKind('productCategory'),
          },
          {
            id: 'rename-category',
            label: t('inventory.categoryActions.rename'),
            permission: { resource: 'product_category', action: 'write' },
            requiresSelection: true,
            onClick: (rows) => {
              if (
                permissionsReady !== false &&
                checkPermission('product_category', 'write').allowed &&
                rows.length === 1
              ) {
                renameCategoryEpoch.current++;
                setRenameCategoryRow({
                  id: rows[0]!.id as ScalarId,
                  name: String(rows[0]!.name ?? ''),
                });
              }
            },
          },
          {
            id: 'delete-category',
            label: t('common.delete'),
            icon: Trash2,
            variant: 'destructive',
            requiresSelection: true,
            successMessage: t('common.actionCompleted', { action: t('common.delete') }),
            confirm: {
              title: t('common.delete'),
              description: t('inventory.categoryActions.confirmDelete'),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              const id = rows[0]?.id as ScalarId | undefined;
              if (id == null) return;
              await deleteProductCategory.mutateAsync(id);
            },
          },
          {
            id: 'restore-category',
            label: t('inventory.categoryActions.restoreById'),
            requiresSelection: false,
            onClick: async () => {
              const deleted = (productCategories as unknown as EntityRow[]).filter(
                (row) => row.deletedAt != null || row.deleted_at != null,
              );
              const values = await askForm({
                title: t('inventory.categoryActions.restoreById'),
                fields: [
                  {
                    id: 'categoryId',
                    name: 'categoryId',
                    label: t('inventory.byRecord.category', { defaultValue: 'Archived category' }),
                    type: 'select',
                    required: true,
                    options: recordOptions(deleted, (row) => String(row.name ?? row.id)),
                  },
                ],
              });
              if (!values) return;
              await restoreProductCategory.mutateAsync(requiredFormId(values.categoryId));
            },
          },
        ],
      },
    },
  };
}
