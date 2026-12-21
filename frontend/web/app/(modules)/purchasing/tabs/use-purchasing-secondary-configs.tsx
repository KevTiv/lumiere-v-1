'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useTranslation } from '@lumiere/i18n';
import {
  purchaseRequisitionsTableConfig,
  purchaseReturnsTableConfig,
  purchaseRfqBidsTableConfig,
  workflowActionsToEntityActions,
} from '@lumiere/ui';
import type { EntityRow, EntityTableConfig, EntityViewConfig } from '@lumiere/ui';
import { entityColumnLayouts } from '@lumiere/ui/lib/entity-column-layouts';
import { isIntakeOpen, isLandedCostDraft } from '@lumiere/erp-workflows';
import { requisitionCanApprove, requisitionCanCreateRfq } from '../purchasing-action-gates';
import { requisitionCanAddLine } from '../purchase-requisition-line';
import type { PurchasingOperationDialogRequest } from '../purchasing-operation-dialogs';
import type { PurchasingIntakeReasonKind } from '../purchasing-intake-reason-dialog';
import {
  WORKFLOW_CONFIRMATION,
  type PurchasingQuickActionState,
} from '../lib/purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';
import type { PurchasingFormsState } from '../hooks/use-purchasing-forms';

export interface UsePurchasingSecondaryConfigsParams {
  identity: string | null | undefined;
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
  openCreateRfqFromRequisition: (requisitionId?: string) => Promise<void>;
  promptAddRequisitionLine: (requisitionId: string) => Promise<void>;
  setQuickActionForm: (value: PurchasingQuickActionState | null) => void;
  setLandedCostDetailRow: (row: EntityRow | null) => void;
  setOperationDialogRequest: (request: PurchasingOperationDialogRequest | null) => void;
  setIntakeReasonRequest: (value: { kind: PurchasingIntakeReasonKind; row: EntityRow } | null) => void;
  setIntakeReasonError: (error: string | null) => void;
}

export function usePurchasingSecondaryConfigs({
  identity,
  purchasingData,
  purchasingForms,
  openCreateRfqFromRequisition,
  promptAddRequisitionLine,
  setQuickActionForm,
  setLandedCostDetailRow,
  setOperationDialogRequest,
  setIntakeReasonRequest,
  setIntakeReasonError,
}: UsePurchasingSecondaryConfigsParams) {
  const { t } = useTranslation();
  const { purchasingWorkflow, deleteLandedCost, deleteSupplierIntake } = purchasingData;
  const {
    addLandedCostLineFormConfig,
    removeLandedCostLineFormConfig,
    editLandedCostFormConfig,
    reviewSupplierIntakeFormConfig,
    editSupplierIntakeFormConfig,
  } = purchasingForms;

  const requisitionsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseRequisitionsTableConfig(t);
    const view = base.view as EntityTableConfig;
    const workflowActions = workflowActionsToEntityActions(purchasingWorkflow.requisitionActions, {
      ids: {
        'purchasing.requisition.submit': 'req-submit',
        'purchasing.requisition.approve': 'req-approve',
        'purchasing.requisition.convert': 'req-convert-po',
        'purchasing.requisition.close': 'req-close',
        'purchasing.requisition.cancel': 'req-cancel',
      },
      confirmation: WORKFLOW_CONFIRMATION(t),
    }).map((action) =>
      action.id === 'req-approve'
        ? {
            ...action,
            isApplicable: (rows: EntityRow[]) =>
              rows.length > 0 && rows.every((row) => requisitionCanApprove(row, identity)),
          }
        : action,
    );
    return {
      ...base,
      view: {
        ...view,
        actions: [
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActions,
          {
            id: 'req-add-line',
            label: t('purchasing.requisition.addLine.title', {
              defaultValue: 'Add requisition line',
            }),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && rows.every((r) => requisitionCanAddLine(r)),
            onClick: async (rows) => {
              const first = rows[0];
              if (!first) return;
              await promptAddRequisitionLine(String(first.id));
            },
          },
          {
            id: 'req-create-rfq',
            label: t('purchasing.actions.createRfq', {
              defaultValue: 'Create RFQ',
            }),
            requiresSelection: true,
            isApplicable: (rows) => rows.every((r) => requisitionCanCreateRfq(r)),
            onClick: async (rows) => {
              const first = rows[0];
              if (!first) return;
              await openCreateRfqFromRequisition(String(first.id)).catch((e: unknown) => {
                toast.error(e instanceof Error ? e.message : String(e));
              });
            },
          },
        ],
      },
    };
  }, [
    t,
    identity,
    purchasingWorkflow.requisitionActions,
    openCreateRfqFromRequisition,
    promptAddRequisitionLine,
  ]);

  const landedCostsEntityConfig = useMemo((): EntityViewConfig => {
    const view: EntityTableConfig = {
      mode: 'table',
      rowKey: 'id',
      searchable: true,
      searchPlaceholder: t('purchasing.landedCosts.searchPlaceholder'),
      searchKeys: ['name', 'description'],
      columns: [
        {
          key: 'description',
          label: t('purchasing.landedCosts.columns.name'),
          layout: entityColumnLayouts.identity,
        },
        {
          key: 'state',
          label: t('purchasing.landedCosts.columns.state'),
          layout: entityColumnLayouts.status,
        },
        {
          key: 'amountTotal',
          label: t('purchasing.landedCosts.columns.amountTotal'),
          type: 'currency',
          align: 'right',
        },
        {
          key: 'vendorBillId',
          label: t('purchasing.landedCosts.columns.vendorBillId'),
          layout: entityColumnLayouts.reference,
        },
      ],
      emptyMessage: t('purchasing.landedCosts.emptyMessage'),
      actions: [
        {
          id: 'lc-manage-lines',
          label: t('purchasing.actions.manageLandedCostLines'),
          requiresSelection: true,
          onClick: (rows) => {
            const first = rows[0];
            if (!first) return;
            setLandedCostDetailRow(first);
          },
        },
        {
          id: 'lc-add-line-form',
          toolbarGroup: {
            id: 'manage-landed-costs',
            label: t('common.moreActions', { defaultValue: 'More actions' }),
          },
          label: t('purchasing.actions.addLandedCostLineForm'),
          onClick: () =>
            setQuickActionForm({ form: addLandedCostLineFormConfig, action: 'addLandedCostLine' }),
        },
        {
          id: 'lc-remove-line-form',
          toolbarGroup: {
            id: 'manage-landed-costs',
            label: t('common.moreActions', { defaultValue: 'More actions' }),
          },
          label: t('purchasing.actions.removeLandedCostLineForm'),
          onClick: () =>
            setQuickActionForm({
              form: removeLandedCostLineFormConfig,
              action: 'removeLandedCostLine',
            }),
        },
        {
          id: 'lc-edit-form',
          toolbarGroup: {
            id: 'manage-landed-costs',
            label: t('common.moreActions', { defaultValue: 'More actions' }),
          },
          label: t('purchasing.actions.editLandedCostForm'),
          onClick: () =>
            setQuickActionForm({ form: editLandedCostFormConfig, action: 'updateLandedCost' }),
        },
        // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
        ...workflowActionsToEntityActions(purchasingWorkflow.landedCostActions, {
          ids: {
            'purchasing.landed-cost.compute': 'lc-compute',
            'purchasing.landed-cost.post': 'lc-post',
            'purchasing.landed-cost.apply': 'lc-apply',
            'purchasing.landed-cost.cancel': 'lc-cancel',
          },
          confirmation: WORKFLOW_CONFIRMATION(t),
        }),
        {
          id: 'lc-delete',
          label: t('common.delete'),
          requiresSelection: true,
          selection: 'multiple',
          variant: 'destructive',
          isApplicable: (rows) => rows.some(isLandedCostDraft),
          successMessage: t('common.actionCompleted', { action: t('common.delete') }),
          onClick: async (rows) => {
            for (const r of rows) {
              if (isLandedCostDraft(r)) {
                await deleteLandedCost.mutateAsync(r.id as string | number | bigint);
              }
            }
          },
        },
      ],
    };
    return {
      id: 'landed-costs-table',
      title: t('purchasing.landedCosts.title'),
      description: t('purchasing.landedCosts.description'),
      view,
    };
  }, [
    t,
    addLandedCostLineFormConfig,
    removeLandedCostLineFormConfig,
    editLandedCostFormConfig,
    purchasingWorkflow.landedCostActions,
    deleteLandedCost,
    setLandedCostDetailRow,
    setQuickActionForm,
  ]);

  const rfqBidsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseRfqBidsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          ...workflowActionsToEntityActions([purchasingWorkflow.awardBid], {
            ids: { 'purchasing.rfq.award': 'rfq-award-bid' },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
        ],
      },
    };
  }, [t, purchasingWorkflow.awardBid]);

  const purchaseReturnsEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseReturnsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          ...workflowActionsToEntityActions(purchasingWorkflow.purchaseReturnActions, {
            ids: { 'purchasing.return.confirm': 'purchase-return-confirm' },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
          {
            id: 'purchase-return-vendor-credit',
            label: t('purchasing.ops.createVendorCredit', {
              defaultValue: 'Create vendor credit',
            }),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 && purchasingWorkflow.createVendorCredit.canPresent(rows[0]),
            onClick: (rows) => {
              const row = rows[0];
              if (!row) return;
              setOperationDialogRequest({
                kind: 'create-vendor-credit',
                purchaseReturnId: String(row.id ?? ''),
              });
            },
          },
        ],
      },
    };
  }, [
    t,
    purchasingWorkflow.purchaseReturnActions,
    purchasingWorkflow.createVendorCredit,
    setOperationDialogRequest,
  ]);

  const supplierIntakesEntityConfig = useMemo((): EntityViewConfig => {
    const view: EntityTableConfig = {
      mode: 'table',
      rowKey: 'id',
      searchable: true,
      searchPlaceholder: t('purchasing.supplierIntakes.searchPlaceholder'),
      searchKeys: ['companyName', 'email', 'contactName', 'notes'],
      columns: [
        {
          key: 'companyName',
          label: t('purchasing.supplierIntakes.columns.companyName'),
          layout: entityColumnLayouts.identity,
        },
        {
          key: 'contactName',
          label: t('purchasing.supplierIntakes.columns.contactName'),
          layout: entityColumnLayouts.identity,
        },
        {
          key: 'state',
          label: t('purchasing.supplierIntakes.columns.state'),
          layout: entityColumnLayouts.status,
        },
        {
          key: 'email',
          label: t('purchasing.supplierIntakes.columns.email'),
          layout: entityColumnLayouts.identity,
        },
      ],
      emptyMessage: t('purchasing.supplierIntakes.emptyMessage'),
      actions: [
        {
          id: 'si-review-form',
          toolbarGroup: {
            id: 'manage-supplier-intakes',
            label: t('common.moreActions', { defaultValue: 'More actions' }),
          },
          label: t('purchasing.actions.reviewSupplierIntakeForm'),
          onClick: () =>
            setQuickActionForm({
              form: reviewSupplierIntakeFormConfig,
              action: 'reviewSupplierIntake',
            }),
        },
        {
          id: 'si-edit-form',
          toolbarGroup: {
            id: 'manage-supplier-intakes',
            label: t('common.moreActions', { defaultValue: 'More actions' }),
          },
          label: t('purchasing.actions.editSupplierIntakeForm'),
          onClick: () =>
            setQuickActionForm({
              form: editSupplierIntakeFormConfig,
              action: 'updateSupplierIntake',
            }),
        },
        ...workflowActionsToEntityActions(
          purchasingWorkflow.supplierIntakeActions.filter(
            (action) =>
              action.id !== 'purchasing.supplier-intake.reject' &&
              action.id !== 'purchasing.supplier-intake.hold' &&
              action.id !== 'purchasing.supplier-intake.approve',
          ),
          {
            ids: {
              'purchasing.supplier-intake.approve': 'si-approve',
            },
            confirmation: WORKFLOW_CONFIRMATION(t),
          },
        ),
        {
          id: 'si-approve',
          label: t('purchasing.actions.approveSelected'),
          requiresSelection: true,
          isApplicable: (rows) =>
            rows.length === 1 &&
            purchasingWorkflow.supplierIntakeActions.some(
              (action) =>
                action.id === 'purchasing.supplier-intake.approve' && action.canPresent(rows[0]),
            ),
          onClick: (rows) => {
            const row = rows[0];
            if (!row) return;
            setOperationDialogRequest({
              kind: 'approve-supplier-intake',
              intakeId: String(row.id),
              intakeLabel: String(row.companyName ?? row.id),
            });
          },
        },
        ...(['hold', 'reject'] as const).map((kind) => {
          const action = purchasingWorkflow.supplierIntakeActions.find(
            (candidate) => candidate.id === `purchasing.supplier-intake.${kind}`,
          );
          return {
            id: `si-${kind}`,
            label: action?.label ?? kind,
            requiresSelection: true,
            variant: kind === 'reject' ? ('destructive' as const) : undefined,
            isApplicable: (rows: EntityRow[]) =>
              rows.length === 1 && action != null && action.canPresent(rows[0]),
            onClick: (rows: EntityRow[]) => {
              const row = rows[0];
              if (!row) return;
              setIntakeReasonError(null);
              setIntakeReasonRequest({ kind, row });
            },
          };
        }),
        {
          id: 'si-delete',
          label: t('common.delete'),
          requiresSelection: true,
          selection: 'multiple',
          variant: 'destructive',
          isApplicable: (rows) => rows.every(isIntakeOpen),
          successMessage: t('common.actionCompleted', { action: t('common.delete') }),
          onClick: async (rows) => {
            if (!rows.every(isIntakeOpen)) return;
            for (const r of rows) {
              await deleteSupplierIntake.mutateAsync(r.id as string | number | bigint);
            }
          },
        },
      ],
    };
    return {
      id: 'supplier-intakes-table',
      title: t('purchasing.supplierIntakes.title'),
      description: t('purchasing.supplierIntakes.description'),
      view,
    };
  }, [
    t,
    reviewSupplierIntakeFormConfig,
    editSupplierIntakeFormConfig,
    purchasingWorkflow.supplierIntakeActions,
    deleteSupplierIntake,
    setQuickActionForm,
    setOperationDialogRequest,
    setIntakeReasonError,
    setIntakeReasonRequest,
  ]);

  return {
    requisitionsEntityConfig,
    landedCostsEntityConfig,
    rfqBidsEntityConfig,
    purchaseReturnsEntityConfig,
    supplierIntakesEntityConfig,
  };
}
