'use client';

import type { MutableRefObject } from 'react';
import type { TFunction } from 'i18next';
import {
  EntityRecordSheet,
  FormModal,
  newProductVariantForm,
  solveQualityAlertForm,
  type EntityRecordSheetConfig,
} from '@lumiere/ui';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import type { EntityPermissionChecker, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { requiredFormId, scalarToU64 } from '@lumiere/erp-shared/u64';
import { planPartialDelivery } from '@lumiere/erp-workflows';
import type { StockPicking, StockQuant, UpdateProductParams } from '@lumiere/stdb/types';
import { categoryRenamePreview } from '../category-rename-preview';
import { CatalogQualityReviewDialog } from '../catalog-quality-review-dialog';
import { adjustmentReportParams } from '../whatsapp-adjustment';
import { stockQuantMoveInput } from '../stock-quant-move-model';
import type { ScalarId } from '../inventory-tab-actions';
import type { useStockHistory } from '../use-stock-history';
import type {
  InventoryCsvImportKind,
  InventoryWorkspace,
  QuickActionFormState,
} from '../lib/inventory-client-helpers';
import { InventoryCsvModals } from './inventory-csv-modals';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';
import type { InventoryFormConfigsResult } from '../hooks/use-inventory-form-configs';

export interface InventoryModalsProps {
  t: TFunction;
  workspace: InventoryWorkspace;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  identity: string | null | undefined;
  sessionOrganizationId: number | null | undefined;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  catalogScope: string;
  permissionsReady: boolean | undefined;
  checkPermission: EntityPermissionChecker;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  formConfigs: InventoryFormConfigsResult;
  warehouseLot: EntityRow | undefined;
  setWarehouseLotId: (id: string | null) => void;
  warehouseLotRecordSheet: EntityRecordSheetConfig;
  canMoveQuant: boolean;
  showCatalogReview: boolean;
  catalogReviewRows: readonly EntityRow[];
  catalogReviewSelection: { scope: string; ids: string[] } | null;
  closeCatalogReview: () => void;
  isFormMutationPending: boolean;
  handleFormSubmit: (tabId: string, action: string, formData: EntityRow) => Promise<void>;
  stockHistory: ReturnType<typeof useStockHistory>;
  stockChoices: {
    products: InventoryQueriesResult['products'];
    locations: InventoryQueriesResult['locations'];
    reasons: InventoryQueriesResult['adjustmentReasons'];
  };
  createQualityAlertOpen: boolean;
  setCreateQualityAlertOpen: (open: boolean) => void;
  qualityUsable: boolean;
  qualityAlertsUsable: boolean;
  assignQualityAlertId: ScalarId | null;
  setAssignQualityAlertId: (id: ScalarId | null) => void;
  solveQualityAlertId: ScalarId | null;
  setSolveQualityAlertId: (id: ScalarId | null) => void;
  quickActionForm: QuickActionFormState | null;
  setQuickActionForm: (state: QuickActionFormState | null) => void;
  quickActionUsable: boolean;
  renameCategoryRow: { id: ScalarId; name: string } | null;
  setRenameCategoryRow: (row: { id: ScalarId; name: string } | null) => void;
  renameCategoryEpoch: MutableRefObject<number>;
  categoriesUsable: boolean;
  editProductRow: EntityRow | null;
  setEditProductRow: (row: EntityRow | null) => void;
  productsUsable: boolean;
  variantProductId: ScalarId | null;
  setVariantProductId: (id: ScalarId | null) => void;
  editWarehouseRow: EntityRow | null;
  setEditWarehouseRow: (row: EntityRow | null) => void;
  warehousesUsable: boolean;
  moveQuantRow: StockQuant | null;
  setMoveQuantRow: (row: StockQuant | null) => void;
  moveQuantError: string | null;
  setMoveQuantError: (error: string | null) => void;
  stockUsable: boolean;
  partialTransferPicking: StockPicking | null;
  setPartialTransferPicking: (picking: StockPicking | null) => void;
  partialTransferError: string | null;
  setPartialTransferError: (error: string | null) => void;
  transfersUsable: boolean;
  assignPickingId: ScalarId | null;
  setAssignPickingId: (id: ScalarId | null) => void;
  supplierLineProductId: ScalarId | null;
  setSupplierLineProductId: (id: ScalarId | null) => void;
  packagingProductId: ScalarId | null;
  setPackagingProductId: (id: ScalarId | null) => void;
  csvKind: InventoryCsvImportKind | null;
  setCsvKind: (kind: InventoryCsvImportKind | null) => void;
  csvSourceState: ModuleDataState | undefined;
}

export function InventoryModals({
  t,
  workspace,
  activeTab,
  setActiveTab,
  identity,
  sessionOrganizationId,
  organizationId,
  orgId,
  operatingCompanyId,
  catalogScope,
  permissionsReady,
  checkPermission,
  queries,
  mutations,
  formConfigs,
  warehouseLot,
  setWarehouseLotId,
  warehouseLotRecordSheet,
  canMoveQuant,
  showCatalogReview,
  catalogReviewRows,
  catalogReviewSelection,
  closeCatalogReview,
  isFormMutationPending,
  handleFormSubmit,
  stockHistory,
  stockChoices,
  createQualityAlertOpen,
  setCreateQualityAlertOpen,
  qualityUsable,
  qualityAlertsUsable,
  assignQualityAlertId,
  setAssignQualityAlertId,
  solveQualityAlertId,
  setSolveQualityAlertId,
  quickActionForm,
  setQuickActionForm,
  quickActionUsable,
  renameCategoryRow,
  setRenameCategoryRow,
  renameCategoryEpoch,
  categoriesUsable,
  editProductRow,
  setEditProductRow,
  productsUsable,
  variantProductId,
  setVariantProductId,
  editWarehouseRow,
  setEditWarehouseRow,
  warehousesUsable,
  moveQuantRow,
  setMoveQuantRow,
  moveQuantError,
  setMoveQuantError,
  stockUsable,
  partialTransferPicking,
  setPartialTransferPicking,
  partialTransferError,
  setPartialTransferError,
  transfersUsable,
  assignPickingId,
  setAssignPickingId,
  supplierLineProductId,
  setSupplierLineProductId,
  packagingProductId,
  setPackagingProductId,
  csvKind,
  setCsvKind,
  csvSourceState,
}: InventoryModalsProps) {
  const { scopedQuants, locations, currenciesRead, pricelists } = queries;
  const {
    assignQualityAlert,
    solveQualityAlert,
    createInventoryAdjustment,
    renameCategory,
    updateProduct,
    createProductVariant,
    updateWarehouse,
    stockQuantWorkflow,
    pickingWorkflow,
    assignUserToPicking,
    createProductSupplierInfo,
    createProductPackaging,
    csvImports,
  } = mutations;
  const {
    qualityAlertCreateFormConfig,
    assignQualityAlertFormConfig,
    productFormConfig,
    editProductModalConfig,
    editWarehouseModalConfig,
    moveQuantFormConfig,
    partialTransferFormConfig,
    assignedMovesForPartialTransfer,
    assignUserFormConfig,
    productSupplierLineFormConfig,
    supplierCurrencyOptions,
    productPackagingFormConfig,
    csvFormConfig,
  } = formConfigs;

  return (
    <>
      {workspace === 'inventory' && activeTab === '3d-view' && warehouseLot && (
        <EntityRecordSheet
          open
          onOpenChange={(open) => {
            if (!open) setWarehouseLotId(null);
          }}
          config={warehouseLotRecordSheet}
          record={warehouseLot}
        />
      )}
      {showCatalogReview && (
        <CatalogQualityReviewDialog
          key={`catalog-review:${catalogScope}`}
          organizationId={orgId}
          rows={catalogReviewRows}
          selectedIds={catalogReviewSelection?.scope === catalogScope ? catalogReviewSelection.ids : []}
          onClose={closeCatalogReview}
        />
      )}
      <FormModal
        open={createQualityAlertOpen && qualityUsable && qualityAlertsUsable}
        onOpenChange={setCreateQualityAlertOpen}
        config={qualityAlertCreateFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          await handleFormSubmit('quality-alerts', 'createQualityAlert', fd);
          setCreateQualityAlertOpen(false);
          setActiveTab('quality-alerts');
        }}
      />
      <FormModal
        key={
          assignQualityAlertId != null
            ? `assign-alert-${String(assignQualityAlertId)}`
            : 'assign-alert-closed'
        }
        open={assignQualityAlertId !== null && qualityAlertsUsable}
        onOpenChange={(open) => !open && setAssignQualityAlertId(null)}
        config={assignQualityAlertFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (assignQualityAlertId == null) return;
          const raw = fd.userIdentity;
          const hex =
            raw != null && String(raw).trim() !== ''
              ? String(raw).trim()
              : null;
          await assignQualityAlert.mutateAsync({
            alertId: assignQualityAlertId,
            userId: hex,
          });
          setAssignQualityAlertId(null);
        }}
      />
      <FormModal
        key={
          solveQualityAlertId != null
            ? `solve-alert-${String(solveQualityAlertId)}`
            : 'solve-alert-closed'
        }
        open={solveQualityAlertId !== null && qualityAlertsUsable}
        onOpenChange={(open) => !open && setSolveQualityAlertId(null)}
        config={solveQualityAlertForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (solveQualityAlertId == null) return;
          await solveQualityAlert.mutateAsync({
            alertId: solveQualityAlertId,
            description:
              fd.description != null && String(fd.description).trim() !== ''
                ? String(fd.description).trim()
                : null,
          });
          setSolveQualityAlertId(null);
        }}
      />
      <FormModal
        key={quickActionForm?.history?.reference}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? productFormConfig}
        isPending={isFormMutationPending}
        draft={quickActionForm?.history ? false : undefined}
        showSubmitSuccessToast={quickActionForm?.history ? false : undefined}
        onSubmit={async (formData) => {
          if (quickActionForm?.history) {
            const params = adjustmentReportParams(formData, quickActionForm.history, stockChoices);
            if (!params) {
              throw new Error(
                t('inventory.historyDraft.invalid', {
                  defaultValue:
                    'Choose a current product, internal location and active reason. Enter the physical count in the product stock unit.',
                }),
              );
            }
            await stockHistory.save(quickActionForm.history, () =>
              createInventoryAdjustment.mutateAsync(params),
            );
            setQuickActionForm(null);
          } else if (quickActionForm) {
            await handleFormSubmit('dashboard', quickActionForm.action, formData);
            setQuickActionForm(null);
          }
        }}
      />
      <FormModal
        key={`rename-category-${identity}-${sessionOrganizationId}-${operatingCompanyId}-${String(renameCategoryRow?.id ?? 'closed')}`}
        open={renameCategoryRow !== null && categoriesUsable}
        onOpenChange={(open) => {
          if (!open) {
            renameCategoryEpoch.current++;
            setRenameCategoryRow(null);
          }
        }}
        config={{
          id: 'rename-product-category',
          title: t('inventory.categoryActions.rename'),
          submitLabel: t('inventory.categoryActions.rename'),
          description: t('inventory.categoryActions.renameDescription'),
          sections: [
            {
              id: 'category-name',
              fields: [
                {
                  id: 'name',
                  name: 'name',
                  type: 'text',
                  required: true,
                  label: t('inventory.forms.newProductCategory.fields.name'),
                  defaultValue: String(renameCategoryRow?.name ?? ''),
                },
              ],
            },
          ],
        }}
        draft={false}
        closeOnSubmit={false}
        showSubmitSuccessToast={false}
        renderPreview={renameCategoryRow && categoriesUsable &&
          queries.productCategoriesRead.state.status === 'ready' &&
          permissionsReady === true && checkPermission('product_category', 'read').allowed &&
          checkPermission('product_category', 'write').allowed
          ? ({ name }) => categoryRenamePreview(t, {
              selection: renameCategoryRow,
              categories: queries.productCategories,
              organizationId: orgId,
              companyId: operatingCompanyId,
              name,
            })
          : undefined}
        isPending={renameCategory.isPending}
        submissionDisabled={
          permissionsReady === false || !checkPermission('product_category', 'write').allowed
        }
        onSubmit={async (fd) => {
          if (
            !renameCategoryRow ||
            !categoriesUsable ||
            permissionsReady === false ||
            !checkPermission('product_category', 'write').allowed
          ) {
            throw new Error('Category unavailable.');
          }
          const epoch = renameCategoryEpoch.current;
          await renameCategory.mutateAsync({
            categoryId: renameCategoryRow.id as ScalarId,
            previousName: String(renameCategoryRow.name ?? ''),
            name: String(fd.name ?? ''),
          });
          if (epoch === renameCategoryEpoch.current) setRenameCategoryRow(null);
        }}
      />
      <FormModal
        key={
          editProductRow
            ? `edit-product-${String(editProductRow.id)}`
            : 'edit-product-closed'
        }
        open={editProductRow !== null && productsUsable}
        onOpenChange={(open) => !open && setEditProductRow(null)}
        config={editProductModalConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (!editProductRow) return;
          const id = editProductRow.id as ScalarId;
          await updateProduct.mutateAsync({
            productId: id,
            params: {
              name:
                fd.name != null && String(fd.name).trim() !== ''
                  ? String(fd.name)
                  : undefined,
              standardPrice:
                fd.standardPrice != null && fd.standardPrice !== ''
                  ? Number(fd.standardPrice)
                  : undefined,
              listPrice:
                fd.listPrice != null && fd.listPrice !== ''
                  ? Number(fd.listPrice)
                  : undefined,
              description:
                fd.description != null && String(fd.description).trim() !== ''
                  ? String(fd.description)
                  : undefined,
              saleOk: fd.saleOk != null ? Boolean(fd.saleOk) : undefined,
              purchaseOk:
                fd.purchaseOk != null ? Boolean(fd.purchaseOk) : undefined,
              availableInPos:
                fd.availableInPos != null
                  ? Boolean(fd.availableInPos)
                  : undefined,
              active: fd.active != null ? Boolean(fd.active) : undefined,
              isPublished:
                fd.isPublished != null ? Boolean(fd.isPublished) : undefined,
            } as Partial<UpdateProductParams>,
          });
        }}
      />
      <FormModal
        key={
          variantProductId != null
            ? `variant-${String(variantProductId)}`
            : 'variant-closed'
        }
        open={variantProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setVariantProductId(null)}
        config={newProductVariantForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (variantProductId == null) return;
          await createProductVariant.mutateAsync({
            productTmplId: variantProductId,
            params: {
              name: String(fd.name ?? '').trim(),
              attributeValueIds: [],
              standardPrice: Number(fd.standardPrice ?? 0),
              lstPrice: Number(fd.lstPrice ?? fd.standardPrice ?? 0),
              defaultCode: fd.defaultCode ? String(fd.defaultCode) : undefined,
              barcode: fd.barcode ? String(fd.barcode) : undefined,
            },
          });
        }}
      />
      <FormModal
        key={
          editWarehouseRow
            ? `edit-wh-${String(editWarehouseRow.id)}`
            : 'edit-wh-closed'
        }
        open={editWarehouseRow !== null && warehousesUsable}
        onOpenChange={(open) => !open && setEditWarehouseRow(null)}
        config={editWarehouseModalConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (!editWarehouseRow) return;
          const id = editWarehouseRow.id as ScalarId;
          // "Not configured" clears the QC location only when one is set.
          const qcStockLocRaw = fd.whQcStockLocId;
          const whQcStockLocId =
            qcStockLocRaw == null || String(qcStockLocRaw).trim() === ''
              ? undefined
              : scalarToU64(String(qcStockLocRaw));
          const clearWhQcStockLocId =
            whQcStockLocId === undefined && editWarehouseRow.whQcStockLocId != null
              ? true
              : undefined;
          await updateWarehouse.mutateAsync({
            warehouseId: id,
            params: {
              whQcStockLocId,
              clearWhQcStockLocId,
              name:
                fd.name != null && String(fd.name).trim() !== ''
                  ? String(fd.name)
                  : undefined,
              code:
                fd.code != null && String(fd.code).trim() !== ''
                  ? String(fd.code)
                  : undefined,
              active: fd.active != null ? Boolean(fd.active) : undefined,
              receptionSteps:
                fd.receptionSteps != null &&
                String(fd.receptionSteps).trim() !== ''
                  ? String(fd.receptionSteps)
                  : undefined,
              deliverySteps:
                fd.deliverySteps != null &&
                String(fd.deliverySteps).trim() !== ''
                  ? String(fd.deliverySteps)
                  : undefined,
              manufactureSteps:
                fd.manufactureSteps != null &&
                String(fd.manufactureSteps).trim() !== ''
                  ? String(fd.manufactureSteps)
                  : undefined,
              buyToResupply:
                fd.buyToResupply != null
                  ? Boolean(fd.buyToResupply)
                  : undefined,
              manufactureToResupply:
                fd.manufactureToResupply != null
                  ? Boolean(fd.manufactureToResupply)
                  : undefined,
              crossdock:
                fd.crossdock != null ? Boolean(fd.crossdock) : undefined,
              sequence:
                fd.sequence != null && fd.sequence !== ''
                  ? Number(fd.sequence)
                  : undefined,
              metadata:
                fd.metadata != null && String(fd.metadata).trim() !== ''
                  ? String(fd.metadata)
                  : undefined,
            },
          });
        }}
      />
      {moveQuantRow != null && stockUsable && moveQuantFormConfig ? (
        <FormModal
          key={`move-quant-${String(moveQuantRow.id ?? '')}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setMoveQuantRow(null);
              setMoveQuantError(null);
            }
          }}
          config={moveQuantFormConfig}
          closeOnSubmit={false}
          submitError={moveQuantError}
          isPending={stockQuantWorkflow.isPending}
          onSubmit={async (formData) => {
            setMoveQuantError(null);
            const quantId = moveQuantRow.id;
            const targetLocationId = formData.targetLocationId;
            const quant = scopedQuants.find((row) => String(row.id) === String(quantId));
            const target = locations.find(
              (location) => String(location.id) === String(targetLocationId),
            );
            const command = stockQuantMoveInput(quant, target, formData.quantity);
            if (!canMoveQuant || !command) {
              setMoveQuantError(
                t('inventory.warehouse3d.invalidMove', {
                  defaultValue:
                    'Choose a different active internal location and enter a quantity within available stock.',
                }),
              );
              return;
            }
            try {
              await stockQuantWorkflow.move(command, {
                navigateToNext: activeTab !== '3d-view',
              });
              setMoveQuantRow(null);
            } catch (error) {
              setMoveQuantError(
                error instanceof Error ? error.message : String(error),
              );
            }
          }}
        />
      ) : null}
      {partialTransferPicking != null && transfersUsable && partialTransferFormConfig ? (
        <FormModal
          key={`partial-transfer-${String(partialTransferPicking.id ?? '')}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setPartialTransferPicking(null);
              setPartialTransferError(null);
            }
          }}
          config={partialTransferFormConfig}
          closeOnSubmit={false}
          submitError={partialTransferError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setPartialTransferError(null);
            if (assignedMovesForPartialTransfer.length === 0) {
              setPartialTransferError(
                t('sales.forms.partialDelivery.errors.noAssignedMoves'),
              );
              return;
            }
            const pickingId = partialTransferPicking.id;
            if (pickingId == null) return;
            const plan = planPartialDelivery(
              assignedMovesForPartialTransfer.map((move) => ({
                moveId: String(move.id),
                orderedQty: move.productUomQty,
              })),
              formData,
            );
            if (!plan.ok) {
              setPartialTransferError(
                t(`sales.forms.partialDelivery.errors.${plan.error}`),
              );
              return;
            }
            try {
              await pickingWorkflow.partialValidate.execute(
                {
                  pickingId: String(pickingId),
                  shortMoves: plan.shortMoves,
                  createBackorder: formData.createBackorder === true,
                },
                { navigateToNext: true },
              );
              setPartialTransferPicking(null);
            } catch (error) {
              setPartialTransferError(
                error instanceof Error ? error.message : String(error),
              );
            }
          }}
        />
      ) : null}
      <FormModal
        key={
          assignPickingId != null
            ? `assign-${String(assignPickingId)}`
            : 'assign-closed'
        }
        open={assignPickingId !== null && transfersUsable}
        onOpenChange={(open) => !open && setAssignPickingId(null)}
        config={assignUserFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (assignPickingId == null) return;
          const raw = fd.userIdentity;
          const hex =
            raw != null && String(raw).trim() !== ''
              ? String(raw).trim()
              : null;
          await assignUserToPicking.mutateAsync({
            pickingId: assignPickingId,
            params: { userId: hex },
          });
        }}
      />
      <FormModal
        key={
          supplierLineProductId != null
            ? `supplier-${String(supplierLineProductId)}`
            : 'supplier-closed'
        }
        open={supplierLineProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setSupplierLineProductId(null)}
        config={productSupplierLineFormConfig}
        submissionDisabled={
          currenciesRead.state.status !== 'ready' || supplierCurrencyOptions.length === 0
        }
        formLeadingActions={
          currenciesRead.state.status === 'loading' ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('inventory.currencyLoading', { defaultValue: 'Loading currencies…' })}
            </p>
          ) : currenciesRead.state.status === 'ready' && supplierCurrencyOptions.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('inventory.currencyEmpty', { defaultValue: 'No active currencies are available.' })}
            </p>
          ) : (
            <ModuleDataNotice state={currenciesRead.state} />
          )
        }
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (supplierLineProductId == null) return;
          const partnerRaw = fd.partnerId;
          const curRaw = fd.currencyId;
          if (
            partnerRaw === '' ||
            partnerRaw == null ||
            curRaw === '' ||
            curRaw == null
          ) {
            return;
          }
          const tmplRaw = fd.productTmplId;
          const tmplOpt =
            tmplRaw !== '' && tmplRaw != null && String(tmplRaw).trim() !== ''
              ? requiredFormId(tmplRaw)
              : requiredFormId(supplierLineProductId);
          await createProductSupplierInfo.mutateAsync({
            partnerId: requiredFormId(partnerRaw),
            productTmplId: tmplOpt,
            minQty: Number(fd.minQty ?? 0),
            price: Number(fd.price ?? 0),
            currencyId: requiredFormId(curRaw),
            delay: Math.floor(Number(fd.delay ?? 0)),
            sequence: Math.floor(Number(fd.sequence ?? 10)),
          });
          setSupplierLineProductId(null);
        }}
      />
      <FormModal
        key={
          packagingProductId != null
            ? `pkg-${String(packagingProductId)}`
            : 'pkg-closed'
        }
        open={packagingProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setPackagingProductId(null)}
        config={productPackagingFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (packagingProductId == null) return;
          const uomRaw = fd.uomId;
          const name = String(fd.name ?? '').trim();
          if (name === '' || uomRaw === '' || uomRaw == null) return;
          await createProductPackaging.mutateAsync({
            productId: packagingProductId,
            params: {
              name,
              qty: Number(fd.qty ?? 1),
              uomId: requiredFormId(uomRaw),
              barcode:
                fd.barcode != null && String(fd.barcode).trim() !== ''
                  ? String(fd.barcode)
                  : undefined,
              length: Number(fd.length ?? 0),
              width: Number(fd.width ?? 0),
              height: Number(fd.height ?? 0),
              weight: Number(fd.weight ?? 0),
              maxWeight: Number(fd.maxWeight ?? 0),
            },
          });
          setPackagingProductId(null);
        }}
      />
      <InventoryCsvModals
        t={t}
        organizationId={organizationId}
        orgId={orgId}
        operatingCompanyId={operatingCompanyId}
        csvKind={csvKind}
        setCsvKind={setCsvKind}
        csvFormConfig={csvFormConfig}
        csvSourceState={csvSourceState}
        isFormMutationPending={isFormMutationPending}
        pricelists={pricelists}
        csvImports={csvImports}
      />
    </>
  );
}
