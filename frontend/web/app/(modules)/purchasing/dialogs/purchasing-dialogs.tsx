'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  CSV_IMPORT_CONTRACTS,
  CsvImportModal,
  Dialog,
  DialogTitle,
  RecordChatterDialog,
  RuntimeFormModal,
  type EntityRow,
  type FormConfig,
} from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import {
  ErpModalBody,
  ErpModalContent,
  ErpModalFooter,
  ErpModalHeader,
} from '@lumiere/ui/components/erp-modal';
import { entityScalarText, formatEntityReference } from '@lumiere/ui/lib/entity-row-values';
import { landedCostState } from '@lumiere/erp-shared/state-registry';
import { landedCostLabels } from '@lumiere/i18n/state-labels';
import type { ChatterTarget } from '@/lib/record-chatter';
import { RecordDocumentAttachments } from '../../../../components/record-document-attachments';
import type { useStockHistory } from '../../inventory/use-stock-history';
import { requisitionReportValues } from '../whatsapp-requisition';
import {
  PurchasingOperationDialogs,
  type PurchasingOperationDialogRequest,
} from '../purchasing-operation-dialogs';
import {
  PurchasingIntakeReasonDialog,
  type PurchasingIntakeReasonKind,
} from '../purchasing-intake-reason-dialog';
import { CreateBillFromPurchaseOrderDialog } from '../purchase-order-dialogs';
import type {
  PurchasingCsvImportKind,
  PurchasingQuickActionState,
} from '../lib/purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';
import type { PurchasingFormsState } from '../hooks/use-purchasing-forms';

export interface PurchasingDialogsProps {
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  runtimeRoleId: string | undefined;
  financialLocale: string;
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
  operationDialogRequest: PurchasingOperationDialogRequest | null;
  operationUsable: boolean;
  setOperationDialogRequest: (request: PurchasingOperationDialogRequest | null) => void;
  intakeReasonRequest: { kind: PurchasingIntakeReasonKind; row: EntityRow } | null;
  intakeReasonError: string | null;
  intakesUsable: boolean;
  setIntakeReasonRequest: (value: { kind: PurchasingIntakeReasonKind; row: EntityRow } | null) => void;
  setIntakeReasonError: (error: string | null) => void;
  chatterTarget: ChatterTarget | null;
  activeTabUsable: boolean;
  setChatterTarget: (target: ChatterTarget | null) => void;
  quickActionForm: PurchasingQuickActionState | null;
  quickActionUsable: boolean;
  formModalKey: number;
  applyApprovedDefaults: ((base: FormConfig) => FormConfig) | undefined;
  stockHistory: ReturnType<typeof useStockHistory>;
  setQuickActionForm: (value: PurchasingQuickActionState | null) => void;
  handleFormSubmit: (tabId: string, action: string, formData: FormValues) => Promise<void>;
  csvKind: PurchasingCsvImportKind | null;
  csvSourceState: ModuleDataState | undefined;
  setCsvKind: (kind: PurchasingCsvImportKind | null) => void;
  billOrder: EntityRow | undefined;
  ordersUsable: boolean;
  setBillOrderId: (id: bigint | null) => void;
  landedCostDetailRow: EntityRow | null;
  landedCostsUsable: boolean;
  setLandedCostDetailRow: (row: EntityRow | null) => void;
  openLandedCostLineForm: (
    action: 'addLandedCostLine' | 'removeLandedCostLine',
    landedCostId?: string,
  ) => void;
}

export function PurchasingDialogs({
  organizationId,
  orgId,
  operatingCompanyId,
  runtimeRoleId,
  financialLocale,
  purchasingData,
  purchasingForms,
  operationDialogRequest,
  operationUsable,
  setOperationDialogRequest,
  intakeReasonRequest,
  intakeReasonError,
  intakesUsable,
  setIntakeReasonRequest,
  setIntakeReasonError,
  chatterTarget,
  activeTabUsable,
  setChatterTarget,
  quickActionForm,
  quickActionUsable,
  formModalKey,
  applyApprovedDefaults,
  stockHistory,
  setQuickActionForm,
  handleFormSubmit,
  csvKind,
  csvSourceState,
  setCsvKind,
  billOrder,
  ordersUsable,
  setBillOrderId,
  landedCostDetailRow,
  landedCostsUsable,
  setLandedCostDetailRow,
  openLandedCostLineForm,
}: PurchasingDialogsProps) {
  const { t } = useTranslation();
  const {
    purchasingWorkflow,
    createPurchaseRfq,
    addPurchaseRfqBid,
    createPurchaseReturn,
    csvImports,
    landedCostLines,
    productLabel,
    isFormMutationPending,
  } = purchasingData;
  const {
    defaultCurrencyId,
    operationDialogOptions,
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    csvFormConfig,
  } = purchasingForms;

  const detailState = landedCostState.id(landedCostDetailRow?.state);
  const landedCostDetailLines = useMemo(() => {
    if (landedCostDetailRow == null) return [];
    const costId = String(landedCostDetailRow.id ?? '');
    return landedCostLines.filter((line) => String(line.landedCostId ?? '') === costId);
  }, [landedCostDetailRow, landedCostLines]);

  const activeQuickActionConfig = useMemo(() => {
    if (!quickActionForm) return purchaseOrderFormConfig;
    if (quickActionForm.preserveForm) return quickActionForm.form;
    switch (quickActionForm.action) {
      case 'createPurchaseOrder':
        return purchasingForms.purchaseOrderFormConfig;
      case 'createPurchaseRequisition':
        return purchasingForms.purchaseRequisitionFormConfig;
      case 'addPurchaseOrderLine':
        return purchasingForms.addLineFormConfig;
      case 'updatePurchaseOrderLine':
        return purchasingForms.editLineFormConfig;
      case 'receivePurchaseOrderLine':
        return purchasingForms.receiveLineFormConfig;
      case 'invoicePurchaseOrderLine':
        return purchasingForms.invoiceLineFormConfig;
      case 'updatePartnerBank':
        return purchasingForms.editPartnerBankFormConfig;
      case 'updateLandedCost':
        return purchasingForms.editLandedCostFormConfig;
      case 'addLandedCostLine':
        return purchasingForms.addLandedCostLineFormConfig;
      case 'removeLandedCostLine':
        return purchasingForms.removeLandedCostLineFormConfig;
      case 'reviewSupplierIntake':
        return purchasingForms.reviewSupplierIntakeFormConfig;
      case 'updateSupplierIntake':
        return purchasingForms.editSupplierIntakeFormConfig;
      default:
        return quickActionForm.form;
    }
  }, [quickActionForm, purchasingForms, purchaseOrderFormConfig]);

  return (
    <>
      <PurchasingOperationDialogs
        request={operationUsable ? operationDialogRequest : null}
        defaultCurrencyId={defaultCurrencyId ? BigInt(defaultCurrencyId) : null}
        options={operationDialogOptions}
        t={t}
        onDismiss={() => setOperationDialogRequest(null)}
        onApproveSupplierIntake={async (input) => {
          const action = purchasingWorkflow.supplierIntakeActions.find(
            (candidate) => candidate.id === 'purchasing.supplier-intake.approve',
          );
          if (!action) throw new Error('Supplier approval is unavailable');
          await action.execute(input);
        }}
        onCreateRfq={(params) => createPurchaseRfq.mutateAsync(params)}
        onAddRfqBid={(params) => addPurchaseRfqBid.mutateAsync(params)}
        onAwardRfqBid={(input) =>
          purchasingWorkflow.awardBid.execute(input, { navigateToNext: true })
        }
        onCreatePurchaseReturn={(params) => createPurchaseReturn.mutateAsync(params)}
        onCreateVendorCredit={(input) =>
          purchasingWorkflow.createVendorCredit.execute(input, { navigateToNext: true })
        }
      />
      {intakeReasonRequest && intakesUsable ? (
        <PurchasingIntakeReasonDialog
          kind={intakeReasonRequest.kind}
          open
          pending={purchasingWorkflow.isPending}
          error={intakeReasonError}
          intakeLabel={String(
            intakeReasonRequest.row.companyName ??
              intakeReasonRequest.row.name ??
              intakeReasonRequest.row.id ??
              '',
          )}
          onOpenChange={(open) => {
            if (!open) {
              setIntakeReasonRequest(null);
              setIntakeReasonError(null);
            }
          }}
          onSubmit={async (reason) => {
            const action = purchasingWorkflow.supplierIntakeActions.find(
              (candidate) =>
                candidate.id === `purchasing.supplier-intake.${intakeReasonRequest.kind}`,
            );
            if (!action) return;
            setIntakeReasonError(null);
            try {
              await action.execute({
                intakeId: String(intakeReasonRequest.row.id ?? ''),
                reason,
              });
              setIntakeReasonRequest(null);
            } catch (error) {
              setIntakeReasonError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}
      {chatterTarget && activeTabUsable ? (
        <>
          <RecordChatterDialog
            key={`${chatterTarget.resModel}-${chatterTarget.resId.toString()}`}
            open
            onOpenChange={(open) => {
              if (!open) setChatterTarget(null);
            }}
            organizationId={organizationId}
            resModel={chatterTarget.resModel}
            resId={chatterTarget.resId}
            recordTitle={chatterTarget.recordTitle}
          />
          <div className="mx-4 mb-4 max-w-3xl">
            <RecordDocumentAttachments
              organizationId={orgId}
              resModel={chatterTarget.resModel}
              resId={chatterTarget.resId}
              title={`Attachments — ${chatterTarget.recordTitle ?? chatterTarget.resModel}`}
            />
          </div>
        </>
      ) : null}
      <RuntimeFormModal
        key={quickActionForm?.history?.reference ?? formModalKey}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        staticConfig={activeQuickActionConfig}
        moduleId="purchasing"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        isPending={isFormMutationPending}
        draft={quickActionForm?.history ? false : undefined}
        showSubmitSuccessToast={quickActionForm?.history ? false : undefined}
        transformConfig={applyApprovedDefaults}
        onSubmit={async (formData) => {
          if (quickActionForm?.history) {
            const values = requisitionReportValues(
              purchaseRequisitionFormConfig,
              quickActionForm.history,
              formData,
            );
            if (!values) {
              throw new Error(
                t('purchasing.historyDraft.invalid', {
                  defaultValue:
                    'Choose an available product and unit, then enter a positive quantity.',
                }),
              );
            }
            await stockHistory.save(quickActionForm.history, () =>
              handleFormSubmit('dashboard', quickActionForm.action, values),
            );
            setQuickActionForm(null);
          } else if (quickActionForm) {
            await handleFormSubmit('dashboard', quickActionForm.action, formData);
            setQuickActionForm(null);
          }
        }}
      />
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={
            csvKind === 'order'
              ? 'purchase_order'
              : csvKind === 'orderLine'
                ? 'purchase_order_line'
                : 'product_supplier_info'
          }
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={
            CSV_IMPORT_CONTRACTS[
              csvKind === 'order'
                ? 'purchaseOrder'
                : csvKind === 'orderLine'
                  ? 'purchaseOrderLine'
                  : 'supplierInfo'
            ]
          }
          templateFileName={`purchasing-${csvKind}-import-template.csv`}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === 'order') await csvImports.importPurchaseOrder.mutateAsync(text);
            else if (csvKind === 'orderLine') {
              await csvImports.importPurchaseOrderLine.mutateAsync(text);
            } else await csvImports.importSupplierInfo.mutateAsync(text);
          }}
        />
      ) : null}
      {billOrder && ordersUsable ? (
        <CreateBillFromPurchaseOrderDialog
          order={billOrder}
          organizationId={organizationId}
          workflow={purchasingWorkflow}
          onClose={() => setBillOrderId(null)}
        />
      ) : null}
      <Dialog
        open={landedCostDetailRow != null && landedCostsUsable}
        onOpenChange={(open) => !open && setLandedCostDetailRow(null)}
      >
        <ErpModalContent size="record">
          <ErpModalHeader>
            <DialogTitle>{t('purchasing.landedCostDetail.title')}</DialogTitle>
          </ErpModalHeader>
          {landedCostDetailRow ? (
            <ErpModalBody spacing="compact">
              <p>
                {formatEntityReference(landedCostDetailRow.id, {
                  label: entityScalarText(landedCostDetailRow.description),
                })}
              </p>
              <p>
                {t('purchasing.landedCostDetail.state')}:{' '}
                {detailState ? landedCostLabels.label(detailState, t) : '—'}
              </p>
              <p>
                {t('purchasing.landedCostDetail.amountTotal')}:{' '}
                {typeof landedCostDetailRow.amountTotal === 'number' &&
                Number.isFinite(landedCostDetailRow.amountTotal)
                  ? landedCostDetailRow.amountTotal.toLocaleString()
                  : '—'}
              </p>
              {landedCostDetailLines.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium">{t('purchasing.landedCostDetail.lines')}</p>
                  <ul className="space-y-1 text-muted-foreground">
                    {landedCostDetailLines.map((line) => (
                      <li
                        key={String(line.id ?? '')}
                        className="flex items-baseline justify-between gap-3 px-3.5 py-2"
                      >
                        <span className="min-w-0 truncate text-foreground">
                          {formatEntityReference(line.id)} ·{' '}
                          {formatEntityReference(line.productId, { formatId: productLabel })}
                        </span>
                        <span className="shrink-0 font-medium tabular-nums text-foreground">
                          {typeof line.priceUnit === 'number' && Number.isFinite(line.priceUnit)
                            ? line.priceUnit.toLocaleString(financialLocale)
                            : '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-muted-foreground">{t('purchasing.landedCostDetail.noLines')}</p>
              )}
            </ErpModalBody>
          ) : null}
          <ErpModalFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openLandedCostLineForm('removeLandedCostLine')}
            >
              {t('purchasing.landedCostDetail.removeLine')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                openLandedCostLineForm('addLandedCostLine', String(landedCostDetailRow?.id ?? ''))
              }
            >
              {t('purchasing.landedCostDetail.addLine')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => openLandedCostLineForm('removeLandedCostLine')}
            >
              {t('purchasing.landedCostDetail.removeLine')}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </>
  );
}
