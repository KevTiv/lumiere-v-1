'use client';

import { useMemo, type ReactNode } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { useCurrencyFormat } from '@lumiere/ui/lib/currency-context';
import { canPreviewLine, saleOrderLinePreview } from '../sale-order-line-preview';
import {
  CsvImportModal,
  FormModal,
  RecordChatterDialog,
  RuntimeFormModal,
  buildPartialDeliveryForm,
  cancelPickingConfirmForm,
  mergeFieldDefaultValues,
} from '@lumiere/ui';
import type { EntityRow, FormConfig } from '@lumiere/ui';
import type { FormValues } from '@lumiere/ui/lib/form-types';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import { planPartialDelivery } from '@lumiere/erp-workflows';
import {
  toCreateCreditNoteFromReturnOrderParams,
  toCreateReturnOrderParams,
  toUpdateSaleOrderLineParams,
} from '@/lib/sales-create-params';
import type { ChatterTarget } from '@/lib/record-chatter';
import { RecordDocumentAttachments } from '../../../../components/record-document-attachments';
import { QuotationDocumentDialog } from '../quotation-document-dialog';
import {
  pickingRowId,
  stockMovePickingId,
  stockMoveState,
  type SalesCsvImportKind,
  type SalesQuotationDocumentTarget,
} from '../lib/sales-row-helpers';
import type { SalesDataState } from '../hooks/use-sales-data';
import type { SalesFormsState } from '../hooks/use-sales-forms';

export interface SalesDialogsProps {
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  runtimeRoleId: string | undefined;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
  chatterTarget: ChatterTarget | null;
  chatterUsable: boolean;
  setChatterTarget: (target: ChatterTarget | null) => void;
  quickActionForm: { form: FormConfig; action: string } | null;
  quickActionUsable: boolean;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
  handleFormSubmit: (
    tabId: string,
    action: string,
    formData: FormValues,
    onActivationSaved?: (recordId: string) => void,
  ) => Promise<void>;
  csvKind: SalesCsvImportKind | null;
  csvSourceState: ModuleDataState | undefined;
  setCsvKind: (kind: SalesCsvImportKind | null) => void;
  partialDeliveryPicking: EntityRow | null;
  partialDeliveryError: string | null;
  setPartialDeliveryPicking: (row: EntityRow | null) => void;
  setPartialDeliveryError: (err: string | null) => void;
  cancelPickingTarget: EntityRow | null;
  cancelPickingError: string | null;
  setCancelPickingTarget: (row: EntityRow | null) => void;
  setCancelPickingError: (err: string | null) => void;
  fulfillmentUsable: boolean;
  opsUsable: boolean;
  formDialog: ReactNode;
  quotationDocument: SalesQuotationDocumentTarget | null;
  setQuotationDocument: (target: SalesQuotationDocumentTarget | null) => void;
  openReturnForm: boolean;
  returnsUsable: boolean;
  createReturnError: string | null;
  setOpenReturnForm: (open: boolean) => void;
  setCreateReturnError: (err: string | null) => void;
  creditReturnOrderId: bigint | null;
  creditReturnOrderError: string | null;
  setCreditReturnOrderId: (id: bigint | null) => void;
  setCreditReturnOrderError: (err: string | null) => void;
}

export function SalesDialogs({
  organizationId,
  orgId,
  operatingCompanyId,
  runtimeRoleId,
  salesData,
  salesForms,
  chatterTarget,
  chatterUsable,
  setChatterTarget,
  quickActionForm,
  quickActionUsable,
  setQuickActionForm,
  handleFormSubmit,
  csvKind,
  csvSourceState,
  setCsvKind,
  partialDeliveryPicking,
  partialDeliveryError,
  setPartialDeliveryPicking,
  setPartialDeliveryError,
  cancelPickingTarget,
  cancelPickingError,
  setCancelPickingTarget,
  setCancelPickingError,
  fulfillmentUsable,
  opsUsable,
  formDialog,
  quotationDocument,
  setQuotationDocument,
  openReturnForm,
  returnsUsable,
  createReturnError,
  setOpenReturnForm,
  setCreateReturnError,
  creditReturnOrderId,
  creditReturnOrderError,
  setCreditReturnOrderId,
  setCreditReturnOrderError,
}: SalesDialogsProps) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const { permissionsReady, checkPermission } = useRBAC();
  const previewLine = quickActionForm?.action === 'updateSaleOrderLine' && quickActionUsable &&
    salesData.ordersRead.state.status === 'ready' && salesData.orderLinesRead.state.status === 'ready' &&
    salesData.currenciesQuery.isSuccess && canPreviewLine(permissionsReady, checkPermission);
  const {
    stockMoves,
    pickingWorkflow,
    returnOrderWorkflow,
    importSaleOrderLineCsv,
    createInvoiceFormConfig,
    isFormMutationPending,
  } = salesData;
  const {
    saleOrderFormConfig,
    csvFormConfig,
    returnOrderFormConfig,
    productLabelById,
  } = salesForms;

  const assignedMovesForPartialDelivery = useMemo(() => {
    if (!partialDeliveryPicking) return [];
    const pickingId = pickingRowId(partialDeliveryPicking);
    if (pickingId == null) return [];
    return (stockMoves as EntityRow[]).filter(
      (m) => stockMovePickingId(m) === String(pickingId) && stockMoveState(m) === 'assigned',
    );
  }, [partialDeliveryPicking, stockMoves]);

  const partialDeliveryFormConfig = useMemo(() => {
    if (!partialDeliveryPicking) return null;
    const pickingName = String(
      partialDeliveryPicking.name ??
        partialDeliveryPicking.origin ??
        pickingRowId(partialDeliveryPicking),
    );
    const lines = assignedMovesForPartialDelivery.map((m) => {
      const moveId = String(m.id);
      const productId = String(m.productId ?? m.product_id ?? '');
      return {
        moveId,
        productLabel: productLabelById.get(productId) ?? `Product ${productId}`,
        orderedQty: Number(m.productUomQty ?? m.product_uom_qty ?? 0),
      };
    });
    return buildPartialDeliveryForm(t, pickingName, lines);
  }, [partialDeliveryPicking, assignedMovesForPartialDelivery, productLabelById, t]);

  const cancelPickingFormConfig = useMemo(() => {
    if (!cancelPickingTarget) return null;
    const base = cancelPickingConfirmForm(t);
    return mergeFieldDefaultValues(base, {
      pickingReference: String(
        cancelPickingTarget.name ??
          cancelPickingTarget.origin ??
          pickingRowId(cancelPickingTarget),
      ),
    });
  }, [cancelPickingTarget, t]);

  return (
    <>
      {chatterTarget && chatterUsable ? (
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
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        staticConfig={
          quickActionForm?.action === 'createSaleOrder'
            ? saleOrderFormConfig
            : (quickActionForm?.form ?? saleOrderFormConfig)
        }
        moduleId="sales"
        organizationId={organizationId}
        roleId={runtimeRoleId}
        preferStdbVisibility
        renderPreview={previewLine ? (values) => saleOrderLinePreview(t, {
          organizationId: orgId,
          companyId: operatingCompanyId,
          orders: salesData.orders,
          lines: salesData.orderLines,
          currencies: salesData.currencies,
          lineId: values.lineId,
          edit: toUpdateSaleOrderLineParams(values),
          locale,
        }) : undefined}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit('dashboard', quickActionForm.action, formData);
            setQuickActionForm(null);
          }
        }}
      />
      {csvKind && csvKind !== 'order' && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName="sale_order_line"
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            await importSaleOrderLineCsv.mutateAsync(text);
          }}
        />
      ) : null}
      {partialDeliveryPicking != null && fulfillmentUsable && partialDeliveryFormConfig ? (
        <FormModal
          key={`partial-delivery-${String(pickingRowId(partialDeliveryPicking))}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setPartialDeliveryPicking(null);
              setPartialDeliveryError(null);
            }
          }}
          config={partialDeliveryFormConfig}
          closeOnSubmit={false}
          submitError={partialDeliveryError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setPartialDeliveryError(null);
            if (assignedMovesForPartialDelivery.length === 0) {
              setPartialDeliveryError(t('sales.forms.partialDelivery.errors.noAssignedMoves'));
              return;
            }
            const pickingId = pickingRowId(partialDeliveryPicking);
            if (pickingId == null) return;
            try {
              const plan = planPartialDelivery(
                assignedMovesForPartialDelivery.map((move) => ({
                  moveId: String(move.id),
                  orderedQty: Number(move.productUomQty ?? move.product_uom_qty ?? 0),
                })),
                formData,
              );
              if (!plan.ok) {
                setPartialDeliveryError(t(`sales.forms.partialDelivery.errors.${plan.error}`));
                return;
              }
              await pickingWorkflow.partialValidate.execute({
                pickingId: String(pickingId),
                shortMoves: plan.shortMoves,
                createBackorder: formData.createBackorder === true,
              });
              setPartialDeliveryPicking(null);
            } catch (e) {
              setPartialDeliveryError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
      {cancelPickingTarget != null && fulfillmentUsable && cancelPickingFormConfig ? (
        <FormModal
          key={`cancel-picking-${String(pickingRowId(cancelPickingTarget))}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setCancelPickingTarget(null);
              setCancelPickingError(null);
            }
          }}
          config={cancelPickingFormConfig}
          closeOnSubmit={false}
          submitError={cancelPickingError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setCancelPickingError(null);
            if (formData.confirmCancel !== true) {
              setCancelPickingError(t('common.validation.required'));
              return;
            }
            const id = pickingRowId(cancelPickingTarget);
            if (id == null) return;
            try {
              await pickingWorkflow.cancel.execute(String(id));
              setCancelPickingTarget(null);
            } catch (e) {
              setCancelPickingError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
      {opsUsable && formDialog}
      {quotationDocument ? (
        <QuotationDocumentDialog
          key={`${organizationId}:${quotationDocument.companyId}:${quotationDocument.orderId}:${quotationDocument.identity}`}
          organizationId={organizationId}
          {...quotationDocument}
          onClose={() => setQuotationDocument(null)}
        />
      ) : null}
      <FormModal
        open={openReturnForm && returnsUsable}
        onOpenChange={(open) => {
          setOpenReturnForm(open);
          if (!open) setCreateReturnError(null);
        }}
        config={returnOrderFormConfig}
        closeOnSubmit={false}
        submitError={createReturnError}
        isPending={returnOrderWorkflow.isPending}
        onSubmit={async (formData) => {
          setCreateReturnError(null);
          const params = toCreateReturnOrderParams(formData);
          if (!params) return;
          try {
            await returnOrderWorkflow.create.execute(
              {
                saleOrderId: params.saleOrderId != null ? String(params.saleOrderId) : undefined,
                params,
              },
              { navigateToNext: true },
            );
            setOpenReturnForm(false);
          } catch (e) {
            setCreateReturnError(e instanceof Error ? e.message : String(e));
          }
        }}
      />
      {creditReturnOrderId != null && returnsUsable ? (
        <RuntimeFormModal
          key={`credit-return-${creditReturnOrderId.toString()}`}
          open
          onOpenChange={(o) => {
            if (!o) {
              setCreditReturnOrderId(null);
              setCreditReturnOrderError(null);
            }
          }}
          staticConfig={createInvoiceFormConfig}
          moduleId="sales"
          formId="create-invoice-from-sale-order"
          organizationId={organizationId}
          roleId={runtimeRoleId}
          preferStdbVisibility
          foldCustomFieldsIntoMetadata={false}
          closeOnSubmit={false}
          submitError={creditReturnOrderError}
          isPending={returnOrderWorkflow.isPending}
          onSubmit={async (formData) => {
            setCreditReturnOrderError(null);
            const params = toCreateCreditNoteFromReturnOrderParams(formData);
            if (!params) {
              setCreditReturnOrderError(t('common.validation.required'));
              return;
            }
            try {
              await returnOrderWorkflow.createCreditNote.execute(
                { returnOrderId: String(creditReturnOrderId), params },
                { navigateToNext: true },
              );
              setCreditReturnOrderId(null);
            } catch (e) {
              setCreditReturnOrderError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      ) : null}
    </>
  );
}
